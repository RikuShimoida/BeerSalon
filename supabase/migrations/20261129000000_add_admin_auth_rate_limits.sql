-- Issue #608: 管理画面の認証まわり（login / bars/register / password/forgot / password/reset）に
-- 試行回数の制限を入れる。
--
-- 背景: Vercel のサーバーレスでは関数のインスタンスが使い回されないため、メモリ上で数えても効かない。
-- 全インスタンスで共有できる保存先として DB にカウンタを置く。
--
-- 方針: key（例: "login:id:<店舗IDの SHA-256>" / "login:ip:<IP の SHA-256>"）ごとに、時間枠の開始・終了時刻と回数を持つ。
-- 他テーブルと同様に RLS を有効化して deny-by-default とし、管理画面は service_role 経由で使う。

CREATE TABLE public.admin_auth_rate_limits (
	key               text PRIMARY KEY,
	count             integer NOT NULL,
	window_started_at timestamptz NOT NULL,
	expires_at        timestamptz NOT NULL
);

-- Why not 開始時刻＋時間枠の秒数から都度計算: timestamptz + interval は IMMUTABLE でないため式インデックスを張れず、
-- 期限切れの行を消すたびに全件を読むことになる。終了時刻を列に持ってインデックスで引く。
CREATE INDEX idx_admin_auth_rate_limits_expires_at ON public.admin_auth_rate_limits (expires_at);

ALTER TABLE public.admin_auth_rate_limits ENABLE ROW LEVEL SECURITY;

-- 時間枠が過ぎた行を消してから、回数を1つ足し、足した後の回数と時間枠の開始時刻を返す。
-- Why not アプリ側で読んでから書く: 同時に来たリクエストが同じ回数を読み、上限をすり抜ける。
-- 足し算は INSERT ... ON CONFLICT DO UPDATE の1文にして不可分にする。
-- Why not 古い行を残して次の試行で上書きする: key には利用者が入力した任意の店舗IDも入るため、
-- 存在しない ID を送り続けるだけで行がどこまでも増える。呼ばれるたびに期限切れの行を消す。
-- Why not now() を関数内で使う: 時間枠の切り替わりを IT で確かめられるよう、時刻を引数で受け取る。
CREATE FUNCTION public.consume_admin_rate_limit(
	p_key text,
	p_window_seconds integer,
	p_now timestamptz
)
RETURNS TABLE (count integer, window_started_at timestamptz)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
	DELETE FROM public.admin_auth_rate_limits AS d WHERE d.expires_at <= p_now;

	RETURN QUERY
	INSERT INTO public.admin_auth_rate_limits AS r (key, count, window_started_at, expires_at)
	VALUES (p_key, 1, p_now, p_now + make_interval(secs => p_window_seconds))
	ON CONFLICT (key) DO UPDATE SET
		count = CASE WHEN r.expires_at <= p_now THEN 1 ELSE r.count + 1 END,
		window_started_at = CASE WHEN r.expires_at <= p_now THEN p_now ELSE r.window_started_at END,
		expires_at = CASE
			WHEN r.expires_at <= p_now THEN p_now + make_interval(secs => p_window_seconds)
			ELSE r.expires_at
		END
	RETURNING r.count, r.window_started_at;
END;
$$;

-- 数えた1回を取り消す（ログインに成功したとき、IP ごとの回数から外すため）。
-- Why not 成功したら IP の行ごと消す: 自分の正しいアカウントで1回ログインするたびに、
-- 同じ IP から他人の店舗IDを試した回数まで消せてしまう。
CREATE FUNCTION public.release_admin_rate_limit(p_key text)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
	UPDATE public.admin_auth_rate_limits
	SET count = count - 1
	WHERE key = p_key AND count > 0;
$$;

-- 関数は既定で PUBLIC に EXECUTE が付くため、anon / authenticated から呼べないように外す。
REVOKE ALL ON FUNCTION public.consume_admin_rate_limit(text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_admin_rate_limit(text, integer, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.release_admin_rate_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_admin_rate_limit(text) TO service_role;
