import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabaseAdmin: {} }));

import { resolveSessionUser, type SessionRow } from "./session";

const now = new Date("2026-11-29T00:00:00Z");

const session = (overrides: Partial<SessionRow> = {}): SessionRow => ({
	id: "jti-1",
	expires_at: "2026-12-06T00:00:00Z",
	revoked_at: null,
	admin_users: {
		id: "user-1",
		bar_manage_id: "fuji-beer-bar",
		name: "オーナー",
		role: "bar_owner",
		bar_id: 100001,
		is_active: true,
		approval_status: "approved",
	},
	...overrides,
});

const withUser = (
	overrides: Partial<SessionRow["admin_users"] & object>,
): SessionRow => {
	const base = session();
	return {
		...base,
		admin_users: { ...(base.admin_users as object), ...overrides },
	} as SessionRow;
};

describe("resolveSessionUser（Issue #609）", () => {
	it("有効なセッションなら、DB のユーザー情報を返す", () => {
		expect(resolveSessionUser(session(), now)).toEqual({
			id: "user-1",
			barManageId: "fuji-beer-bar",
			name: "オーナー",
			role: "bar_owner",
			barId: 100001,
		});
	});

	it("セッション行がなければ null", () => {
		expect(resolveSessionUser(null, now)).toBeNull();
	});

	it("失効済み（revoked_at あり）なら null", () => {
		expect(
			resolveSessionUser(session({ revoked_at: "2026-11-28T00:00:00Z" }), now),
		).toBeNull();
	});

	it("有効期限ちょうどの時刻は期限切れとして null", () => {
		expect(
			resolveSessionUser(session({ expires_at: now.toISOString() }), now),
		).toBeNull();
	});

	it("有効期限の1ミリ秒前なら有効", () => {
		expect(
			resolveSessionUser(
				session({ expires_at: new Date(now.getTime() + 1).toISOString() }),
				now,
			),
		).not.toBeNull();
	});

	it("ユーザーが無効化されていれば null", () => {
		expect(resolveSessionUser(withUser({ is_active: false }), now)).toBeNull();
	});

	it.each([
		"pending",
		"rejected",
	] as const)("承認状態が %s なら null", (approval_status) => {
		expect(resolveSessionUser(withUser({ approval_status }), now)).toBeNull();
	});

	it("ユーザー行が取れなければ null", () => {
		expect(resolveSessionUser(session({ admin_users: null }), now)).toBeNull();
	});

	it("権限と店舗は、トークンではなく DB の最新の値を返す", () => {
		const user = resolveSessionUser(
			withUser({ role: "admin", bar_id: null, name: "改名後" }),
			now,
		);
		expect(user).toMatchObject({ role: "admin", barId: null, name: "改名後" });
	});
});
