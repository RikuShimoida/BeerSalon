import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabaseAdmin: {} }));

import {
	evaluateConsumed,
	evaluatePeeked,
	getClientIp,
	RATE_LIMIT_POLICIES,
	rateLimitKey,
} from "./rate-limit";

const policy = { limit: 5, windowSeconds: 900 };
const start = new Date("2026-11-29T00:00:00Z");
const secondsLater = (seconds: number) =>
	new Date(start.getTime() + seconds * 1000);

describe("evaluateConsumed（試行のたびに数える: register / forgot / reset）", () => {
	it("上限ちょうど（N 回目）は通す", () => {
		expect(evaluateConsumed(5, start, policy, secondsLater(10)).limited).toBe(
			false,
		);
	});

	it("N+1 回目は止め、時間枠が終わるまでの秒数を返す", () => {
		const result = evaluateConsumed(6, start, policy, secondsLater(100));
		expect(result.limited).toBe(true);
		expect(result.retryAfterSeconds).toBe(800);
	});

	it("時間枠の終わりぎりぎりでも、Retry-After は1秒以上にする", () => {
		const result = evaluateConsumed(6, start, policy, secondsLater(899.5));
		expect(result.retryAfterSeconds).toBe(1);
	});
});

describe("evaluatePeeked（失敗だけを数える login の事前判定）", () => {
	it("記録がなければ通す", () => {
		expect(evaluatePeeked(null, policy, secondsLater(0)).limited).toBe(false);
	});

	it("失敗が N-1 回なら通す", () => {
		expect(
			evaluatePeeked(
				{ count: 4, windowStartedAt: start },
				policy,
				secondsLater(10),
			).limited,
		).toBe(false);
	});

	it("失敗が N 回に達していれば、次（N+1 回目）は止める", () => {
		const result = evaluatePeeked(
			{ count: 5, windowStartedAt: start },
			policy,
			secondsLater(60),
		);
		expect(result.limited).toBe(true);
		expect(result.retryAfterSeconds).toBe(840);
	});

	it("時間枠を過ぎた記録は数えず、通す", () => {
		expect(
			evaluatePeeked(
				{ count: 99, windowStartedAt: start },
				policy,
				secondsLater(900),
			).limited,
		).toBe(false);
	});
});

describe("rateLimitKey", () => {
	it("店舗IDはそのまま使う", () => {
		expect(rateLimitKey("login", "id", "fuji-beer-bar")).toBe(
			"login:id:fuji-beer-bar",
		);
	});

	it("IP は保存しないよう SHA-256 にする", () => {
		const hashed = createHash("sha256").update("203.0.113.5").digest("hex");
		expect(rateLimitKey("login", "ip", "203.0.113.5")).toBe(
			`login:ip:${hashed}`,
		);
	});
});

describe("getClientIp", () => {
	it("x-real-ip を最優先にする", () => {
		const headers = new Headers({
			"x-real-ip": "203.0.113.5",
			"x-forwarded-for": "198.51.100.1, 10.0.0.1",
		});
		expect(getClientIp(headers)).toBe("203.0.113.5");
	});

	it("x-real-ip がなければ x-forwarded-for の先頭を使う", () => {
		const headers = new Headers({
			"x-forwarded-for": " 198.51.100.1 , 10.0.0.1",
		});
		expect(getClientIp(headers)).toBe("198.51.100.1");
	});

	it("どちらもなければ unknown にする", () => {
		expect(getClientIp(new Headers())).toBe("unknown");
	});
});

describe("RATE_LIMIT_POLICIES", () => {
	it("#608 で決めた上限の値になっている", () => {
		expect(RATE_LIMIT_POLICIES).toEqual({
			loginById: { limit: 5, windowSeconds: 15 * 60 },
			loginByIp: { limit: 20, windowSeconds: 15 * 60 },
			registerByIp: { limit: 5, windowSeconds: 60 * 60 },
			forgotById: { limit: 3, windowSeconds: 60 * 60 },
			forgotByIp: { limit: 10, windowSeconds: 60 * 60 },
			resetByIp: { limit: 10, windowSeconds: 15 * 60 },
		});
	});
});
