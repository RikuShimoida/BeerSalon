# E2E テスト運用ガイド

Beer Salon の E2E テスト（Playwright）の実行方法と CI 連携について。

## 方針: テストピラミッドの原則により E2E は 7本に限定

E2E は壊れやすく実行時間も長いため、Beer Salon ではテストピラミッドの原則に従い
**スモーク観点の 7本（web 5 / admin 2）に限定** している。それ以上の網羅は UT で担保する。

| レイヤ | 担保すべき範囲 |
|--------|---------------|
| UT（Vitest） | バリデーション、Server Actions、middleware、認証ロジック、API ハンドラ、コンポーネント単体 |
| E2E（Playwright） | 主要画面が「ログインして開ける／表示される」というスモーク観点のみ |

新しい E2E テストを追加する場合は、UT で代替できないか検討した上で、必要性をレビューで合意してから追加すること。

## E2E テスト一覧（7本）

### apps/web（5本）

| ファイル | テスト名 |
|---------|---------|
| `apps/web/e2e/auth-login.spec.ts` | ログインページにアクセスできる |
| `apps/web/e2e/auth-signup.spec.ts` | メールアドレスとパスワードの入力欄が表示される |
| `apps/web/e2e/bar-search.spec.ts` | 店舗一覧エリアが表示される |
| `apps/web/e2e/bar-detail-tabs.spec.ts` | 店舗詳細ページにアクセスすると店舗名とお気に入りボタンが表示される |
| `apps/web/e2e/post-create.spec.ts` | 投稿本文入力フォームが表示される |

### apps/admin（2本）

| ファイル | テスト名 |
|---------|---------|
| `apps/admin/tests/auth.spec.ts` | should display login page with bar manage ID and password fields |
| `apps/admin/tests/bars.spec.ts` | should display bars list for admin |

## UT でカバーする範囲

E2E から削った観点は、以下の UT で代替している。

| 観点 | UT ファイル |
|------|------------|
| 未認証時の保護ルート → `/login` リダイレクト（web） | `apps/web/src/middleware.test.ts` |
| `/login`・`/signup` の認証済みリダイレクト（web） | `apps/web/src/middleware.test.ts` |
| プロフィール未作成時の `/signup/profile` リダイレクト | `apps/web/src/middleware.test.ts` |
| パスワードハッシュ生成・検証 / JWT 発行・検証 / アクセス制御（admin） | `apps/admin/src/lib/auth.test.ts` |
| ログイン API（バリデーション・認証失敗・成功時のCookie発行） | `apps/admin/src/app/api/auth/login/route.test.ts` |
| ログアウト API（Cookie削除） | `apps/admin/src/app/api/auth/logout/route.test.ts` |
| セッション取得 API（200 / 401 / 500） | `apps/admin/src/app/api/auth/session/route.test.ts` |
| admin middleware の `/login` 認証済みリダイレクト | `apps/admin/src/__tests__/middleware.test.ts` |
| Server Actions / フォームバリデーション | `apps/web/src/**/*.test.{ts,tsx}` |

## ローカルでの実行

### ワンコマンドセットアップ（推奨）

新規 clone 直後でも以下の 3 コマンドで E2E（7本）が緑になる。

```bash
# 1. Supabase ローカルスタックを起動（migrations 自動適用）
supabase start

# 2. seed.e2e.sql 投入 + Supabase Auth テストユーザー作成
pnpm e2e:setup

# 3. E2E を実行（web 5本 + admin 2本）
pnpm e2e
```

`pnpm e2e` は `pnpm e2e:web && pnpm e2e:admin` のショートカット。
個別に実行したい場合は `pnpm e2e:web` / `pnpm e2e:admin` を使う。

#### `pnpm e2e:setup` の動作

`scripts/e2e-setup.sh` が以下を順番に実行する:

1. Docker / Supabase の起動状態チェック（未起動なら自動で `supabase start`）
2. Supabase DB コンテナ名を動的取得（`docker ps --filter label=com.supabase.cli.project=BeerSalon`）
3. `supabase status -o env` から接続情報をシェル変数に展開
4. `.env.e2e.local` が無ければ `.env.e2e.local.example` からコピー（初回セットアップ自動化）
5. `supabase/seed.e2e.sql` を **`docker exec -i` 経由で psql 投入**（ローカルに psql 不要）
6. `prisma/seed-e2e.ts` で `smoke-user@example.test` の Supabase Auth ユーザーを作成

冪等性は SQL の `ON CONFLICT DO NOTHING` と `seed-e2e.ts` の存在チェックで担保されているため、
何度実行しても安全。

> **重要**: 旧版ではローカル限定で `seed.sql`（本番想定データ）も投入していたが、
> CI 側は `seed.e2e.sql` のみを投入するため、ローカルだけ別データになる不具合が頻発していた。
> 現在は CI / ローカル共に `seed.e2e.sql` のみを投入する形に統一している。
> 本番想定データを別途投入したい場合は `pnpm seed:dev`（ローカル psql 必須）を実行すること。

### 環境変数の設定（`.env.e2e.local`）

E2E 専用のパスワードは `.env.local` と分離し、`.env.e2e.local` で管理する。

| ファイル | 用途 |
|---------|------|
| `apps/web/.env.e2e.local` | `E2E_TEST_USER_PASSWORD`（Supabase Auth スモークユーザー） |
| `apps/admin/.env.e2e.local` | `E2E_ADMIN_PASSWORD`（`seed.e2e.sql` の bcrypt ハッシュに対応する平文） |

実体ファイルは `.gitignore` 対象。サンプルは `apps/web/.env.e2e.local.example` /
`apps/admin/.env.e2e.local.example` をリポジトリに同梱しているため、
`pnpm e2e:setup` を実行すると自動的にコピー作成される。

Playwright config（`apps/web/playwright.config.ts` / `apps/admin/playwright.config.ts`）は
`.env.local` → `.env.e2e.local`（override）の順で `dotenv` で読み込むため、
コマンドラインで毎回環境変数を渡す必要はない。

### 個別実行

```bash
# web の E2E 5 本
pnpm e2e:web

# admin の E2E 2 本
pnpm e2e:admin

# Playwright UI モード（対話的にテストを選択して実行）
pnpm e2e:web --ui
pnpm e2e:admin --ui
```

### 手動で psql 相当を叩きたい場合

`pnpm e2e:setup` を使えば不要だが、デバッグ目的で個別に SQL を実行したい場合は
Supabase の DB コンテナ経由で `psql` を叩く（ローカル `psql` のインストール不要）。

```bash
# DB コンテナ名を取得
SUPABASE_DB=$(docker ps \
  --filter "label=com.supabase.cli.project=BeerSalon" \
  --filter "name=supabase_db" \
  --format "{{.Names}}")

# seed.e2e.sql 投入
docker exec -i "$SUPABASE_DB" psql -U postgres -d postgres < supabase/seed.e2e.sql

# 任意のクエリ
docker exec -i "$SUPABASE_DB" psql -U postgres -d postgres -c "SELECT count(*) FROM bars;"
```

## CI での実行

`.github/workflows/e2e.yml` で `pull_request` トリガーで自動実行される。

### 必要な GitHub Secrets

| Secret 名 | 用途 |
|----------|------|
| `E2E_SUPABASE_ANON_KEY` | Supabase ローカルの anon key |
| `E2E_SUPABASE_SERVICE_ROLE_KEY` | Supabase Auth 管理 API 用 |
| `E2E_JWT_SECRET` | admin の JWT 署名鍵 |
| `E2E_ADMIN_PASSWORD` | `seed.e2e.sql` 内 admin_users のパスワード（参考） |

Supabase ローカルの anon key / service_role key は固定値だが、平文をリポジトリにコミットしないため Secrets で管理する。

`smoke-user@example.test` のパスワード（`E2E_TEST_USER_PASSWORD`）は Secret ではなく、`setup-db` がジョブごとにランダム生成して `GITHUB_ENV` に書き出す（使い捨てのローカル DB 専用のため）。Supabase Auth の最小文字数（6文字）を満たす32文字の値になる。

### ワークフロー全体像

1. `pnpm install`
2. `prisma generate`
3. Next.js / Playwright のキャッシュ復元
4. composite action `.github/actions/setup-db`
   - `supabase start`（`supabase/migrations/*.sql` を自動適用）
   - `supabase/seed.e2e.sql` 投入
   - `E2E_TEST_USER_PASSWORD` をランダム生成
   - `prisma/seed-e2e.ts` で Supabase Auth ユーザー作成
5. `pnpm e2e:web` または `pnpm e2e:admin`
6. 失敗時は Playwright の HTML レポートを artifact として保存

### ランナーの OS とブラウザのキャッシュ

- e2e-web / e2e-admin は `runs-on: ubuntu-24.04` に固定している。`ubuntu-latest` が ubuntu26.04 に切り替わると、Playwright 1.58 は chromium を入れられず E2E が全滅するため（#616）。Playwright を ubuntu26.04 対応版に上げたら（#618）、`ubuntu-latest` に戻すか次の版に固定し直す
- Playwright ブラウザのキャッシュキーは `<runner.os>-<ImageOS>-playwright-<web|admin>-<pnpm-lock.yaml のハッシュ>`（例: `Linux-ubuntu24-playwright-web-...`）。OS の版ごと・ジョブごとにキャッシュを分けている（web と admin で Playwright の版がずれても取り違えないため）
- `ImageOS` は `env` コンテキストに入らないので、`Get runner image` ステップでシェルから読み、ステップ出力としてキーに渡す。空なら、そのステップで止まる
- キャッシュがあれば `playwright install-deps` で OS の依存だけを入れ、なければ `playwright install --with-deps` でブラウザごと入れる

## テスト追加・変更時の注意

- E2E は 7本に固定。追加する場合はテストピラミッドの原則に照らして UT で代替できないか検討する
- E2E を追加する場合はレビューで合意してから本数を増やすこと
- 既存 7本に手を入れる場合も、何のスモークなのかが明確に保たれるよう注意する

### バー ID をテストで使う場合

E2E から `/bars/[barId]` にアクセスする場合は、必ず `seed.e2e.sql` で固定投入される
`id=100001`（E2Eテストバー静岡）または `id=100002`（E2Eテストバー東京）を使うこと。

`id=1` は本番想定 seed（`seed.sql`）が投入されたローカル環境では存在するが、CI 環境では
`seed.e2e.sql` のみが投入されるため存在せず、404 になってテストが失敗する。
ローカルだけ通って CI で落ちる典型パターンなので注意する。

### Google 地図は本物を読み込まない

web の E2E では、`apps/web/playwright.config.ts` が次の2つを設定している。

- E2E 用のダミーキー（`NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`）を dev サーバーに渡す
- ブラウザから `maps.googleapis.com` / `maps.gstatic.com` への通信を遮断する

そのため、地図はどのテストでも読み込みに失敗した状態で表示される。地図の挙動を確かめたいテストは、
`e2e/map-error-fallback.spec.ts` のように `page.route` で偽の地図スクリプトを返すこと。
本物のスクリプトは Google 側の更新で挙動が予告なく変わるため、E2E が時々落ちる原因になる
（ダミーキーでピン描画が例外を投げ、検索 E2E が落ちた実例あり）。

ローカルで起動済みの dev サーバーを再利用した場合は、ダミーキーではなく `.env.local` のキーで動く。
ただし通信遮断はブラウザ側の設定なので、その場合も本物の地図は読み込まれない。

### `loginAsSmokeUser` の URL 検証

`apps/web/e2e/helpers/auth.ts` の `loginAsSmokeUser` は、ログイン後に `/` への到達だけでなく
「`/signup/profile` にリダイレクトされていないこと」も検証する。これは middleware が
`user_profiles` を取得できなかった場合に `/signup/profile` へ飛ばすため、原因を明示的に
失敗メッセージとして出すための保護である。失敗した場合はまず `seed-e2e.ts` の結果と
`user_profiles` テーブルに smoke-user の行が存在するかを確認すること。

## トラブルシューティング

### Supabase が起動しない

- Docker が立ち上がっているか確認
- `supabase stop` してから再度 `supabase start`

### bcrypt パスワードハッシュを再生成したい

平文をコマンドの引数に書くとシェル履歴に残るため、`read -s` で入力して環境変数で渡す。

```bash
read -rs NEW_PW && NEW_PW="$NEW_PW" node -e "console.log(require('./apps/admin/node_modules/bcryptjs').hashSync(process.env.NEW_PW, 10))"; unset NEW_PW
```

生成したハッシュの反映先:

| 対象 | ハッシュの反映先 | 平文の管理先 |
|---|---|---|
| E2E 用アカウント | `supabase/seed.e2e.sql` の `password_hash` | `apps/admin/.env.e2e.local` の `E2E_ADMIN_PASSWORD` |
| ローカル開発用アカウント（`admin` / `fuji-beer-bar`） | `supabase/seed.sql` の `password_hash` | `email-pass.txt`（git 管理外） |

seed にはハッシュだけを書き、平文はコメントにも書かない。

### Playwright のブラウザインストールでこける

```bash
pnpm --filter @beersalon/web exec playwright install --with-deps chromium
```
