-- Issue #608: 管理画面の認証まわり（login / bars/register / password/forgot / password/reset）に
-- 試行回数の制限を入れる。
--
-- 背景: Vercel のサーバーレスでは関数のインスタンスが使い回されないため、メモリ上で数えても効かない。
-- 全インスタンスで共有できる保存先として DB にカウンタを置く。
--
-- 方針: key（例: "login:id:<店舗ID>" / "login:ip:<IP の SHA-256>"）ごとに、時間枠の開始時刻と回数を持つ。
-- 他テーブルと同様に RLS を有効化して deny-by-default とし、管理画面は service_role 経由で使う。

CREATE TABLE public.admin_auth_rate_limits (
	key               text PRIMARY KEY,
	count             integer NOT NULL,
	window_started_at timestamptz NOT NULL
);

ALTER TABLE public.admin_auth_rate_limits ENABLE ROW LEVEL SECURITY;

-- 回数を1つ足し、足した後の回数と時間枠の開始時刻を返す。時間枠が過ぎていれば 1 から数え直す。
-- Why not アプリ側で読んでから書く: 同時に来たリクエストが同じ回数を読み、上限をすり抜ける。
-- INSERT ... ON CONFLICT DO UPDATE の1文にして、足し算を不可分にする。
-- Why not now() を関数内で使う: 時間枠の切り替わりを IT で確かめられるよう、時刻を引数で受け取る。
CREATE FUNCTION public.consume_admin_rate_limit(
	p_key text,
	p_window_seconds integer,
	p_now timestamptz
)
RETURNS TABLE (count integer, window_started_at timestamptz)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
	INSERT INTO public.admin_auth_rate_limits AS r (key, count, window_started_at)
	VALUES (p_key, 1, p_now)
	ON CONFLICT (key) DO UPDATE SET
		count = CASE
			WHEN r.window_started_at <= p_now - make_interval(secs => p_window_seconds) THEN 1
			ELSE r.count + 1
		END,
		window_started_at = CASE
			WHEN r.window_started_at <= p_now - make_interval(secs => p_window_seconds) THEN p_now
			ELSE r.window_started_at
		END
	RETURNING r.count, r.window_started_at;
$$;

-- 関数は既定で PUBLIC に EXECUTE が付くため、anon / authenticated から呼べないように外す。
REVOKE ALL ON FUNCTION public.consume_admin_rate_limit(text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_admin_rate_limit(text, integer, timestamptz) TO service_role;
