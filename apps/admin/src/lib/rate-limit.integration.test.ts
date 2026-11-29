import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Why not server-only をそのまま読む: Next.js の外（vitest）では import しただけで例外になる。
vi.mock("server-only", () => ({}));

import {
	consumeRateLimit,
	peekRateLimit,
	resetRateLimit,
} from "@/lib/rate-limit";
import { supabaseAdmin } from "@/lib/supabase";

// Issue #608: consume_admin_rate_limit 関数の時間枠の切り替えと、同時に呼んだときの数え方を実DBで確かめる。
const PREFIX = `it-rate-limit-${randomUUID()}`;
const policy = { limit: 3, windowSeconds: 60 };
const start = new Date("2026-11-29T00:00:00Z");
const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);

afterAll(async () => {
	await supabaseAdmin
		.from("admin_auth_rate_limits")
		.delete()
		.like("key", `${PREFIX}%`);
});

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

	it("peek は数を足さずに判定し、reset で記録を消す", async () => {
		const key = `${PREFIX}:peek`;
		for (const seconds of [0, 1, 2]) {
			await consumeRateLimit(key, policy, at(seconds));
		}

		expect((await peekRateLimit(key, policy, at(5))).limited).toBe(true);
		expect((await peekRateLimit(key, policy, at(5))).limited).toBe(true);

		await resetRateLimit(key);
		expect((await peekRateLimit(key, policy, at(5))).limited).toBe(false);
	});
});
