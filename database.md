# Beer Salon - Database Design

## 方針

- DB: PostgreSQL（Supabase 上で運用）
- 認証: Supabase Auth（`auth.users`）を利用
- アプリ側のユーザ情報は `user_profiles` に保持する
- テーブル名・カラム名は `snake_case`
- 主キーは基本 `bigserial`（Supabase/Prisma で扱いやすいようにする）
- 画像は Supabase Storage に保存し、DB には `image_url` / `storage_path` などの文字列のみ保持する
- タイムスタンプは `created_at`, `updated_at`（`timestamptz`）

### 日時表示のタイムゾーン方針

- `timestamptz` は UTC の「瞬間」を保持する。**表示は必ず日本時間（JST）に変換する**。
- 画面で日時を整形するときは `@beersalon/shared` の JST フォーマッタ（`formatDateJst` / `formatDateLongJst` / `formatDateTimeJst` / `formatDateTimeLongJst` / `formatDateTimeWithSecondsJst`）を使う。`toLocaleDateString` / `toLocaleString` を直接呼ばない。
  - `toLocaleDateString("ja-JP")` の第1引数は**ロケール（表記形式）であってタイムゾーンではない**。`timeZone` を省略すると実行環境の TZ が使われ、サーバー TZ が UTC の Vercel 上で日時が9時間巻き戻る。
  - ローカル開発（Mac = JST）では再現せず、日付のみ表示する箇所は JST 00:00〜08:59 のデータでしか症状が出ないため見落としやすい（Issue #560 / #564）。
- **ローカル TZ の getter（`getFullYear()` / `getMonth()` / `getDate()` / `getHours()` / `getMinutes()`）で日付・時刻を組み立てない**。これらは実行環境の TZ で値を返すため、`toLocale*` を使っていなくても同じ TZ ずれが起きる（Issue #568）。`toLocale*` の grep では検出できない別系統の漏れになるため、日付の組み立てには `@beersalon/shared` のフォーマッタを使う。
  - 表示だけでなく**暦日でのグルーピング判定**（「今日／昨日」「Today／This Week」など）も対象。日付を画面に出さなくても日付境界で挙動が変わるため見落としやすい。暦日の算出には `toJstDayNumber` / `startOfDayJst` を使う。
- **例外: `@db.Time` 型には JST 変換をかけてはいけない**。`open_time` / `close_time`（`bar_opening_hours`）は「時刻の瞬間」ではなく**壁時計の時刻**を表し、Prisma は `1970-01-01T<時刻>Z` として返す。`Asia/Tokyo` 変換（+09:00）をかけると `23:00` が `翌08:00` になり値が壊れる。**UTC getter（`getUTCHours()` / `getUTCMinutes()`）で扱う**こと。表示と判定で UTC / ローカルの getter を混在させない。
- `birthday` のみ `date` 型。Prisma は UTC 深夜で返すが、JST 変換は +09:00 で同日内に収まるため日付はずれない。
- 日時の TZ 検証テストは、実行環境の TZ に依存しない固定の期待値で書く。期待値に `toLocaleDateString` を再利用すると実装と両辺が同時に変わり、TZ 指定漏れを検出できない。
  - テストの入力にも**オフセットを明示する**（`"2026-07-19T10:00:00+09:00"`）。`"2026-07-19T10:00:00"` や `new Date(2026, 6, 19)` は実行環境の TZ で解釈され、実装と期待値が同時にずれるため**どの TZ でも通ってしまう**。
  - `apps/web` の Vitest は既定で `TZ: "Asia/Tokyo"` に固定している（開発者マシンと CI で結果が変わるのを防ぐため）。加えて `pnpm test:utc`（`vitest.config.utc.ts`）で UTC 実行も回す。**両方を回す必要がある**: `@db.Time` の getter 混在は JST 実行でのみ、暦日グルーピングの TZ 依存は UTC 実行でのみ露呈する。CI は両方を実行する。

### Row-Level Security（RLS）方針

- `public` スキーマの全テーブルで RLS を有効化し、既定は deny-by-default（ポリシー無し＝ `anon` / `authenticated` は全操作拒否）とする。ブラウザに露出する anon 公開鍵だけで機微データが読み書きされることを防ぐ。
- アプリのデータアクセスは RLS をバイパスするロールで行う：
  - ユーザー画面（web）: Prisma 経由（`postgres` ロール、`rolbypassrls`）
  - 管理画面（admin）: `supabaseAdmin`（`service_role`、`rolbypassrls`）
- 例外的に `authenticated` ロールを使う経路（web middleware の自己プロフィール参照）のみ、必要最小限のポリシーで許可する：
  - `user_profiles`: `authenticated` が自分の行（`user_auth_id = auth.uid()`）のみ SELECT 可
- 定義マイグレーション: `supabase/migrations/20260729000000_enable_rls_public_tables.sql`
- **GRANT の最小権限化**: RLS の deny-by-default に加え、`anon` / `authenticated` への過剰な DML GRANT を REVOKE し、GRANT レベルでも最小権限を保証する。`anon` は `public` の全テーブル GRANT を持たず（公開データ読み取りも Prisma 経由）、`authenticated` は `user_profiles` の SELECT/INSERT/UPDATE のみを持つ。あわせて `public` スキーマのデフォルト権限（`ALTER DEFAULT PRIVILEGES`）から `anon` / `authenticated` を除去し、新規テーブル追加時に過剰 GRANT が復活しないようにする。
- 定義マイグレーション: `supabase/migrations/20260730000000_revoke_excess_grants_anon_authenticated.sql`
- **運用ガード（テーブル追加）**: デフォルト権限の REVOKE は「新規テーブルは必ずマイグレーション（`postgres` 実行）で作られる」前提に依存する。テーブル追加は必ずマイグレーション（`postgres`）経由で行うこと。他ロールで `CREATE TABLE` すると、そのロール由来のデフォルト権限により `anon` / `authenticated` への過剰 GRANT が復活しうる。
- **運用ガード（将来 anon で公開データを読む場合）**: 将来 `anon` で公開データ（例: `bars`）を読む要件が出た際は、テーブルへ直接 GRANT するだけにせず、「RLS の SELECT ポリシー」と「個別テーブルへの SELECT GRANT」の両方を同時に付与すること。GRANT のみだと RLS で拒否され、ポリシーのみだと GRANT レベルで拒否されるため、二層防御の設計思想を保つには両方が必要。

---

## 1. 認証・ユーザ

### 1-1. user_profiles

Supabase Auth の `auth.users` に論理的に紐づくアプリ側のユーザプロフィール。紐付けは `user_auth_id` カラムをアプリ層で `auth.uid()` と照合することで行い、DB外部キー制約は持たない。

- **Table name:** `user_profiles`
- **Description:** Beer Salon のユーザー基本情報を保持

#### Columns

| Column          | Type        | Constraints                           | Description                    |
|-----------------|------------|----------------------------------------|--------------------------------|
| id              | uuid       | PK, default gen_random_uuid()         | アプリ内でのユーザID（将来拡張用） |
| user_auth_id         | uuid       | NOT NULL, UNIQUE                        | Supabase Auth のユーザID。アプリ層で `user_auth_id = auth.uid()` により論理参照する（DB外部キー制約は無い） |
| last_name       | text       | NOT NULL                               | 姓                            |
| first_name      | text       | NOT NULL                               | 名                            |
| nickname        | text       | NOT NULL                               | ニックネーム                   |
| birthday        | date       | NOT NULL                               | 生年月日                       |
| gender          | text       | NOT NULL                               | 性別（'male' / 'female' / ... 想定） |
| prefecture      | text       | NOT NULL                               | 都道府県（文字列で持つ）       |
| profile_image_url | text     | NULLABLE                               | プロフィール画像URL（Supabase Storage）。マイページ編集（`/mypage/edit`）で本人が設定。未設定時はニックネーム頭文字のアバターを表示 |
| bio             | text       | NULLABLE                               | プロフィール文（自己紹介・ビールの好みなど、最大500文字）。マイページ編集（`/mypage/edit`）で本人が設定 |
| is_active       | boolean    | NOT NULL DEFAULT true                  | 退会フラグなどに利用           |
| created_at      | timestamptz| NOT NULL DEFAULT now()                 | 作成日時                       |
| updated_at      | timestamptz| NOT NULL DEFAULT now()                 | 更新日時                       |

---

## 2. 店舗・メニュー関連

### 2-1. bars

ビアバーの基本情報。

- **Table name:** `bars`
- **Description:** ビアバー / クラフトビール提供店舗

#### Columns

| Column          | Type        | Constraints                     | Description                             |
|-----------------|------------|----------------------------------|-----------------------------------------|
| id              | bigserial  | PK                               | 店舗ID                                  |
| name            | text       | NOT NULL                         | 店舗名                                  |
| prefecture      | text       | NOT NULL                         | 都道府県                                |
| city            | text       | NOT NULL                         | 市区町村。ユーザー画面の市町村フィルターと完全一致（`where.city = city`）で突き合わせるため、管理画面の登録・検索フィルターの選択肢と同一マスタ（`@beersalon/shared` の `SHIZUOKA_MUNICIPALITIES`）に揃える。政令市は区なし粒度（例:「静岡市」）で保存する（区付き「静岡市（葵区）」等は使わない。Issue #419）|
| address_line1   | text       | NOT NULL                         | 住所1                                   |
| address_line2   | text       | NULLABLE                         | 建物名・部屋番号など                    |
| latitude        | numeric(10,7) | NULLABLE                      | 緯度（Google Maps 表示用）             |
| longitude       | numeric(10,7) | NULLABLE                      | 経度                                    |
| phone_number    | text       | NULLABLE                         | 電話番号（タップで発信）               |
| opening_time   | time       | NULLABLE                          | 17:00                               |
| ending_time   | time       | NULLABLE                           | 24:00                               |
| regular_holiday | text       | NULLABLE                         | 不定休など曜日で表せない休業の補足テキスト。管理画面の営業時間ブロックで入力（POST/PUT で `bars.regular_holiday` に保存）。ユーザー画面の店舗詳細「基本情報」タブで曜日別営業時間と併記表示する |
| access          | text       | NULLABLE                         | 交通手段・最寄駅など                    |
| website_url     | text       | NULLABLE                         | 店舗公式サイト URL                      |
| instagram_url   | text       | NULLABLE                         | Instagram URL                           |
| x_url           | text       | NULLABLE                         | X (Twitter) URL                         |
| facebook_url    | text       | NULLABLE                         | Facebook URL                            |
| line_url        | text       | NULLABLE                         | LINE URL                                |
| description     | text       | NULLABLE                         | PR文                                    |
| preview_image_url | text     | NULLABLE                         | 一覧表示用プレビュー画像URL             |
| is_active       | boolean    | NOT NULL DEFAULT true            | 掲載中フラグ（後述の3用途を兼ねる）     |
| created_at      | timestamptz| NOT NULL DEFAULT now()           | 作成日時                                |
| updated_at      | timestamptz| NOT NULL DEFAULT now()           | 更新日時                                |

**`is_active=false` の用途**: 「非掲載」「セルフサーブ登録直後の審査中（`admin_users.approval_status='pending'` と対）」に加え、**admin による店舗の論理削除**にも使う。管理画面の店舗詳細ページ（`/bars/[barId]`）の「店舗を削除」ボタン（admin のみ）から `DELETE /api/bars/[barId]` で `is_active=false` に更新する。物理削除はせず、削除した店舗もログとして残す。削除された店舗は管理画面の一覧（`GET /api/bars` は `is_active=true` で絞り込み）・ユーザー画面の検索（`getBars()` は `isActive:true` で絞り込み）から非表示になる。削除は admin 限定で、bar_owner が API を直接叩いても 403。

---

### 2-2. bar_images

店舗の写真・動画（外観・店内・ビール・料理）。

- **Table name:** `bar_images`
- **Description:** 店舗ごとの画像・動画（外観/店内/ビール/料理など）

#### Columns

| Column       | Type        | Constraints                         | Description                                  |
|--------------|------------|--------------------------------------|----------------------------------------------|
| id           | bigserial  | PK                                   | 画像ID                                       |
| bar_id       | bigint     | NOT NULL, FK → bars(id)             | 紐づく店舗                                   |
| media_type   | text       | NOT NULL DEFAULT 'image'             | 'image' / 'video'（画像または動画）          |
| image_type   | text       | NOT NULL                             | 'exterior' / 'interior' / 'beer' / 'food' など |
| image_url    | text       | NOT NULL                             | 画像・動画URL（Supabase Storage へのパス等） |
| sort_order   | integer    | NOT NULL DEFAULT 0                   | 表示順                                       |
| created_at   | timestamptz| NOT NULL DEFAULT now()               | 作成日時                                     |

---

### 2-2-2. bar_opening_hours

店舗の曜日別・複数時間帯の営業時間。

- **Table name:** `bar_opening_hours`
- **Description:** 店舗の曜日別営業時間（複数時間帯対応）

#### Columns

| Column      | Type        | Constraints                     | Description                             |
|-------------|------------|----------------------------------|-----------------------------------------|
| id          | bigserial  | PK                               | ID                                      |
| bar_id      | bigint     | NOT NULL, FK → bars(id)         | 店舗ID                                  |
| day_of_week | integer    | NOT NULL CHECK (0-6)             | 曜日（0=月, 1=火, ..., 6=日）           |
| open_time   | time       | NOT NULL                         | 開始時刻                                |
| close_time  | time       | NOT NULL                         | 終了時刻                                |
| sort_order  | integer    | NOT NULL DEFAULT 0               | 表示順                                  |
| is_closed   | boolean    | NOT NULL DEFAULT false           | 定休日フラグ                            |
| created_at  | timestamptz| NOT NULL DEFAULT now()           | 作成日時                                |
| updated_at  | timestamptz| NOT NULL DEFAULT now()           | 更新日時                                |

**インデックス**: `bar_id + day_of_week`

**CASCADE削除**: 店舗削除時に関連する営業時間レコードも削除

**書き込み（管理画面）**: 店舗登録（POST）・店舗更新（PUT）の営業時間は「当該 `bar_id` を全削除→整形済みレコードを再登録」で同期する。PostgREST（`supabaseAdmin`）は複数文を1トランザクションにまとめられないため、DELETE 成功後に INSERT が失敗すると営業時間が全消失したまま復元されない。これを防ぐため、DELETE+INSERT を単一トランザクション化する RPC `sync_bar_opening_hours(p_bar_id bigint, p_opening_hours jsonb)` に書き込みを一本化している（`open_time`/`close_time` への `:00` 付与・`is_closed` 反映などの整形は API 側で行い、整形済み jsonb 配列を RPC に渡す）。

**使用例**:
- 複数時間帯: 昼営業（11:00-14:00）+ 夜営業（17:00-23:00）を2レコードで表現
- 定休日: `is_closed=true` のレコードで表現
- 24時間営業: `open_time=00:00, close_time=23:59` で表現
- 翌日にまたがる営業: `open_time=17:00, close_time=02:00` など

---

### 2-3. beer_categories

ビールのカテゴリ（IPA / ピルスナー など）。

- **Table name:** `beer_categories`
- **Description:** ビール種別マスタ

#### Columns

| Column      | Type        | Constraints              | Description          |
|-------------|------------|--------------------------|----------------------|
| id          | bigserial  | PK                       | カテゴリID           |
| name        | text       | NOT NULL, UNIQUE         | カテゴリ名（IPA 等） |
| is_active   | boolean    | NOT NULL DEFAULT true    | 使用中フラグ         |
| created_at  | timestamptz| NOT NULL DEFAULT now()   | 作成日時             |
| updated_at  | timestamptz| NOT NULL DEFAULT now()   | 更新日時             |

**初期マスタデータ**:
1. IPA
2. ピルスナー
3. スタウト
4. ヴァイツェン
5. ペールエール

マイグレーション（`20260715000000_seed_beer_categories.sql`）で `ON CONFLICT (name) DO NOTHING` により冪等投入する（Issue #428）。従来 `beer_categories` はローカル専用の `seed.e2e.sql` にしか投入経路が無く、`migrate.yml`（`supabase db push` ＝マイグレーションのみ適用）では preview / production の remote DB に届かず、管理画面のメニュー登録でビールカテゴリのプルダウンが空になっていた。`payment_methods` と同じくマイグレーション内 INSERT に一本化して全環境へ届かせる。投入するカテゴリはユーザー画面の検索フォーム（`apps/web` の `BEER_CATEGORIES`）と語彙を揃える（検索側と登録側の語彙がズレるとヒットしないため）。

---

### 2-4. countries

国マスタ。

- **Table name:** `countries`
- **Description:** 国マスタ

#### Columns

| Column      | Type        | Constraints            | Description          |
|-------------|------------|------------------------|----------------------|
| id          | bigserial  | PK                     | 国ID                 |
| name        | text       | NOT NULL, UNIQUE       | 国名                 |
| is_active   | boolean    | NOT NULL DEFAULT true  | 使用中フラグ         |
| created_at  | timestamptz| NOT NULL DEFAULT now() | 作成日時             |
| updated_at  | timestamptz| NOT NULL DEFAULT now() | 更新日時             |

**初期マスタデータ**: アメリカ / ベルギー / ドイツ / イギリス / チェコ / アイルランド / 日本 / オーストラリア / ニュージーランド / オランダ の10件。

マイグレーション（`20260716000000_seed_countries_regions.sql`）で `ON CONFLICT (name) DO NOTHING` により冪等投入する（Issue #432）。従来 `countries` / `regions` はローカル専用の `seed.sql` にしか投入経路が無く、`migrate.yml`（`supabase db push` ＝マイグレーションのみ適用）では preview / production の remote DB に届かず、管理画面のビールメニュー登録で国・産地のプルダウンが空になっていた（産地はユーザー画面の検索フィルタ `getBeerRegions` とも連動するため検索側にも波及する）。`beer_categories`（#428）と同型の欠陥のため、同じくマイグレーション内 INSERT に一本化して全環境へ届かせる。投入内容は `seed.sql` の現行値を踏襲する（ローカル seed 側の INSERT も自己完結性のため残す）。

---

### 2-5. regions

地域マスタ（ビールの産地、ブルワリーの所在地）。

- **Table name:** `regions`
- **Description:** 地域マスタ（ビールの産地＝ブルワリーの所在地）

#### Columns

| Column      | Type        | Constraints            | Description          |
|-------------|------------|------------------------|----------------------|
| id          | bigserial  | PK                     | 地域ID               |
| name        | text       | NOT NULL               | 地域名               |
| country_id  | bigint     | NOT NULL, FK → countries(id) | 国ID           |
| is_active   | boolean    | NOT NULL DEFAULT true  | 使用中フラグ         |
| created_at  | timestamptz| NOT NULL DEFAULT now() | 作成日時             |
| updated_at  | timestamptz| NOT NULL DEFAULT now() | 更新日時             |

UNIQUE制約: `country_id + name`

**初期マスタデータ**: 各国の代表的ビール産地（例: 日本＝静岡 / 長野 / 北海道 / 東京 / 大阪 / 横浜、アメリカ＝カリフォルニア / オレゴン / コロラド / ワシントン ほか）。`countries` と同じマイグレーション（`20260716000000_seed_countries_regions.sql`）で投入する。`country_id` はハードコードせず `CROSS JOIN countries c WHERE c.name = '<国名>'` のサブクエリで動的解決し、`ON CONFLICT (country_id, name) DO NOTHING` で冪等投入する（Issue #432。詳細は `countries` を参照）。

---

### 2-6. breweries

醸造所情報。

- **Table name:** `breweries`
- **Description:** ビールの醸造所マスタ

#### Columns

| Column      | Type        | Constraints            | Description          |
|-------------|------------|------------------------|----------------------|
| id          | bigserial  | PK                     | 醸造所ID             |
| name        | text       | NOT NULL, UNIQUE       | 醸造所名             |
| country_id  | bigint     | NOT NULL, FK → countries(id) | 国ID           |
| region_id   | bigint     | NULLABLE, FK → regions(id) | 地域ID           |
| website_url | text       | NULLABLE               | Webサイト            |
| is_active   | boolean    | NOT NULL DEFAULT true  | 使用中フラグ         |
| created_at  | timestamptz| NOT NULL DEFAULT now() | 作成日時             |
| updated_at  | timestamptz| NOT NULL DEFAULT now() | 更新日時             |

---

### 2-7. beers

ビール単体の情報（ブランド）。

- **Table name:** `beers`
- **Description:** ビール銘柄マスタ

#### Columns

| Column           | Type        | Constraints                       | Description                 |
|------------------|------------|------------------------------------|-----------------------------|
| id               | bigserial  | PK                                 | ビールID                    |
| name             | text       | NOT NULL                           | ビール名                    |
| beer_category_id | bigint     | NOT NULL, FK → beer_categories(id) | カテゴリ                     |
| brewery_id       | bigint     | NULLABLE, FK → breweries(id)       | 醸造所                       |
| region_id        | bigint     | NULLABLE, FK → regions(id)         | 地域ID（産地）              |
| abv              | numeric(4,2)| NULLABLE                          | アルコール度数（ABV, %）。管理画面のビールメニュー登録（`POST /api/bars/[barId]/menus/beers`）で `beers` INSERT 時に保存し、編集（`PUT /api/bars/[barId]/menus/beers/[menuId]`）で `bar_beer_menus` 更新後に関連 `beers` を UPDATE して同期する。任意入力（未入力は null）、範囲 0〜99.99 のバリデーションあり（範囲外・非数値は 400）。ユーザー画面・管理画面のメニュー詳細で表示 |
| ibu              | integer    | NULLABLE                           | IBU                         |
| description      | text       | NULLABLE                           | 説明文                      |
| image_url        | text       | NULLABLE                           | サムネイル画像              |
| is_active        | boolean    | NOT NULL DEFAULT true              | 使用中フラグ                |
| created_at       | timestamptz| NOT NULL DEFAULT now()             | 作成日時                    |
| updated_at       | timestamptz| NOT NULL DEFAULT now()             | 更新日時                    |

---

### 2-8. bar_beer_menus

店舗ごとのビールメニュー。

- **Table name:** `bar_beer_menus`
- **Description:** 店舗で提供しているビールのメニュー

#### Columns

| Column       | Type        | Constraints                     | Description                         |
|--------------|------------|----------------------------------|-------------------------------------|
| id           | bigserial  | PK                               | メニューID                          |
| bar_id       | bigint     | NOT NULL, FK → bars(id)         | 店舗ID                              |
| beer_id      | bigint     | NOT NULL, FK → beers(id)        | ビールID                            |
| description  | text       | NULLABLE                         | メニュー用説明                      |
| image_url    | text       | NULLABLE                         | 写真                                |
| is_active    | boolean    | NOT NULL DEFAULT true            | 提供中フラグ                        |
| created_at   | timestamptz| NOT NULL DEFAULT now()           | 作成日時                            |
| updated_at   | timestamptz| NOT NULL DEFAULT now()           | 更新日時                            |

---

### 2-8-2. bar_beer_menu_sizes

ビールメニューのサイズ・価格バリエーション。

- **Table name:** `bar_beer_menu_sizes`
- **Description:** ビールメニューごとのサイズ/価格（1メニューに複数設定可能）

#### Columns

| Column            | Type        | Constraints                              | Description                 |
|-------------------|------------|-------------------------------------------|-----------------------------|
| id                | bigserial  | PK                                        | ID                          |
| bar_beer_menu_id  | bigint     | NOT NULL, FK → bar_beer_menus(id)         | ビールメニューID            |
| size_name         | text       | NOT NULL                                  | サイズ名（例: "パイント", "ハーフ", "Sサイズ"）|
| price             | integer    | NULLABLE                                  | 価格（オプション）          |
| sort_order        | integer    | NOT NULL DEFAULT 0                        | 表示順                      |
| created_at        | timestamptz| NOT NULL DEFAULT now()                    | 作成日時                    |
| updated_at        | timestamptz| NOT NULL DEFAULT now()                    | 更新日時                    |

**CASCADE削除**: ビールメニュー削除時に関連するサイズ/価格レコードも削除

---

### 2-9. bar_food_menus

店舗ごとのフードメニュー。

- **Table name:** `bar_food_menus`
- **Description:** 店舗の料理メニュー

#### Columns

| Column       | Type        | Constraints                     | Description            |
|--------------|------------|----------------------------------|------------------------|
| id           | bigserial  | PK                               | メニューID             |
| bar_id       | bigint     | NOT NULL, FK → bars(id)         | 店舗ID                 |
| name         | text       | NOT NULL                         | 料理名                 |
| price        | integer    | NULLABLE                         | 価格                    |
| description  | text       | NULLABLE                         | 説明文                 |
| image_url    | text       | NULLABLE                         | 画像URL                |
| is_active    | boolean    | NOT NULL DEFAULT true            | 提供中フラグ           |
| created_at   | timestamptz| NOT NULL DEFAULT now()           | 作成日時               |
| updated_at   | timestamptz| NOT NULL DEFAULT now()           | 更新日時               |

---

## 3. クーポン・記事

### 3-1. bar_coupons

店舗が発行するクーポン。

- **Table name:** `bar_coupons`
- **Description:** 店舗ごとのクーポン定義

#### Columns

| Column          | Type           | Constraints                  | Description             |
|-----------------|----------------|------------------------------|-------------------------|
| id              | bigserial      | PK                           | クーポンID              |
| bar_id          | bigint         | NOT NULL, FK → bars(id)      | 店舗ID                  |
| title           | text           | NOT NULL                     | 見出し                  |
| description     | text           | NULLABLE                     | 内容文                  |
| discount_type   | text           | NOT NULL                     | 割引タイプ（'percentage', 'fixed_amount'） |
| discount_value  | numeric(10,2)  | NOT NULL                     | 割引値（%または金額）   |
| code            | text           | NULLABLE                     | クーポンコード（任意）  |
| usage_limit     | integer        | NULLABLE                     | 利用回数上限（NULLで無制限） |
| used_count      | integer        | NOT NULL DEFAULT 0           | 利用回数                |
| valid_from      | timestamptz    | NULLABLE                     | 有効期間開始            |
| valid_until     | timestamptz    | NULLABLE                     | 有効期間終了            |
| is_active       | boolean        | NOT NULL DEFAULT true        | 掲載中フラグ            |
| created_at      | timestamptz    | NOT NULL DEFAULT now()       | 作成日時                |
| updated_at      | timestamptz    | NOT NULL DEFAULT now()       | 更新日時                |

**インデックス**:
- `bar_id`, `is_active`

---

### 3-2. user_coupons

ユーザーが取得したクーポン。

- **Table name:** `user_coupons`
- **Description:** ユーザーごとの取得済クーポン

#### Columns

| Column        | Type        | Constraints                       | Description          |
|---------------|------------|------------------------------------|----------------------|
| id            | bigserial  | PK                                 | ID                   |
| user_id       | uuid       | NOT NULL, FK → user_profiles(user_id) | ユーザーID       |
| coupon_id     | bigint     | NOT NULL, FK → bar_coupons(id)     | クーポンID          |
| obtained_at   | timestamptz| NOT NULL DEFAULT now()             | 取得日時            |
| used_at       | timestamptz| NULLABLE                           | 使用日時            |
| is_used       | boolean    | NOT NULL DEFAULT false             | 使用済みフラグ      |

**UNIQUE制約**: `(user_id, coupon_id)`（1ユーザー1クーポンにつき1レコード）

**二重取得の防止**: `(user_id, coupon_id)` に DB の UNIQUE 制約を張り、二重取得を DB レベルで担保する。ユーザー画面のクーポン取得アクション（`apps/web` の `obtainCoupon`）は、事前の存在チェック（UX フィードバック用）で取得済みを返しつつ、並行リクエスト（取得ボタン連打）による TOCTOU（存在チェックをすり抜けた並行 INSERT）は UNIQUE 制約違反（Prisma の `P2002`）を「既に取得済み」として catch することで、最終的に1レコードへ収束させる。

**取得可否の判定（`obtainCoupon`）**: `bar_coupons.is_active=true` かつ有効期間内（`valid_from` が未来でなく `valid_until` が過去でない。いずれも NULL なら該当方向の制限なし）、かつ `usage_limit` が非 NULL の場合は `used_count < usage_limit` のときのみ取得できる。`used_count` は「利用回数」であり、取得（`user_coupons` への INSERT）ではインクリメントしない。

**利用（消し込み）の判定と書き込み（`redeemCoupon`）**: マイページ「持っているクーポン」タブ（`/mypage`）から本人が「クーポンを利用する」を押すと、取得済み `user_coupons` レコードを利用（消し込み）する。利用は `user_coupons.is_used=true` / `used_at=now()` への更新と `bar_coupons.used_count` の +1 インクリメントを同時に行う。取得ボタン連打などの並行リクエストで `used_count` が破綻しないよう、営業時間・支払い方法の同期と同じく DELETE/UPDATE の原子化を RPC に一本化する（RPC `use_user_coupon(p_user_coupon_id bigint, p_user_id uuid)`）。RPC は対象 `user_coupons` を `FOR UPDATE` でロックしてから検証・更新し、判別可能な文字列コード（`ok` / `already_used` / `expired` / `limit_reached` / `not_found`）を返す。利用可否は「本人の未利用レコードであること」「`bar_coupons.is_active=true`」「有効期間内」「`usage_limit` が非 NULL の場合は `used_count < usage_limit`」で判定する。他人が取得したクーポンは `p_user_id` の一致で弾かれ `not_found` を返す。利用（使用済みにする）はここまでを対象とし、利用の取り消し（再有効化）フローは未対応。

---

### 3-3. articles

店舗からの投稿（ブログ/インタビュー記事）。

- **Table name:** `articles`
- **Description:** 店舗ごとの記事（「お店からの投稿」タブ）

#### Columns

| Column       | Type        | Constraints                    | Description     |
|--------------|------------|---------------------------------|-----------------|
| id           | bigserial  | PK                              | 記事ID          |
| bar_id       | bigint     | NOT NULL, FK → bars(id)         | 店舗ID          |
| title        | text       | NOT NULL                        | 記事タイトル    |
| body         | text       | NOT NULL                        | 記事本文        |
| image_url    | text       | NULLABLE                        | 画像1（サムネイル兼用）|
| image_url_2  | text       | NULLABLE                        | 画像2           |
| image_url_3  | text       | NULLABLE                        | 画像3           |
| status       | text       | NOT NULL DEFAULT 'draft'        | ステータス（'draft', 'published', 'scheduled'） |
| published_at | timestamptz| NULLABLE                        | 公開日時        |
| deleted_at   | timestamptz| NULLABLE                        | 削除日時（論理削除） |
| created_at   | timestamptz| NOT NULL DEFAULT now()          | 作成日時        |
| updated_at   | timestamptz| NOT NULL DEFAULT now()          | 更新日時        |

---

### 3-4. article_likes

記事への「いいね」。

- **Table name:** `article_likes`
- **Description:** 記事に対するいいね

#### Columns

| Column       | Type        | Constraints                         | Description       |
|--------------|------------|--------------------------------------|-------------------|
| id           | bigserial  | PK                                   | ID                |
| article_id   | bigint     | NOT NULL, FK → articles(id)          | 記事ID            |
| user_id      | uuid       | NOT NULL, FK → user_profiles(id)     | いいねしたユーザー |
| created_at   | timestamptz| NOT NULL DEFAULT now()               | いいね日時         |

`article_id + user_id` に UNIQUE 制約を張る想定。

---

## 4. 投稿・タイムライン・お気に入り

### 4-1. posts

ユーザーの店舗に対する投稿（写真＋本文）。

- **Table name:** `posts`
- **Description:** ユーザー投稿（タイムライン/店舗タブに表示）

#### Columns

| Column       | Type        | Constraints                         | Description                 |
|--------------|------------|--------------------------------------|-----------------------------|
| id           | bigserial  | PK                                   | 投稿ID                      |
| user_id      | uuid       | NOT NULL, FK → user_profiles(user_id)| 投稿者ユーザーID           |
| bar_id       | bigint     | NOT NULL, FK → bars(id)             | 紐づく店舗ID                |
| body         | text       | NOT NULL                             | 投稿本文                    |
| like_count   | integer    | NOT NULL DEFAULT 0                   | いいね数（集計用）          |
| created_at   | timestamptz| NOT NULL DEFAULT now()               | 作成日時                    |
| updated_at   | timestamptz| NOT NULL DEFAULT now()               | 更新日時                    |

---

### 4-2. post_images

投稿に紐づく写真（最大4枚想定）。

- **Table name:** `post_images`
- **Description:** ユーザー投稿の画像

#### Columns

| Column       | Type        | Constraints                   | Description           |
|--------------|------------|--------------------------------|-----------------------|
| id           | bigserial  | PK                             | 画像ID                |
| post_id      | bigint     | NOT NULL, FK → posts(id)       | 投稿ID                |
| image_url    | text       | NOT NULL                       | 画像URL               |
| sort_order   | integer    | NOT NULL DEFAULT 0             | 表示順                |
| created_at   | timestamptz| NOT NULL DEFAULT now()         | 作成日時              |

---

### 4-3. post_likes

投稿への「いいね」。

- **Table name:** `post_likes`
- **Description:** 投稿に対するいいね

#### Columns

| Column       | Type        | Constraints                         | Description       |
|--------------|------------|--------------------------------------|-------------------|
| id           | bigserial  | PK                                   | ID                |
| post_id      | bigint     | NOT NULL, FK → posts(id)             | 投稿ID            |
| user_id      | uuid       | NOT NULL, FK → user_profiles(user_id)| いいねしたユーザー |
| created_at   | timestamptz| NOT NULL DEFAULT now()               | いいね日時         |

`post_id + user_id` に UNIQUE 制約を張る想定。

---

### 4-4. user_follow_relations

フォロー / フォロワー関係。

- **Table name:** `user_follow_relations`
- **Description:** ユーザー間のフォロー関係

#### Columns

| Column        | Type        | Constraints                         | Description                     |
|---------------|------------|--------------------------------------|---------------------------------|
| id            | bigserial  | PK                                   | ID                              |
| follower_id   | uuid       | NOT NULL, FK → user_profiles(user_id)| フォローする側                  |
| followee_id   | uuid       | NOT NULL, FK → user_profiles(user_id)| フォローされる側                |
| created_at    | timestamptz| NOT NULL DEFAULT now()               | フォローした日時                |

`follower_id + followee_id` に UNIQUE 制約。

---

### 4-5. favorite_bars

ユーザーのお気に入りバー。

- **Table name:** `favorite_bars`
- **Description:** ユーザーのお気に入り店舗

#### Columns

| Column      | Type        | Constraints                         | Description   |
|-------------|------------|--------------------------------------|---------------|
| id          | bigserial  | PK                                   | ID            |
| user_id     | uuid       | NOT NULL, FK → user_profiles(user_id)| ユーザーID    |
| bar_id      | bigint     | NOT NULL, FK → bars(id)             | 店舗ID        |
| created_at  | timestamptz| NOT NULL DEFAULT now()               | 登録日時      |

---

## 5. 支払い方法

### 5-1. payment_methods

決済手段マスタ。

- **Table name:** `payment_methods`
- **Description:** 決済手段マスタ

#### Columns

| Column        | Type        | Constraints              | Description          |
|---------------|------------|--------------------------|----------------------|
| id            | bigserial  | PK                       | 決済手段ID           |
| name          | text       | NOT NULL, UNIQUE         | 決済手段名           |
| display_order | integer    | NOT NULL DEFAULT 0       | 表示順               |
| is_active     | boolean    | NOT NULL DEFAULT true    | 使用中フラグ         |
| created_at    | timestamptz| NOT NULL DEFAULT now()   | 作成日時             |
| updated_at    | timestamptz| NOT NULL DEFAULT now()   | 更新日時             |

**初期マスタデータ**:
1. 現金
2. クレジットカード
3. 電子マネー
4. QRコード決済

---

### 5-2. bar_payment_methods

店舗と決済手段の中間テーブル。

- **Table name:** `bar_payment_methods`
- **Description:** 店舗×決済手段の中間テーブル

#### Columns

| Column            | Type        | Constraints                            | Description       |
|-------------------|-------------|----------------------------------------|-------------------|
| id                | bigserial   | PK                                     | ID                |
| bar_id            | bigint      | NOT NULL, FK → bars(id)               | 店舗ID            |
| payment_method_id | bigint      | NOT NULL, FK → payment_methods(id)    | 決済手段ID        |
| created_at        | timestamptz | NOT NULL DEFAULT now()                 | 作成日時          |

**UNIQUE制約**: `bar_id + payment_method_id`

**CASCADE削除**: 店舗削除時に関連する `bar_payment_methods` も削除される

**書き込み（管理画面）**: 店舗編集（PUT）の支払い方法は「当該 `bar_id` を全削除→選択分を再登録」で同期する。営業時間と同様に PostgREST では DELETE+INSERT を1トランザクションにできないため、原子化した RPC `sync_bar_payment_methods(p_bar_id bigint, p_payment_method_ids bigint[])` に一本化している。INSERT 失敗時は DELETE ごとロールバックされ、既存の支払い方法が保持される。API 側で `payment_method_ids` の整数検証・重複除去を行い、RPC 内でも `DISTINCT` で UNIQUE 制約 `bar_id + payment_method_id` 違反を二重防御する。

---

## 6. 閲覧履歴・通知

### 6-1. view_histories

店舗の閲覧履歴（閲覧履歴ページ用）。

- **Table name:** `view_histories`
- **Description:** ユーザーによる店舗閲覧ログ

#### Columns

| Column      | Type        | Constraints                         | Description    |
|-------------|------------|--------------------------------------|----------------|
| id          | bigserial  | PK                                   | ID             |
| user_id     | uuid       | NOT NULL, FK → user_profiles(user_id)| ユーザーID     |
| bar_id      | bigint     | NOT NULL, FK → bars(id)             | 店舗ID         |
| viewed_at   | timestamptz| NOT NULL DEFAULT now()               | 閲覧日時       |

---

### 6-2. notifications

通知（いいね／フォロー／お気に入り店舗の新記事など）。

- **Table name:** `notifications`
- **Description:** ユーザーへの通知（通知一覧ページ用）

#### Columns

| Column        | Type        | Constraints                         | Description                               |
|---------------|------------|--------------------------------------|-------------------------------------------|
| id            | bigserial  | PK                                   | 通知ID                                    |
| user_id       | uuid       | NOT NULL, FK → user_profiles(user_id)| 通知対象ユーザー                          |
| type          | text       | NOT NULL                             | 'post_liked', 'new_article', 'followed'など |
| title         | text       | NOT NULL                             | 通知タイトル文                            |
| message       | text       | NOT NULL                             | 通知本文                                  |
| link_url      | text       | NULLABLE                             | 遷移先URL（投稿/店舗/記事など）           |
| is_read       | boolean    | NOT NULL DEFAULT false               | 既読フラグ                                 |
| created_at    | timestamptz| NOT NULL DEFAULT now()               | 作成日時                                   |

**生成される `type` と発火タイミング**:

| type          | 発火タイミング                                                                 | title      | message 例                                  | link_url 例           |
|---------------|--------------------------------------------------------------------------------|------------|---------------------------------------------|-----------------------|
| `post_liked`  | 自分の投稿に他ユーザーがいいねしたとき（`apps/web` の `togglePostLike`）。自分の投稿への自己いいねは除外 | いいね     | `${ニックネーム}さんがあなたの投稿にいいねしました` | `/timeline`           |
| `followed`    | 他ユーザーにフォローされたとき（`apps/web` の `followUser`）。自己フォローは除外。フォロー解除では生成しない | フォロー   | `${ニックネーム}さんにフォローされました`        | `/users/[userId]`（フォローした側のアプリ内ユーザーID `user_profiles.id`） |
| `new_article` | お気に入り登録した店舗が記事を公開したとき（`apps/admin` の記事 POST / PUT で status が published へ遷移した瞬間）。配信対象は `favorite_bars` 経由で解決。published のまま再保存した場合は二重通知防止のため生成しない。予約公開（scheduled→published）を実行するバッチは未実装のため、scheduled は通知対象外 | 新着記事   | `${店舗名}が新しい記事「${記事タイトル}」を公開しました` | `/articles/[articleId]` |

---

## 7. ログ関連（任意で実装）

### 7-1. login_histories

ログイン履歴（セキュリティ・分析用）。MVPでは必須ではないが、将来用に設計。

- **Table name:** `login_histories`
- **Description:** ユーザーのログイン履歴

#### Columns

| Column        | Type        | Constraints                         | Description               |
|---------------|------------|--------------------------------------|---------------------------|
| id            | bigserial  | PK                                   | ID                        |
| user_id       | uuid       | NOT NULL, FK → user_profiles(user_id)| ユーザーID                |
| logged_in_at  | timestamptz| NOT NULL DEFAULT now()               | ログイン日時              |
| login_status  | text       | NOT NULL                             | 'success' / 'failure' など|
| ip_address    | text       | NULLABLE                             | IPアドレス                |
| user_agent    | text       | NULLABLE                             | ブラウザ情報              |
| auth_provider | text       | NULLABLE                             | 'email', 'google', 'x' 等 |

---

## 8. 管理画面専用テーブル

BeerSalonAdmin（管理画面）専用のテーブル。ユーザー向けアプリでは使用しない。

### 8-1. admin_users

管理画面のログインユーザー（バーオーナー、システム管理者）。

**※重要**: `user_profiles`（ユーザー向けアプリのユーザー）とは完全に別のテーブル。

- **Table name:** `admin_users`
- **Description:** 管理画面のバーオーナー・システム管理者アカウント

#### Columns

| Column          | Type        | Constraints                     | Description                 |
|-----------------|------------|----------------------------------|-----------------------------|
| id              | uuid       | PK, default gen_random_uuid()   | 管理ユーザーID              |
| bar_manage_id   | text       | NOT NULL, UNIQUE                | 店舗管理ID（スラッグ形式のログインID。例: `fuji-beer-bar`）|
| password_hash   | text       | NOT NULL                         | パスワードハッシュ          |
| name            | text       | NOT NULL                         | 氏名                        |
| role            | text       | NOT NULL DEFAULT 'bar_owner'    | 権限（`bar_owner`, `admin`）|
| bar_id          | bigint     | NULLABLE, FK → bars(id)         | 紐づく店舗ID（bar_ownerは必須、adminはNULL）|
| contact_email   | text       | NULLABLE                         | 店舗管理者メールアドレス（請求書送付用）|
| contact_phone   | text       | NULLABLE                         | 店舗管理者電話番号（トラブル時連絡用）|
| approval_status | text       | NOT NULL DEFAULT 'approved' CHECK (in 'pending'/'approved'/'rejected') | セルフサーブ登録の承認状態 |
| is_active       | boolean    | NOT NULL DEFAULT true            | アカウント有効フラグ        |
| created_at      | timestamptz| NOT NULL DEFAULT now()           | 作成日時                    |
| updated_at      | timestamptz| NOT NULL DEFAULT now()           | 更新日時                    |

**インデックス**:
- `bar_manage_id` (UNIQUE)
- `bar_id`

**運用ルール**:
- 1店舗 = 1アカウント（店舗スタッフ全員で `bar_manage_id` とパスワードを共有してログイン）
- 店舗登録時に `admin_users` レコードも自動作成される

**承認ステータス（`approval_status`）**:
- 店舗登録の経路により初期値が異なる:
  - admin 手動作成（`POST /api/bars` / `/bars/new`）: 従来どおり承認不要。列は `DEFAULT 'approved'` で作成される
  - 店舗セルフサーブ登録（`POST /api/bars/register` / `/bars/register`）: `'pending'`（審査中）で作成し、あわせて `bars.is_active=false` にして承認まで非公開にする
- ログイン API（`POST /api/auth/login`）は `approval_status='pending'`/`'rejected'` のアカウントを 403 で弾く（`'approved'` のみログイン可能）
- admin が承認（`POST /api/bars/[barId]/approve`）すると `approval_status='approved'`・`bars.is_active=true` に更新され、ログイン可能・ユーザー画面に公開される
- 既存レコードは `DEFAULT 'approved'` により後方互換（既存 admin/bar_owner のログインに影響しない）
- `'rejected'`（却下）値は予約済みだが、却下操作の UI は本スコープ外（別 Issue）

**権限**:
- `bar_owner`: 自店舗（`bar_id` で紐づく店舗）の全データを編集可能
- `admin`: 全店舗の店舗情報（`bars`）を閲覧・編集可能。ただし店舗配下データ（メニュー・記事・クーポン・イベント）は参照のみで編集不可

---

### 8-2. admin_password_reset_tokens

管理画面のパスワード再設定トークン。管理画面はカスタムJWT認証（Supabase Auth 不使用）のため、Supabase のリカバリーフローが使えない。再設定用トークンを保持する専用テーブル。

- **Table name:** `admin_password_reset_tokens`
- **Description:** 管理画面パスワード再設定の一時トークン（`/password/forgot` で発行、`/password/reset` で消費）

#### Columns

| Column          | Type        | Constraints                                        | Description                 |
|-----------------|------------|-----------------------------------------------------|-----------------------------|
| id              | uuid       | PK, default gen_random_uuid()                       | トークンID                  |
| admin_user_id   | uuid       | NOT NULL, FK → admin_users(id) ON DELETE CASCADE    | 対象の管理ユーザー          |
| token_hash      | text       | NOT NULL                                            | トークンの SHA-256 ハッシュ（平文は保存しない）|
| expires_at      | timestamptz| NOT NULL                                            | 有効期限（発行から1時間）   |
| used_at         | timestamptz| NULLABLE                                            | 使用日時（二重使用防止。未使用は NULL）|
| created_at      | timestamptz| NOT NULL DEFAULT now()                              | 作成日時                    |

**インデックス**:
- `admin_user_id`
- `token_hash`

**運用ルール**:
- トークンの平文は DB に保存せず、SHA-256 ハッシュのみを保持する（`/password/reset` は受け取った平文を同じ方式でハッシュ化して一致検索する）
- 検証は「ハッシュ一致 ∧ `used_at` が NULL ∧ `expires_at` が未来」の全成立で行う。いずれか欠けると無効
- パスワード更新成功後にのみ `used_at` を記録する（更新失敗時にトークンだけ失効させない）
- RLS 有効化（deny-by-default）。管理画面は `supabaseAdmin`（service_role）経由で RLS をバイパスする

### 8-2-1. admin_auth_rate_limits

管理画面の認証まわり（login / bars/register / password/forgot / password/reset）の試行回数（Issue #608）。Vercel のサーバーレスではメモリ上で数えても効かないため、全インスタンスで共有できる DB に置く。

- **Table name:** `admin_auth_rate_limits`
- **Description:** key ごとの試行回数と時間枠の開始時刻

#### Columns

| Column            | Type        | Constraints | Description |
|-------------------|-------------|-------------|-------------|
| key               | text        | PK          | `<scope>:<id\|ip>:<値の SHA-256>`（例: `login:id:<店舗IDの SHA-256>`）。店舗IDも IP も SHA-256 にして保存する（IP を残さないため・任意の長さの入力でも key の長さを一定にするため） |
| count             | integer     | NOT NULL    | 時間枠の中での回数 |
| window_started_at | timestamptz | NOT NULL    | 時間枠の開始時刻 |
| expires_at        | timestamptz | NOT NULL    | 時間枠の終了時刻（開始時刻＋時間枠の秒数）。インデックス `idx_admin_auth_rate_limits_expires_at` |

**関数**（EXECUTE はどちらも service_role だけ）:
- `consume_admin_rate_limit(p_key text, p_window_seconds integer, p_now timestamptz)`: `expires_at` を過ぎた行をすべて消してから、回数を1つ足して `(count, window_started_at)` を返す。時間枠が過ぎていれば 1 から数え直す。足し算は `INSERT ... ON CONFLICT DO UPDATE` の1文なので、同時に呼んでも数を取りこぼさない
- `release_admin_rate_limit(p_key text)`: 回数を1つ減らす（0 より下げない）。ログインに成功したとき、IP ごとの回数から外すのに使う

**運用ルール**:
- RLS 有効化（deny-by-default）。管理画面は `supabaseAdmin`（service_role）経由で使う
- 上限の値と数え方は routing.md 3-1 を参照
- 古い行は `consume_admin_rate_limit` が呼ばれるたびに消す（key には利用者が入力した任意の店舗IDも入るため、残すと存在しない ID を送るだけで行が増え続ける）
- 第三者がわざと失敗を重ねると、その店舗の本人もログイン（15分）・パスワード再設定の申請（1時間）ができなくなる。問い合わせがあれば、admin が `key` = `login:id:<店舗IDの SHA-256>`（再設定は `forgot:id:…`）の行を消すと解除できる

---

### 8-2-2. admin_sessions

管理画面のログインセッション（Issue #609）。JWT の `jti` がこの行の id を指す。毎リクエストでこの行を確かめ、失効・期限切れなら通さない。

- **Table name:** `admin_sessions`
- **Description:** ログイン1回ごとのセッション（端末ごとに失効できる）

#### Columns

| Column        | Type        | Constraints                                      | Description |
|---------------|-------------|--------------------------------------------------|-------------|
| id            | uuid        | PK, default gen_random_uuid()                    | セッションID（JWT の `jti`） |
| admin_user_id | uuid        | NOT NULL, FK → admin_users(id) ON DELETE CASCADE | ログインしたユーザー |
| expires_at    | timestamptz | NOT NULL                                         | 有効期限（ログインから7日。JWT と同じ） |
| revoked_at    | timestamptz | NULLABLE                                         | 失効日時（ログアウト・パスワード変更など。有効なら NULL） |
| created_at    | timestamptz | NOT NULL DEFAULT now()                           | 作成日時 |

**インデックス**:
- `admin_user_id`

**運用ルール**:
- 有効なのは「`revoked_at` が NULL ∧ `expires_at` が未来 ∧ ユーザーが `is_active=true` ∧ `approval_status='approved'`」のときだけ
- ログイン時に、そのユーザーの期限切れの行を消してから新しい行を作る
- RLS 有効化（deny-by-default）。管理画面は `supabaseAdmin`（service_role）経由で使う

---

### 8-3. subscription_plans

サブスクリプションプラン定義。

- **Table name:** `subscription_plans`
- **Description:** サブスクリプションのプラン定義マスタ

#### Columns

| Column          | Type        | Constraints                     | Description                 |
|-----------------|------------|----------------------------------|-----------------------------|
| id              | bigserial  | PK                               | プランID                    |
| name            | text       | NOT NULL                         | プラン名                    |
| stripe_price_id | text       | NOT NULL                         | Stripe Price ID             |
| price           | integer    | NOT NULL                         | 価格                        |
| currency        | text       | NOT NULL                         | 通貨コード（'jpy' 等）     |
| interval        | text       | NOT NULL                         | 課金間隔（'month', 'year'） |
| features        | jsonb      | NULLABLE                         | プラン機能一覧              |
| is_active       | boolean    | NOT NULL DEFAULT true            | 有効フラグ                  |
| created_at      | timestamptz| NOT NULL DEFAULT now()           | 作成日時                    |
| updated_at      | timestamptz| NOT NULL DEFAULT now()           | 更新日時                    |

**初期データ**: 店舗月額プラン（¥5,000/月・`interval='month'`・`currency='jpy'`）を seed で1件投入する（#335 の課金開始フローが is_active な1件を参照して Checkout に渡すため）。`stripe_price_id` は seed 時点では placeholder（`price_placeholder_5000_monthly`）であり、Stripe ダッシュボードで作成した実 Price ID（`price_xxx`）へ手動で差し替える必要がある。

---

### 8-4. bar_subscriptions

バーごとのサブスクリプション情報（Stripe連携）。

- **Table name:** `bar_subscriptions`
- **Description:** バーごとのサブスクリプション状態

#### Columns

| Column                  | Type        | Constraints                              | Description                        |
|-------------------------|------------|-------------------------------------------|------------------------------------|
| id                      | bigserial  | PK                                        | サブスクリプションID               |
| bar_id                  | bigint     | NOT NULL, FK → bars(id)                   | バーID                             |
| subscription_plan_id    | bigint     | NOT NULL, FK → subscription_plans(id)     | プランID                           |
| stripe_customer_id      | text       | NOT NULL                                  | Stripe顧客ID                      |
| stripe_subscription_id  | text       | NOT NULL, UNIQUE                          | StripeサブスクリプションID（webhook の at-least-once 配信でも upsert が二重行を作らないよう一意） |
| status                  | text       | NOT NULL DEFAULT 'active'                 | ステータス（'active', 'canceled', 'past_due', 'trialing', 'incomplete'） |
| current_period_start    | timestamptz| NOT NULL                                  | 現在の課金期間開始日               |
| current_period_end      | timestamptz| NOT NULL                                  | 現在の課金期間終了日               |
| cancel_at_period_end    | boolean    | NOT NULL DEFAULT false                    | 期間終了時にキャンセルするか       |
| canceled_at             | timestamptz| NULLABLE                                  | キャンセル日時                     |
| created_at              | timestamptz| NOT NULL DEFAULT now()                    | 作成日時                           |
| updated_at              | timestamptz| NOT NULL DEFAULT now()                    | 更新日時                           |

**インデックス**:
- `bar_id`
- `stripe_customer_id`
- `stripe_subscription_id`（UNIQUE 制約により一意インデックス）
- `bar_id`（部分ユニーク: `WHERE status IN ('active','trialing','past_due')`）。1店舗につき有効サブスクを1件に制限し、checkout 連打・並行リクエストによる二重サブスク（二重課金）を DB レイヤーで防ぐ

**権限**:
- バーオーナー: 自バーのサブスクリプション参照のみ
- プロダクト管理者: 全サブスクリプション参照可能

---

### 8-5. invoices

請求書情報（Stripe連携）。

- **Table name:** `invoices`
- **Description:** バーごとの請求書

#### Columns

| Column              | Type        | Constraints                                | Description                 |
|---------------------|------------|---------------------------------------------|-----------------------------|
| id                  | bigserial  | PK                                          | 請求書ID                    |
| bar_id              | bigint     | NOT NULL, FK → bars(id)                     | バーID                      |
| bar_subscription_id | bigint     | NULLABLE, FK → bar_subscriptions(id)        | サブスクリプションID        |
| stripe_invoice_id   | text       | NOT NULL                                    | Stripe Invoice ID           |
| amount_paid         | integer    | NOT NULL                                    | 支払済み金額                |
| amount_due          | integer    | NOT NULL                                    | 請求金額                    |
| currency            | text       | NOT NULL                                    | 通貨コード                  |
| status              | text       | NOT NULL                                    | ステータス（'paid', 'open', 'void', 'uncollectible'） |
| invoice_pdf         | text       | NULLABLE                                    | PDF URL                     |
| paid_at             | timestamptz| NULLABLE                                    | 支払日時                    |
| created_at          | timestamptz| NOT NULL DEFAULT now()                      | 作成日時                    |

**権限**:
- バーオーナー: 自バーの請求書参照のみ
- プロダクト管理者: 全請求書参照可能

---

### 8-6. bar_events

店舗のイベント情報。管理画面で登録し、ユーザー画面の店舗詳細ページ（イベントタブ）でも表示する。

- **Table name:** `bar_events`
- **Description:** 店舗が開催するイベント（管理画面・ユーザー画面の両方で使用）

#### Columns

| Column       | Type        | Constraints                     | Description            |
|--------------|------------|----------------------------------|------------------------|
| id           | bigserial  | PK                               | イベントID             |
| bar_id       | bigint     | NOT NULL, FK → bars(id)         | 店舗ID                 |
| title        | text       | NOT NULL                         | イベントタイトル       |
| description  | text       | NULLABLE                         | イベント説明文         |
| start_date   | timestamptz| NOT NULL                         | 開始日時               |
| end_date     | timestamptz| NULLABLE                         | 終了日時               |
| image_url    | text       | NULLABLE                         | イベント画像URL        |
| is_active    | boolean    | NOT NULL DEFAULT true            | 掲載中フラグ           |
| created_at   | timestamptz| NOT NULL DEFAULT now()           | 作成日時               |
| updated_at   | timestamptz| NOT NULL DEFAULT now()           | 更新日時               |

**インデックス**:
- `bar_id`

---

### 8-7. 廃止テーブル一覧（履歴）

以下のテーブルは廃止済み。現行スキーマには存在しない。

- `bar_owners` — `admin_users` に `bar_id` カラムを追加して1対1の紐付けに変更したため、中間テーブルを廃止
- `master_beer_styles` — マスタ管理機能の廃止に伴い不要化
- `master_breweries` — マスタ管理機能の廃止に伴い不要化。醸造所情報は Web 側の `breweries` テーブルに一本化
- `master_food_categories` — マスタ管理機能の廃止に伴い不要化
- `master_event_categories` — マスタ管理機能の廃止に伴い不要化

---

## 9. 今回の Prisma/Supabase への渡し方イメージ

- この `database.md` を Claude Code に渡し、
  - 「この設計に基づいて Prisma schema を作成してください」
  - 「Supabase 用のマイグレーション SQL を生成してください」
  といった指示を出す前提。

- フロント側の画面仕様（`routing.md`, `wireframe.md`）と合わせて使うことで、
  - API / Server Actions の設計
  - タイムライン・店舗詳細・クーポン・お気に入り・通知
  を一貫したモデルで実装できるようにする。
