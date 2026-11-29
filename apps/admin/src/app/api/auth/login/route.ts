import { type NextRequest, NextResponse } from "next/server";
import { createToken, setAuthCookie, verifyPassword } from "@/lib/auth";
import {
	consumeRateLimit,
	firstLimited,
	getClientIp,
	peekRateLimit,
	RATE_LIMIT_POLICIES,
	rateLimitedResponse,
	rateLimitKey,
	resetRateLimit,
} from "@/lib/rate-limit";
import { supabaseAdmin } from "@/lib/supabase";
import type { AdminUser } from "@/types/database";

export async function POST(request: NextRequest) {
	try {
		const { barManageId, password } = await request.json();

		if (!barManageId || !password) {
			return NextResponse.json({ error: "入力してください" }, { status: 400 });
		}

		const idKey = rateLimitKey("login", "id", String(barManageId));
		const ipKey = rateLimitKey("login", "ip", getClientIp(request.headers));
		// Why not 試行のたびに数える: 打ち間違い数回で本人が締め出されないよう、数えるのは失敗だけにする。
		// 照合の前に今の失敗回数を見て、上限に達していれば正しいパスワードでも通さない。
		const limited = firstLimited(
			await Promise.all([
				peekRateLimit(idKey, RATE_LIMIT_POLICIES.loginById),
				peekRateLimit(ipKey, RATE_LIMIT_POLICIES.loginByIp),
			]),
		);
		if (limited.limited) {
			return rateLimitedResponse(limited);
		}
		const recordFailure = () =>
			Promise.all([
				consumeRateLimit(idKey, RATE_LIMIT_POLICIES.loginById),
				consumeRateLimit(ipKey, RATE_LIMIT_POLICIES.loginByIp),
			]);

		const { data: user, error } = await supabaseAdmin
			.from("admin_users")
			.select("*")
			.eq("bar_manage_id", barManageId)
			.eq("is_active", true)
			.single<AdminUser>();

		if (error || !user) {
			await recordFailure();
			return NextResponse.json(
				{ error: "店舗IDまたはパスワードが正しくありません" },
				{ status: 401 },
			);
		}

		const isValid = await verifyPassword(password, user.password_hash);
		if (!isValid) {
			await recordFailure();
			return NextResponse.json(
				{ error: "店舗IDまたはパスワードが正しくありません" },
				{ status: 401 },
			);
		}

		// セルフサーブ登録直後（承認前）はログインさせない。パスワード検証後に判定することで、
		// 存在しない ID との区別（列挙）を避けつつ、承認待ちであることだけを本人に伝える。
		if (user.approval_status === "pending") {
			return NextResponse.json(
				{ error: "アカウントは審査中です。承認までお待ちください。" },
				{ status: 403 },
			);
		}

		if (user.approval_status === "rejected") {
			return NextResponse.json(
				{ error: "このアカウントは登録が承認されませんでした。" },
				{ status: 403 },
			);
		}

		await resetRateLimit(idKey);

		const token = await createToken(user);

		await setAuthCookie(token);

		return NextResponse.json({
			user: {
				id: user.id,
				barManageId: user.bar_manage_id,
				name: user.name,
				role: user.role,
				barId: user.bar_id,
			},
		});
	} catch (_error) {
		return NextResponse.json(
			{ error: "ログインに失敗しました" },
			{ status: 500 },
		);
	}
}
