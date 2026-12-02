import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetCurrentUser = vi.fn();
const mockGetCurrentJti = vi.fn();
const mockVerifyPassword = vi.fn();
vi.mock("@/lib/auth", () => ({
	canAccessBar: () => true,
	getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
	getCurrentJti: (...args: unknown[]) => mockGetCurrentJti(...args),
	verifyPassword: (...args: unknown[]) => mockVerifyPassword(...args),
	hashPassword: () => Promise.resolve("new-hash"),
}));

const mockRevokeUserSessions = vi.fn();
vi.mock("@/lib/session", () => ({
	revokeUserSessions: (...args: unknown[]) => mockRevokeUserSessions(...args),
}));

const ownerRow = {
	id: "owner-1",
	bar_manage_id: "fuji-beer-bar",
	password_hash: "old-hash",
	role: "bar_owner",
	bar_id: 5,
};
const mockUpdate = vi.fn();
vi.mock("@/lib/supabase", () => ({
	supabaseAdmin: {
		from: () => ({
			select: () => ({
				eq: () => ({
					eq: () => ({
						maybeSingle: () => Promise.resolve({ data: ownerRow, error: null }),
					}),
				}),
			}),
			update: (values: unknown) => {
				mockUpdate(values);
				return { eq: () => Promise.resolve({ error: null }) };
			},
		}),
	},
}));

import { PUT } from "./route";

const changePassword = (currentPassword = "old-password") =>
	PUT(
		{
			json: () =>
				Promise.resolve({
					current_password: currentPassword,
					new_password: "new-password-123",
				}),
		} as never,
		{ params: Promise.resolve({ barId: "5" }) },
	);

describe("PUT /api/bars/[barId]/admin-user のパスワード変更（Issue #609）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockVerifyPassword.mockResolvedValue(true);
		mockGetCurrentJti.mockResolvedValue("jti-this-device");
	});

	it("本人が変えたときは、今の端末だけ残してほかの端末のセッションを失効させる", async () => {
		mockGetCurrentUser.mockResolvedValue({ id: "owner-1", role: "bar_owner" });

		const response = await changePassword();

		expect(response.status).toBe(200);
		expect(mockRevokeUserSessions).toHaveBeenCalledWith("owner-1", {
			exceptJti: "jti-this-device",
		});
	});

	it("管理者が他人のパスワードを変えたときは、その人の全セッションを失効させる", async () => {
		mockGetCurrentUser.mockResolvedValue({ id: "admin-1", role: "admin" });

		const response = await changePassword();

		expect(response.status).toBe(200);
		expect(mockRevokeUserSessions).toHaveBeenCalledWith("owner-1", {
			exceptJti: undefined,
		});
	});

	it("現在のパスワードが違えば、パスワードもセッションも変えない", async () => {
		mockGetCurrentUser.mockResolvedValue({ id: "owner-1", role: "bar_owner" });
		mockVerifyPassword.mockResolvedValue(false);

		const response = await changePassword("wrong");

		expect(response.status).toBe(400);
		expect(mockUpdate).not.toHaveBeenCalled();
		expect(mockRevokeUserSessions).not.toHaveBeenCalled();
	});

	it("ほかの端末のセッションを失効できなかったら、成功扱いにせず 500 を返す", async () => {
		mockGetCurrentUser.mockResolvedValue({ id: "owner-1", role: "bar_owner" });
		mockRevokeUserSessions.mockRejectedValueOnce(new Error("db down"));

		const response = await changePassword();
		const body = await response.json();

		expect(response.status).toBe(500);
		expect(body.error).toBe(
			"パスワードは変更しましたが、ほかの端末のログインを取り消せませんでした。時間をおいて、新しいパスワードでもう一度変更してください",
		);
		expect(mockUpdate).toHaveBeenCalledTimes(1);
	});
});
