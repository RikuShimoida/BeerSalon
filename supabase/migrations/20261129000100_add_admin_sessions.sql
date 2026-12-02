-- Issue #609: 管理画面のログイン状態を、パスワード変更・無効化・ログアウトで取り消せるようにする。
--
-- 背景: ログイン状態は JWT の署名と有効期限だけで判断しており、発行済みトークンは最大7日間使えた。
-- ログイン1回ごとにセッション行を作り、JWT にはその id（jti）を入れる。毎リクエストで行を確かめ、
-- 失効・期限切れ・ユーザーの無効化があれば通さない。
--
-- Why not admin_users にトークンの世代番号を持つ: ログアウトのたびに世代を上げると、そのユーザーの
-- 全端末が一斉に切れる（店舗のタブレットとオーナーのスマホで同じアカウントを使うことが多い）。
-- セッション行なら「その端末だけ」「ほかの端末だけ」の両方を失効できる。

CREATE TABLE public.admin_sessions (
	id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	admin_user_id uuid NOT NULL REFERENCES public.admin_users (id) ON DELETE CASCADE,
	expires_at    timestamptz NOT NULL,
	revoked_at    timestamptz,
	created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_admin_sessions_admin_user_id
	ON public.admin_sessions (admin_user_id);

-- RLS 有効化（deny-by-default）。管理画面は supabaseAdmin（service_role）経由で使う。
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
