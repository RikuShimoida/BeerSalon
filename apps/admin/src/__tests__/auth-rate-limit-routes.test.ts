import { beforeEach, describe, expect, it, vi } from "vitest";

// Why not 素の代入: import は巻き上げられて auth.ts の JWT_SECRET チェックが先に走るため、vi.hoisted で先に設定する。
vi.hoisted(() => {
	process.env.JWT_SECRET = "test-jwt-secret-for-unit-testing-purpose-only";
});

const LIMITED = { limited: true, retryAfterSeconds: 120 };
const NOT_LIMITED = { limited: false, retryAfterSeconds: 0 };
const mockConsumeRateLimit = vi.fn();
const mockPeekRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/rate-limit")>()),
	consumeRateLimit: (...args: unknown[]) => mockConsumeRateLimit(...args),
	peekRateLimit: (...args: unknown[]) => mockPeekRateLimit(...args),
	resetRateLimit: vi.fn(),
	getClientIp: () => "203.0.113.5",
}));

const mockSupabaseFrom = vi.fn();
vi.mock("@/lib/supabase", () => ({
	supabaseAdmin: {
		from: (...args: unknown[]) => mockSupabaseFrom(...args),
	},
}));

vi.mock("@/lib/email", () => ({
	sendAdminPasswordResetEmail: vi.fn(),
}));

import { POST as login } from "@/app/api/auth/login/route";
import { POST as forgot } from "@/app/api/auth/password/forgot/route";
import { POST as reset } from "@/app/api/auth/password/reset/route";
import { POST as register } from "@/app/api/bars/register/route";
import { RATE_LIMIT_MESSAGE, RATE_LIMIT_POLICIES } from "@/lib/rate-limit";

type Handler = (req: never) => Promise<Response>;

const call = (handler: Handler, body: unknown) =>
	handler({
		json: () => Promise.resolve(body),
		headers: new Headers(),
	} as never);

async function expect429(response: Response) {
	expect(response.status).toBe(429);
	expect(response.headers.get("Retry-After")).toBe("120");
	expect((await response.json()).error).toBe(RATE_LIMIT_MESSAGE);
}

describe("上限に達したら 429 を返し、処理を進めない（Issue #608）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockConsumeRateLimit.mockResolvedValue(NOT_LIMITED);
		mockPeekRateLimit.mockResolvedValue(NOT_LIMITED);
	});

	it("login: 店舗IDの失敗回数が上限なら、照合せずに 429", async () => {
		mockPeekRateLimit.mockImplementation(async (key: string) =>
			key.startsWith("login:id:") ? LIMITED : NOT_LIMITED,
		);

		await expect429(
			await call(login, { barManageId: "fuji-beer-bar", password: "x" }),
		);
		expect(mockSupabaseFrom).not.toHaveBeenCalled();
		expect(mockPeekRateLimit).toHaveBeenCalledWith(
			"login:id:fuji-beer-bar",
			RATE_LIMIT_POLICIES.loginById,
		);
	});

	it("login: IP の失敗回数が上限でも 429", async () => {
		mockPeekRateLimit.mockImplementation(async (key: string) =>
			key.startsWith("login:ip:") ? LIMITED : NOT_LIMITED,
		);

		await expect429(
			await call(login, { barManageId: "fuji-beer-bar", password: "x" }),
		);
	});

	it("register: IP の申し込み回数が上限なら 429 で、店舗を作らない", async () => {
		mockConsumeRateLimit.mockResolvedValue(LIMITED);

		await expect429(
			await call(register, {
				bar_manage_id: "new-bar",
				password: "Password123",
				contact_email: "owner@example.com",
				contact_phone: "09012345678",
			}),
		);
		expect(mockSupabaseFrom).not.toHaveBeenCalled();
		expect(mockConsumeRateLimit).toHaveBeenCalledWith(
			expect.stringMatching(/^register:ip:[0-9a-f]{64}$/),
			RATE_LIMIT_POLICIES.registerByIp,
		);
	});

	it("register: 入力が足りない申し込みは数えない", async () => {
		const response = await call(register, { bar_manage_id: "new-bar" });

		expect(response.status).toBe(400);
		expect(mockConsumeRateLimit).not.toHaveBeenCalled();
	});

	it("forgot: 上限なら、登録の有無を見る前に 429", async () => {
		mockConsumeRateLimit.mockImplementation(async (key: string) =>
			key.startsWith("forgot:id:") ? LIMITED : NOT_LIMITED,
		);

		await expect429(await call(forgot, { barManageId: "anything" }));
		expect(mockSupabaseFrom).not.toHaveBeenCalled();
	});

	it("forgot: 存在する ID と存在しない ID で、上限時の応答が同じ", async () => {
		mockConsumeRateLimit.mockResolvedValue(LIMITED);

		const a = await call(forgot, { barManageId: "fuji-beer-bar" });
		const b = await call(forgot, { barManageId: "no-such-bar" });

		expect(a.status).toBe(b.status);
		expect(await a.json()).toEqual(await b.json());
	});

	it("reset: IP の試行回数が上限なら、トークンを照合せずに 429", async () => {
		mockConsumeRateLimit.mockResolvedValue(LIMITED);

		await expect429(
			await call(reset, { token: "t", password: "NewPassword123" }),
		);
		expect(mockSupabaseFrom).not.toHaveBeenCalled();
		expect(mockConsumeRateLimit).toHaveBeenCalledWith(
			expect.stringMatching(/^reset:ip:/),
			RATE_LIMIT_POLICIES.resetByIp,
		);
	});
});
