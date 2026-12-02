import { beforeAll, describe, expect, it, vi } from "vitest";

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
}));

// Why not: auth.ts は import 時に JWT_SECRET の存在チェックを行うため、
//          import より前に環境変数を仕込む必要がある。
process.env.JWT_SECRET = "test-jwt-secret-for-unit-testing-purpose-only";

let authModule: typeof import("@/lib/auth");

beforeAll(async () => {
	authModule = await import("@/lib/auth");
});

describe("hashPassword / verifyPassword", () => {
	it("正しいパスワードを与えると verify が true を返す", async () => {
		const password = "Test1234!@#";
		const hash = await authModule.hashPassword(password);

		const result = await authModule.verifyPassword(password, hash);
		expect(result).toBe(true);
	});

	it("間違ったパスワードを与えると verify が false を返す", async () => {
		const password = "Test1234!@#";
		const hash = await authModule.hashPassword(password);

		const result = await authModule.verifyPassword("WrongPassword!", hash);
		expect(result).toBe(false);
	});

	it("空文字パスワードと正規のハッシュは false を返す", async () => {
		const hash = await authModule.hashPassword("Test1234!@#");
		const result = await authModule.verifyPassword("", hash);
		expect(result).toBe(false);
	});
});

describe("createToken / verifyToken", () => {
	const userId = "11111111-1111-1111-1111-111111111111";
	const jti = "22222222-2222-2222-2222-222222222222";

	it("createToken で生成したトークンが verifyToken で検証でき、本人とセッション（jti）だけを持つ", async () => {
		const token = await authModule.createToken(userId, jti);
		const payload = await authModule.verifyToken(token);

		expect(payload).not.toBeNull();
		expect(payload?.id).toBe(userId);
		expect(payload?.jti).toBe(jti);
		// Issue #609: 権限や店舗は DB の最新値を見るため、トークンには入れない
		expect(payload).not.toHaveProperty("role");
		expect(payload).not.toHaveProperty("barId");
	});

	it("不正なトークン文字列を verifyToken に渡すと null が返る", async () => {
		const payload = await authModule.verifyToken("invalid.token.value");
		expect(payload).toBeNull();
	});

	it("空文字を verifyToken に渡すと null が返る", async () => {
		const payload = await authModule.verifyToken("");
		expect(payload).toBeNull();
	});
});

describe("canAccessBar", () => {
	const adminUser = {
		id: "admin-id",
		barManageId: "admin",
		name: "管理者",
		role: "admin" as const,
		barId: null,
	};

	const barOwnerUser = {
		id: "owner-id",
		barManageId: "bar-owner",
		name: "店舗オーナー",
		role: "bar_owner" as const,
		barId: 5,
	};

	it("admin はどの店舗にもアクセス可能", () => {
		expect(authModule.canAccessBar(adminUser, 1)).toBe(true);
		expect(authModule.canAccessBar(adminUser, 999)).toBe(true);
		expect(authModule.canAccessBar(adminUser, "10")).toBe(true);
	});

	it("bar_owner は自店舗（barId 一致）のみアクセス可能", () => {
		expect(authModule.canAccessBar(barOwnerUser, 5)).toBe(true);
		expect(authModule.canAccessBar(barOwnerUser, "5")).toBe(true);
	});

	it("bar_owner は他店舗（barId 不一致）にはアクセスできない", () => {
		expect(authModule.canAccessBar(barOwnerUser, 6)).toBe(false);
		expect(authModule.canAccessBar(barOwnerUser, "10")).toBe(false);
	});
});
