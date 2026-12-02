import { describe, expect, it, vi } from "vitest";

const mockCreateSession = vi.fn((..._args: unknown[]) =>
	Promise.resolve("jti-new"),
);
const mockRevokeSession = vi.fn((..._args: unknown[]) => Promise.resolve());
const mockRevokeUserSessions = vi.fn((..._args: unknown[]) =>
	Promise.resolve(),
);
const mockLoadSessionUser = vi.fn((..._args: unknown[]) =>
	Promise.resolve(null as unknown),
);
vi.mock("@/lib/session", () => ({
	SESSION_MAX_AGE_SECONDS: 60 * 60 * 24 * 7,
	createSession: (...args: unknown[]) => mockCreateSession(...args),
	revokeSession: (...args: unknown[]) => mockRevokeSession(...args),
	revokeUserSessions: (...args: unknown[]) => mockRevokeUserSessions(...args),
	loadSessionUser: (...args: unknown[]) => mockLoadSessionUser(...args),
	SessionStoreError: class SessionStoreError extends Error {},
}));

vi.mock("@beersalon/shared", () => ({
	logRequest: vi.fn(),
}));

const mockVerifyToken = vi.fn();
vi.mock("@/lib/auth", () => ({
	verifyToken: (...args: unknown[]) => mockVerifyToken(...args),
}));

import { SessionStoreError } from "@/lib/session";
import { middleware } from "@/middleware";

function createMockRequest(
	pathname: string,
	cookies: Record<string, string> = {},
	method = "GET",
) {
	const url = new URL(`http://localhost:3001${pathname}`);
	return {
		method,
		nextUrl: Object.assign(url, {
			clone: () => new URL(url.toString()),
		}),
		cookies: {
			get: (name: string) => {
				const value = cookies[name];
				return value ? { name, value } : undefined;
			},
			has: (name: string) => name in cookies,
		},
		url: url.toString(),
	} as unknown as Parameters<typeof middleware>[0];
}

describe("middleware: /login redirect for authenticated users", () => {
	it("未ログイン状態で /login にアクセスした場合、そのまま表示される", async () => {
		const request = createMockRequest("/login");
		const response = await middleware(request);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
	});

	it("admin ロールのユーザーがログイン済みで /login にアクセスした場合、/bars へリダイレクトされる", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockResolvedValue({
			id: "user-1",
			barManageId: "bar",
			name: "user",
			role: "admin",
			barId: null,
		});

		const request = createMockRequest("/login", {
			"admin-token": "valid-admin-token",
		});
		const response = await middleware(request);

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/bars");
		expect(response.headers.get("location")).not.toContain("/bars/");
	});

	it("bar_owner ロール（barId=5）のユーザーがログイン済みで /login にアクセスした場合、/bars/5 へリダイレクトされる", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockResolvedValue({
			id: "user-1",
			barManageId: "bar",
			name: "user",
			role: "bar_owner",
			barId: 5,
		});

		const request = createMockRequest("/login", {
			"admin-token": "valid-owner-token",
		});
		const response = await middleware(request);

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/bars/5");
	});

	it("無効なトークンの場合、/login がそのまま表示される", async () => {
		mockVerifyToken.mockResolvedValue(null);

		const request = createMockRequest("/login", {
			"admin-token": "invalid-token",
		});
		const response = await middleware(request);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
	});

	it("bar_owner ロールで barId が null の場合、/login がそのまま表示される", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockResolvedValue({
			id: "user-1",
			barManageId: "bar",
			name: "user",
			role: "bar_owner",
			barId: null,
		});

		const request = createMockRequest("/login", {
			"admin-token": "valid-owner-no-bar-token",
		});
		const response = await middleware(request);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
	});
});

describe("middleware: セルフサーブ登録の公開パス", () => {
	it("未ログインで /bars/register にアクセスした場合、そのまま表示される（/login へ飛ばされない）", async () => {
		const request = createMockRequest("/bars/register");
		const response = await middleware(request);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
	});

	it("ログイン済み admin が /bars/register にアクセスした場合、/bars へリダイレクトされる", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockResolvedValue({
			id: "user-1",
			barManageId: "bar",
			name: "user",
			role: "admin",
			barId: null,
		});

		const request = createMockRequest("/bars/register", {
			"admin-token": "valid-admin-token",
		});
		const response = await middleware(request);

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/bars");
	});

	it("未ログインで /api/bars/register にアクセスした場合、/login へリダイレクトされない（公開API）", async () => {
		const request = createMockRequest("/api/bars/register", {}, "POST");
		const response = await middleware(request);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
	});

	it("未ログインで /api/bars（一般API）にアクセスした場合、リダイレクトではなく 401 を返す（Issue #609）", async () => {
		const request = createMockRequest("/api/bars");
		const response = await middleware(request);

		expect(response.status).toBe(401);
		expect(response.headers.get("location")).toBeNull();
	});
});

describe("middleware: セッションの失効（Issue #609）", () => {
	it("署名は正しくても、セッションが失効していればページは /login へ移し、Cookie を消す", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-revoked" });
		mockLoadSessionUser.mockResolvedValue(null);

		const response = await middleware(
			createMockRequest("/bars/5", { "admin-token": "valid-but-revoked" }),
		);

		expect(mockLoadSessionUser).toHaveBeenCalledWith("jti-revoked");
		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/login");
		expect(response.headers.get("set-cookie")).toContain("admin-token=;");
	});

	it("セッションが失効していれば、保護された API は 401 を返す", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-revoked" });
		mockLoadSessionUser.mockResolvedValue(null);

		const response = await middleware(
			createMockRequest("/api/bars/5/admin-user", {
				"admin-token": "valid-but-revoked",
			}),
		);

		expect(response.status).toBe(401);
		expect((await response.json()).error).toBe("認証されていません");
	});

	it("jti のない旧形式のトークンは、DB を見ずに未ログイン扱いにする", async () => {
		mockVerifyToken.mockResolvedValue({ id: "user-1", role: "admin" });
		mockLoadSessionUser.mockClear();

		const response = await middleware(
			createMockRequest("/bars", { "admin-token": "old-token" }),
		);

		expect(mockLoadSessionUser).not.toHaveBeenCalled();
		expect(response.headers.get("location")).toContain("/login");
	});

	it("権限と店舗は、トークンではなく DB のセッションの値で判定する", async () => {
		mockVerifyToken.mockResolvedValue({
			jti: "jti-1",
			role: "admin",
			barId: null,
		});
		mockLoadSessionUser.mockResolvedValue({
			id: "user-1",
			barManageId: "bar",
			name: "user",
			role: "bar_owner",
			barId: 7,
		});

		const response = await middleware(
			createMockRequest("/bars/5", { "admin-token": "token" }),
		);

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/bars/7");
	});
});

describe("middleware: DB に問い合わせられないとき（PR #625 レビュー指摘）", () => {
	const dbDown = () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockRejectedValue(
			new SessionStoreError("セッションを読めませんでした"),
		);
	};

	it("保護されたページは /login へ移さず、Cookie を残したまま 503 を返す", async () => {
		dbDown();

		const response = await middleware(
			createMockRequest("/bars/5", { "admin-token": "token" }),
		);

		expect(response.status).toBe(503);
		expect(response.headers.get("location")).toBeNull();
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(await response.text()).toContain(
			"ログイン状態を確認できませんでした",
		);
	});

	it("保護された API は 401 ではなく 503 を返し、Cookie を消さない", async () => {
		dbDown();

		const response = await middleware(
			createMockRequest("/api/bars", { "admin-token": "token" }),
		);

		expect(response.status).toBe(503);
		expect(response.headers.get("set-cookie")).toBeNull();
		expect((await response.json()).error).toBe(
			"ログイン状態を確認できませんでした。時間をおいて、もう一度お試しください",
		);
	});

	it("/login は確かめられなくてもそのまま表示し、Cookie を消さない", async () => {
		dbDown();

		const response = await middleware(
			createMockRequest("/login", { "admin-token": "token" }),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("location")).toBeNull();
		expect(response.headers.get("set-cookie")).toBeNull();
	});

	it("DB エラー以外の例外は握りつぶさずに投げる", async () => {
		mockVerifyToken.mockResolvedValue({ jti: "jti-1" });
		mockLoadSessionUser.mockRejectedValue(new Error("unexpected"));

		await expect(
			middleware(createMockRequest("/bars/5", { "admin-token": "token" })),
		).rejects.toThrow("unexpected");
	});
});
