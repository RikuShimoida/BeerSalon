import { beforeEach, describe, expect, it, vi } from "vitest";

const NOT_LIMITED = { limited: false, retryAfterSeconds: 0 };
const mockConsumeRateLimit = vi.fn((..._args: unknown[]) =>
	Promise.resolve(NOT_LIMITED),
);
const mockPeekRateLimit = vi.fn((..._args: unknown[]) =>
	Promise.resolve(NOT_LIMITED),
);
const mockResetRateLimit = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/rate-limit")>()),
	consumeRateLimit: (...args: unknown[]) => mockConsumeRateLimit(...args),
	peekRateLimit: (...args: unknown[]) => mockPeekRateLimit(...args),
	resetRateLimit: (...args: unknown[]) => mockResetRateLimit(...args),
	getClientIp: () => "203.0.113.5",
}));

// Why not: auth.ts は import 時に JWT_SECRET の存在チェックを行うため、
//          login route から逆参照される時点で環境変数が必要。
process.env.JWT_SECRET = "test-jwt-secret-for-unit-testing-purpose-only";

const mockVerifyPassword = vi.fn();
const mockCreateToken = vi.fn();
const mockSetAuthCookie = vi.fn();
vi.mock("@/lib/auth", () => ({
	verifyPassword: (...args: unknown[]) => mockVerifyPassword(...args),
	createToken: (...args: unknown[]) => mockCreateToken(...args),
	setAuthCookie: (...args: unknown[]) => mockSetAuthCookie(...args),
}));

const mockSupabaseFrom = vi.fn();
vi.mock("@/lib/supabase", () => ({
	supabaseAdmin: {
		from: (...args: unknown[]) => mockSupabaseFrom(...args),
	},
}));

import { POST } from "@/app/api/auth/login/route";

function createMockRequest(body: unknown): Parameters<typeof POST>[0] {
	return {
		json: () => Promise.resolve(body),
	} as Parameters<typeof POST>[0];
}

function mockSupabaseSingle(result: { data: unknown; error: unknown }) {
	const chain = {
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		single: vi.fn().mockResolvedValue(result),
	};
	mockSupabaseFrom.mockReturnValue(chain);
	return chain;
}

describe("POST /api/auth/login", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("barManageId が未指定の場合 400 を返す", async () => {
		const response = await POST(createMockRequest({ password: "Test1234!@#" }));
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body.error).toBe("入力してください");
	});

	it("password が未指定の場合 400 を返す", async () => {
		const response = await POST(createMockRequest({ barManageId: "test-bar" }));
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body.error).toBe("入力してください");
	});

	it("存在しない bar_manage_id（is_active=false 含む）の場合 401 を返す", async () => {
		// is_active=true の絞り込みに該当しない or 該当ユーザーなしのケース
		mockSupabaseSingle({ data: null, error: { message: "not found" } });

		const response = await POST(
			createMockRequest({
				barManageId: "non-existent",
				password: "Test1234!@#",
			}),
		);
		const body = await response.json();

		expect(response.status).toBe(401);
		expect(body.error).toBe("店舗IDまたはパスワードが正しくありません");
	});

	it("間違ったパスワードの場合 401 を返す", async () => {
		mockSupabaseSingle({
			data: {
				id: "user-1",
				bar_manage_id: "test-bar",
				password_hash: "hashed-password",
				name: "テストオーナー",
				role: "bar_owner",
				bar_id: 1,
			},
			error: null,
		});
		mockVerifyPassword.mockResolvedValue(false);

		const response = await POST(
			createMockRequest({
				barManageId: "test-bar",
				password: "WrongPassword!",
			}),
		);
		const body = await response.json();

		expect(response.status).toBe(401);
		expect(body.error).toBe("店舗IDまたはパスワードが正しくありません");
		// Issue #608: 失敗は店舗IDと IP の両方で数える
		expect(mockConsumeRateLimit).toHaveBeenCalledWith(
			"login:id:test-bar",
			expect.objectContaining({ limit: 5 }),
		);
		expect(mockConsumeRateLimit).toHaveBeenCalledWith(
			expect.stringMatching(/^login:ip:/),
			expect.objectContaining({ limit: 20 }),
		);
		expect(mockResetRateLimit).not.toHaveBeenCalled();
	});

	it("承認待ち（approval_status=pending）の場合 403 を返し、setAuthCookie は呼ばれない", async () => {
		mockSupabaseSingle({
			data: {
				id: "user-1",
				bar_manage_id: "pending-bar",
				password_hash: "hashed-password",
				name: "審査中オーナー",
				role: "bar_owner",
				bar_id: 1,
				approval_status: "pending",
			},
			error: null,
		});
		mockVerifyPassword.mockResolvedValue(true);

		const response = await POST(
			createMockRequest({
				barManageId: "pending-bar",
				password: "Test1234!@#",
			}),
		);
		const body = await response.json();

		expect(response.status).toBe(403);
		expect(body.error).toContain("審査中");
		expect(mockSetAuthCookie).not.toHaveBeenCalled();
	});

	it("却下済み（approval_status=rejected）の場合 403 を返す", async () => {
		mockSupabaseSingle({
			data: {
				id: "user-1",
				bar_manage_id: "rejected-bar",
				password_hash: "hashed-password",
				name: "却下オーナー",
				role: "bar_owner",
				bar_id: 1,
				approval_status: "rejected",
			},
			error: null,
		});
		mockVerifyPassword.mockResolvedValue(true);

		const response = await POST(
			createMockRequest({
				barManageId: "rejected-bar",
				password: "Test1234!@#",
			}),
		);

		expect(response.status).toBe(403);
		expect(mockSetAuthCookie).not.toHaveBeenCalled();
	});

	it("正しい認証情報の場合 200 と user 情報を返し、setAuthCookie が呼ばれる", async () => {
		mockSupabaseSingle({
			data: {
				id: "user-1",
				bar_manage_id: "test-bar",
				password_hash: "hashed-password",
				name: "テストオーナー",
				role: "bar_owner",
				bar_id: 1,
				approval_status: "approved",
			},
			error: null,
		});
		mockVerifyPassword.mockResolvedValue(true);
		mockCreateToken.mockResolvedValue("dummy-jwt-token");

		const response = await POST(
			createMockRequest({ barManageId: "test-bar", password: "Test1234!@#" }),
		);
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(body.user).toEqual({
			id: "user-1",
			barManageId: "test-bar",
			name: "テストオーナー",
			role: "bar_owner",
			barId: 1,
		});
		expect(mockSetAuthCookie).toHaveBeenCalledWith("dummy-jwt-token");
		// Issue #608: 成功は数えず、その店舗IDの失敗回数を消す
		expect(mockConsumeRateLimit).not.toHaveBeenCalled();
		expect(mockResetRateLimit).toHaveBeenCalledWith("login:id:test-bar");
	});

	it("JSON パース失敗など想定外エラー時は 500 を返す", async () => {
		const request = {
			json: () => Promise.reject(new Error("invalid json")),
		} as Parameters<typeof POST>[0];

		const response = await POST(request);
		const body = await response.json();

		expect(response.status).toBe(500);
		expect(body.error).toBe("ログインに失敗しました");
	});
});
