import { NextResponse } from "next/server";
import { getCurrentJti, removeAuthCookie } from "@/lib/auth";
import { revokeSession } from "@/lib/session";

export async function POST() {
	try {
		// Why not Cookie を消すだけ: 控えておいたトークンが有効期限まで使えてしまう。この端末のセッションだけを失効させる。
		const jti = await getCurrentJti();
		if (jti) {
			await revokeSession(jti);
		}
		await removeAuthCookie();
		return NextResponse.json({ success: true });
	} catch (_error) {
		return NextResponse.json(
			{ error: "ログアウトに失敗しました" },
			{ status: 500 },
		);
	}
}
