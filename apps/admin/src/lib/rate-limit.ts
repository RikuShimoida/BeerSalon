import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export type RateLimitPolicy = { limit: number; windowSeconds: number };

export type RateLimitResult = { limited: boolean; retryAfterSeconds: number };

type RateLimitRecord = { count: number; windowStartedAt: Date };

export const RATE_LIMIT_POLICIES = {
	loginById: { limit: 5, windowSeconds: 15 * 60 },
	loginByIp: { limit: 20, windowSeconds: 15 * 60 },
	registerByIp: { limit: 5, windowSeconds: 60 * 60 },
	forgotById: { limit: 3, windowSeconds: 60 * 60 },
	forgotByIp: { limit: 10, windowSeconds: 60 * 60 },
	resetByIp: { limit: 10, windowSeconds: 15 * 60 },
} satisfies Record<string, RateLimitPolicy>;

export const RATE_LIMIT_MESSAGE =
	"試行回数が上限に達しました。しばらく時間をおいてから、もう一度お試しください。";

const NOT_LIMITED: RateLimitResult = { limited: false, retryAfterSeconds: 0 };

function secondsUntilWindowEnds(
	windowStartedAt: Date,
	policy: RateLimitPolicy,
	now: Date,
): number {
	const endsAt = windowStartedAt.getTime() + policy.windowSeconds * 1000;
	return Math.max(1, Math.ceil((endsAt - now.getTime()) / 1000));
}

export function evaluateConsumed(
	count: number,
	windowStartedAt: Date,
	policy: RateLimitPolicy,
	now: Date,
): RateLimitResult {
	if (count <= policy.limit) return NOT_LIMITED;
	return {
		limited: true,
		retryAfterSeconds: secondsUntilWindowEnds(windowStartedAt, policy, now),
	};
}

export function evaluatePeeked(
	record: RateLimitRecord | null,
	policy: RateLimitPolicy,
	now: Date,
): RateLimitResult {
	if (!record) return NOT_LIMITED;
	const windowEndsAt =
		record.windowStartedAt.getTime() + policy.windowSeconds * 1000;
	if (now.getTime() >= windowEndsAt || record.count < policy.limit) {
		return NOT_LIMITED;
	}
	return {
		limited: true,
		retryAfterSeconds: secondsUntilWindowEnds(
			record.windowStartedAt,
			policy,
			now,
		),
	};
}

export function rateLimitKey(
	scope: string,
	kind: "id" | "ip",
	value: string,
): string {
	// Why not IP をそのまま保存: 個人に結びつく情報を DB に残さないため、照合に足りるハッシュだけを持つ。
	const subject =
		kind === "ip" ? createHash("sha256").update(value).digest("hex") : value;
	return `${scope}:${kind}:${subject}`;
}

export function getClientIp(headers: Headers): string {
	// Why not x-forwarded-for を最優先: 利用者が先頭に任意の値を書き足せる。Vercel が上書きする x-real-ip を先に使う。
	const realIp = headers.get("x-real-ip")?.trim();
	if (realIp) return realIp;
	const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
	return forwarded || "unknown";
}

// Why not DB エラーで止める（fail-closed）: マイグレーション未適用の環境に出したとき、
// 全員がログインできなくなる。制限が一時的に効かないほうを選び、ログには残す。
export async function consumeRateLimit(
	key: string,
	policy: RateLimitPolicy,
	now: Date = new Date(),
): Promise<RateLimitResult> {
	const { data, error } = await supabaseAdmin.rpc("consume_admin_rate_limit", {
		p_key: key,
		p_window_seconds: policy.windowSeconds,
		p_now: now.toISOString(),
	});
	const row = Array.isArray(data) ? data[0] : data;
	if (error || !row) {
		console.error("[rate-limit] カウンタを更新できませんでした", error);
		return NOT_LIMITED;
	}
	return evaluateConsumed(
		row.count,
		new Date(row.window_started_at),
		policy,
		now,
	);
}

export async function peekRateLimit(
	key: string,
	policy: RateLimitPolicy,
	now: Date = new Date(),
): Promise<RateLimitResult> {
	const { data, error } = await supabaseAdmin
		.from("admin_auth_rate_limits")
		.select("count, window_started_at")
		.eq("key", key)
		.maybeSingle<{ count: number; window_started_at: string }>();
	if (error) {
		console.error("[rate-limit] カウンタを読めませんでした", error);
		return NOT_LIMITED;
	}
	return evaluatePeeked(
		data
			? { count: data.count, windowStartedAt: new Date(data.window_started_at) }
			: null,
		policy,
		now,
	);
}

export async function resetRateLimit(key: string): Promise<void> {
	const { error } = await supabaseAdmin
		.from("admin_auth_rate_limits")
		.delete()
		.eq("key", key);
	if (error) {
		console.error("[rate-limit] カウンタを消せませんでした", error);
	}
}

export function firstLimited(results: RateLimitResult[]): RateLimitResult {
	return (
		results
			.filter((r) => r.limited)
			.sort((a, b) => b.retryAfterSeconds - a.retryAfterSeconds)[0] ??
		NOT_LIMITED
	);
}

export function rateLimitedResponse(result: RateLimitResult): NextResponse {
	return NextResponse.json(
		{ error: RATE_LIMIT_MESSAGE },
		{
			status: 429,
			headers: { "Retry-After": String(result.retryAfterSeconds) },
		},
	);
}
