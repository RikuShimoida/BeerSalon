import { type NextRequest, NextResponse } from "next/server";
import { createToken, setAuthCookie, verifyPassword } from "@/lib/auth";
import {
	consumeRateLimit,
	firstLimited,
	getClientIp,
	RATE_LIMIT_POLICIES,
	rateLimitedResponse,
	rateLimitKey,
	releaseRateLimit,
	resetRateLimit,
} from "@/lib/rate-limit";
import { createSession } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabase";
import type { AdminUser } from "@/types/database";

export async function POST(request: NextRequest) {
	try {
		const { barManageId, password } = await request.json();

		if (
			!barManageId ||
			!password ||
			typeof barManageId !== "string" ||
			typeof password !== "string"
		) {
			return NextResponse.json({ error: "入力してください" }, { status: 400 });
		}

		const idKey = rateLimitKey("login", "id", barManageId);
		const ipKey = rateLimitKey("login", "ip", getClientIp(request.headers));
		// Why not 今の回数を読んでから、失敗したときだけ足す: 同時に送られた試行が全部「上限の手前」を読んで照合まで進み、
		// 上限が「同時に送れる本数」になる。照合の前に不可分に足し、成功したら取り消して、失敗だけが残るようにする。
		const limited = firstLimited(
			await Promise.all([
				consumeRateLimit(idKey, RATE_LIMIT_POLICIES.loginById),
				consumeRateLimit(ipKey, RATE_LIMIT_POLICIES.loginByIp),
			]),
		);
		if (limited.limited) {
			return rateLimitedResponse(limited);
		}

		const { data: user, error } = await supabaseAdmin
			.from("admin_users")
			.select("*")
			.eq("bar_manage_id", barManageId)
			.eq("is_active", true)
			.single<AdminUser>();

		if (error || !user) {
			return NextResponse.json(
				{ error: "店舗IDまたはパスワードが正しくありません" },
				{ status: 401 },
			);
		}

		const isValid = await verifyPassword(password, user.password_hash);
		if (!isValid) {
			return NextResponse.json(
				{ error: "店舗IDまたはパスワードが正しくありません" },
				{ status: 401 },
			);
		}

		await Promise.all([resetRateLimit(idKey), releaseRateLimit(ipKey)]);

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

		const jti = await createSession(user.id);
		const token = await createToken(user.id, jti);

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
