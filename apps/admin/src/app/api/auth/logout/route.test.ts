import { beforeEach, describe, expect, it, vi } from "vitest";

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
//          logout route から逆参照される時点で環境変数が必要。
process.env.JWT_SECRET = "test-jwt-secret-for-unit-testing-purpose-only";

const mockRemoveAuthCookie = vi.fn();
const mockGetCurrentJti = vi.fn();
vi.mock("@/lib/auth", () => ({
	removeAuthCookie: (...args: unknown[]) => mockRemoveAuthCookie(...args),
	getCurrentJti: (...args: unknown[]) => mockGetCurrentJti(...args),
}));

import { POST } from "@/app/api/auth/logout/route";

describe("POST /api/auth/logout", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("removeAuthCookie が呼び出され 200 と success を返す", async () => {
		mockRemoveAuthCookie.mockResolvedValue(undefined);

		const response = await POST();
		const body = await response.json();

		expect(mockRemoveAuthCookie).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(200);
		expect(body.success).toBe(true);
	});

	it("removeAuthCookie が例外を投げた場合 500 を返す", async () => {
		mockRemoveAuthCookie.mockRejectedValue(new Error("cookie error"));

		const response = await POST();
		const body = await response.json();

		expect(response.status).toBe(500);
		expect(body.error).toBe("ログアウトに失敗しました");
	});

	it("この端末のセッション（jti）だけを失効させてから Cookie を消す（Issue #609）", async () => {
		mockGetCurrentJti.mockResolvedValue("jti-this-device");
		mockRemoveAuthCookie.mockResolvedValue(undefined);

		const response = await POST();

		expect(response.status).toBe(200);
		expect(mockRevokeSession).toHaveBeenCalledWith("jti-this-device");
		expect(mockRevokeUserSessions).not.toHaveBeenCalled();
	});

	it("Cookie がなくても 200 を返し、何も失効させない", async () => {
		mockGetCurrentJti.mockResolvedValue(null);
		mockRemoveAuthCookie.mockResolvedValue(undefined);

		const response = await POST();

		expect(response.status).toBe(200);
		expect(mockRevokeSession).not.toHaveBeenCalled();
	});
});
