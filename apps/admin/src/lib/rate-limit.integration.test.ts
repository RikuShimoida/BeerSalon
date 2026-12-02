import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Why not server-only をそのまま読む: Next.js の外（vitest）では import しただけで例外になる。
vi.mock("server-only", () => ({}));
// Why not auth.ts をそのまま読む: import 時に JWT_SECRET を要求する。照合は失敗させるだけなので値は使わない。
vi.hoisted(() => {
	process.env.JWT_SECRET ??= "test-jwt-secret-for-integration-testing-only";
});

import { POST as login } from "@/app/api/auth/login/route";
import {
	consumeRateLimit,
	RATE_LIMIT_POLICIES,
	rateLimitKey,
	releaseRateLimit,
	resetRateLimit,
} from "@/lib/rate-limit";
import { supabaseAdmin } from "@/lib/supabase";

// Issue #608: consume_admin_rate_limit 関数の時間枠の切り替えと、同時に呼んだときの数え方を実DBで確かめる。
const PREFIX = `it-rate-limit-${randomUUID()}`;
const policy = { limit: 3, windowSeconds: 60 };
const start = new Date("2026-11-29T00:00:00Z");
const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);

const LOGIN_ID = `${PREFIX}-login`;
const LOGIN_IP = `198.51.100.${Math.floor(Math.random() * 250) + 1}-${PREFIX}`;

afterAll(async () => {
	await supabaseAdmin
		.from("admin_auth_rate_limits")
		.delete()
		.like("key", `${PREFIX}%`);
	await supabaseAdmin
		.from("admin_auth_rate_limits")
		.delete()
		.in("key", [
			rateLimitKey("login", "id", LOGIN_ID),
			rateLimitKey("login", "ip", LOGIN_IP),
		]);
});

async function countOf(key: string): Promise<number | undefined> {
	const { data } = await supabaseAdmin
		.from("admin_auth_rate_limits")
		.select("count")
		.eq("key", key)
		.maybeSingle();
	return data?.count;
}

describe("consume_admin_rate_limit (Integration)", () => {
	it("上限までは通し、上限を超えたら止め、時間枠が過ぎたら数え直す", async () => {
		const key = `${PREFIX}:window`;

		const results = [];
		for (const seconds of [0, 10, 20, 30]) {
			results.push(await consumeRateLimit(key, policy, at(seconds)));
		}
		expect(results.map((r) => r.limited)).toEqual([false, false, false, true]);
		expect(results[3].retryAfterSeconds).toBe(30);

		const afterWindow = await consumeRateLimit(key, policy, at(60));
		expect(afterWindow.limited).toBe(false);
		const { data } = await supabaseAdmin
			.from("admin_auth_rate_limits")
			.select("count, window_started_at")
			.eq("key", key)
			.single();
		expect(data?.count).toBe(1);
		expect(new Date(data?.window_started_at).toISOString()).toBe(
			at(60).toISOString(),
		);
	});

	it("同時に呼んでも、回数を取りこぼさない", async () => {
		const key = `${PREFIX}:concurrent`;

		await Promise.all(
			Array.from({ length: 10 }, () => consumeRateLimit(key, policy, at(0))),
		);

		const { data } = await supabaseAdmin
			.from("admin_auth_rate_limits")
			.select("count")
			.eq("key", key)
			.single();
		expect(data?.count).toBe(10);
	});

	it("release は1回だけ取り消し、0 より下げない。reset は記録を消す", async () => {
		const key = `${PREFIX}:release`;
		for (const seconds of [0, 1]) {
			await consumeRateLimit(key, policy, at(seconds));
		}

		await releaseRateLimit(key);
		expect(await countOf(key)).toBe(1);
		await releaseRateLimit(key);
		await releaseRateLimit(key);
		expect(await countOf(key)).toBe(0);

		await resetRateLimit(key);
		expect(await countOf(key)).toBeUndefined();
	});

	it("時間枠が過ぎた行は、別の key を数えたときに消える", async () => {
		const stale = `${PREFIX}:stale`;
		const other = `${PREFIX}:other`;
		await consumeRateLimit(stale, policy, at(0));

		await consumeRateLimit(other, policy, at(60));

		expect(await countOf(stale)).toBeUndefined();
		expect(await countOf(other)).toBe(1);
	});
});

describe("POST /api/auth/login (Integration)", () => {
	it("同じ店舗IDに同時に10本送っても、照合まで進むのは上限の5本だけ", async () => {
		const responses = await Promise.all(
			Array.from({ length: 10 }, () =>
				login({
					json: () =>
						Promise.resolve({ barManageId: LOGIN_ID, password: "wrong" }),
					headers: new Headers({ "x-real-ip": LOGIN_IP }),
				} as never),
			),
		);

		const statuses = responses.map((r) => r.status);
		expect(statuses.filter((s) => s === 401)).toHaveLength(
			RATE_LIMIT_POLICIES.loginById.limit,
		);
		expect(statuses.filter((s) => s === 429)).toHaveLength(
			10 - RATE_LIMIT_POLICIES.loginById.limit,
		);
	});
});
