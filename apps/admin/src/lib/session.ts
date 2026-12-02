import { supabaseAdmin } from "@/lib/supabase";
import type { AdminUser } from "@/types/database";

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export type SessionUser = {
	id: string;
	barManageId: string;
	name: string;
	role: "bar_owner" | "admin";
	barId: number | null;
};

// Why not DB エラーを null（未ログイン）で返す: 一時的な障害のたびに全員の Cookie が消え、
// パスワード変更時は他の端末が締め出されないまま成功扱いになる。「取り消し済み」と区別して呼び出し元に知らせる。
export class SessionStoreError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "SessionStoreError";
	}
}

export type SessionRow = {
	id: string;
	expires_at: string;
	revoked_at: string | null;
	admin_users: Pick<
		AdminUser,
		| "id"
		| "bar_manage_id"
		| "name"
		| "role"
		| "bar_id"
		| "is_active"
		| "approval_status"
	> | null;
};

export function resolveSessionUser(
	session: SessionRow | null,
	now: Date,
): SessionUser | null {
	if (!session || session.revoked_at) return null;
	if (new Date(session.expires_at).getTime() <= now.getTime()) return null;

	const user = session.admin_users;
	if (!user || !user.is_active || user.approval_status !== "approved") {
		return null;
	}

	return {
		id: user.id,
		barManageId: user.bar_manage_id,
		name: user.name,
		role: user.role,
		barId: user.bar_id,
	};
}

export async function loadSessionUser(
	jti: string,
	now: Date = new Date(),
): Promise<SessionUser | null> {
	const { data, error } = await supabaseAdmin
		.from("admin_sessions")
		.select(
			"id, expires_at, revoked_at, admin_users(id, bar_manage_id, name, role, bar_id, is_active, approval_status)",
		)
		.eq("id", jti)
		.maybeSingle<SessionRow>();
	if (error) {
		throw new SessionStoreError("セッションを読めませんでした", {
			cause: error,
		});
	}
	return resolveSessionUser(data, now);
}

export async function createSession(
	adminUserId: string,
	now: Date = new Date(),
): Promise<string> {
	// Why not 期限切れの行を残す: ログインのたびに1行増えるので、そのユーザーの使えない行はここで掃除する。
	await supabaseAdmin
		.from("admin_sessions")
		.delete()
		.eq("admin_user_id", adminUserId)
		.lt("expires_at", now.toISOString());

	const { data, error } = await supabaseAdmin
		.from("admin_sessions")
		.insert({
			admin_user_id: adminUserId,
			expires_at: new Date(
				now.getTime() + SESSION_MAX_AGE_SECONDS * 1000,
			).toISOString(),
		})
		.select("id")
		.single<{ id: string }>();
	if (error || !data) {
		throw new Error(`セッションを作れませんでした: ${error?.message}`);
	}
	return data.id;
}

export async function revokeSession(jti: string): Promise<void> {
	const { error } = await supabaseAdmin
		.from("admin_sessions")
		.update({ revoked_at: new Date().toISOString() })
		.eq("id", jti)
		.is("revoked_at", null);
	if (error) {
		console.error("[session] セッションを失効できませんでした", error);
	}
}

export async function revokeUserSessions(
	adminUserId: string,
	options: { exceptJti?: string } = {},
): Promise<void> {
	let query = supabaseAdmin
		.from("admin_sessions")
		.update({ revoked_at: new Date().toISOString() })
		.eq("admin_user_id", adminUserId)
		.is("revoked_at", null);
	if (options.exceptJti) {
		query = query.neq("id", options.exceptJti);
	}
	const { error } = await query;
	if (error) {
		throw new SessionStoreError("セッションを失効できませんでした", {
			cause: error,
		});
	}
}
