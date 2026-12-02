import { logRequest } from "@beersalon/shared";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import {
	loadSessionUser,
	SessionStoreError,
	type SessionUser,
} from "@/lib/session";

// /bars/register は未ログインの店舗オーナーがセルフサーブ登録するための公開ページ。
// /bars/[barId] や /bars/new（いずれもログイン必須）より前に startsWith で判定するため、
// より具体的なプレフィックスとして publicPaths に含める。
// /password/forgot・/password/reset はパスワードを忘れた（＝ログインできない）オーナーが
// 使う公開ページのため、認証保護から除外する。
const publicPaths = [
	"/login",
	"/bars/register",
	"/password/forgot",
	"/password/reset",
];

const MUTATION_METHODS = ["POST", "PUT", "DELETE", "PATCH"];

// Why not 署名と有効期限だけで判断: パスワード変更・無効化・ログアウトの後も、発行済みトークンが最大7日使えてしまう。
// 毎リクエストでセッション行とユーザーの状態を DB で確かめる。
async function resolveRequestUser(
	request: NextRequest,
): Promise<SessionUser | null> {
	const token = request.cookies.get("admin-token")?.value;
	if (!token) return null;
	const payload = await verifyToken(token);
	if (typeof payload?.jti !== "string") return null;
	return loadSessionUser(payload.jti);
}

const SESSION_UNAVAILABLE_MESSAGE =
	"ログイン状態を確認できませんでした。時間をおいて、もう一度お試しください";

// Why not 未ログイン扱いで Cookie を消して /login へ: DB の一時的な障害のたびに全員のログインが切れる。
// Cookie は残したまま 503 を返し、復旧すればそのまま使えるようにする。
function respondSessionUnavailable(
	request: NextRequest,
	error: SessionStoreError,
): NextResponse {
	console.error("[middleware] セッションを確認できませんでした", error.cause);
	const headers = { "Cache-Control": "no-store", "Retry-After": "30" };
	if (request.nextUrl.pathname.startsWith("/api/")) {
		return NextResponse.json(
			{ error: SESSION_UNAVAILABLE_MESSAGE },
			{ status: 503, headers },
		);
	}
	return new NextResponse(
		`<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Beer Salon Admin</title></head><body><main><h1>ただいま表示できません</h1><p>${SESSION_UNAVAILABLE_MESSAGE}</p></main></body></html>`,
		{
			status: 503,
			headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
		},
	);
}

function rejectUnauthenticated(request: NextRequest): NextResponse {
	const hadToken = request.cookies.has("admin-token");
	// Why not API もログイン画面へリダイレクト: fetch がログイン画面の HTML を受け取り、res.json() で落ちる。
	const response = request.nextUrl.pathname.startsWith("/api/")
		? NextResponse.json({ error: "認証されていません" }, { status: 401 })
		: NextResponse.redirect(new URL("/login", request.url));
	if (hadToken) {
		response.cookies.delete("admin-token");
	}
	return response;
}

export async function middleware(request: NextRequest) {
	logRequest(request);

	const { pathname } = request.nextUrl;

	if (publicPaths.some((path) => pathname.startsWith(path))) {
		// /login と /bars/register はどちらもログイン済みなら本来のホームへ戻す（誤ってフォームを見せない）。
		if (
			pathname.startsWith("/login") ||
			pathname.startsWith("/bars/register")
		) {
			let user: SessionUser | null;
			try {
				user = await resolveRequestUser(request);
			} catch (error) {
				// Why not 503 を返す: 公開ページはログインしていなくても見られるので、確かめられないときはそのまま見せる。
				if (error instanceof SessionStoreError) return NextResponse.next();
				throw error;
			}
			if (user) {
				const url = request.nextUrl.clone();
				if (user.role === "admin") {
					url.pathname = "/bars";
					return NextResponse.redirect(url);
				}
				if (user.role === "bar_owner" && user.barId) {
					url.pathname = `/bars/${user.barId}`;
					return NextResponse.redirect(url);
				}
			}
		}
		return NextResponse.next();
	}

	if (pathname.startsWith("/api/")) {
		if (pathname.startsWith("/api/auth/")) {
			return NextResponse.next();
		}
		// セルフサーブ登録は未認証で叩ける公開エンドポイント。
		if (pathname === "/api/bars/register") {
			return NextResponse.next();
		}
		if (pathname === "/api/payment-methods") {
			return NextResponse.next();
		}
		if (pathname.startsWith("/api/webhooks/")) {
			return NextResponse.next();
		}
	}

	let user: SessionUser | null;
	try {
		user = await resolveRequestUser(request);
	} catch (error) {
		if (error instanceof SessionStoreError) {
			return respondSessionUnavailable(request, error);
		}
		throw error;
	}
	if (!user) {
		return rejectUnauthenticated(request);
	}

	const role = user.role;
	const userBarId = user.barId;

	if (role === "bar_owner") {
		const barPathMatch = pathname.match(/^\/bars\/(\d+)/);
		const apiBarPathMatch = pathname.match(/^\/api\/bars\/(\d+)/);
		const pathBarId = barPathMatch?.[1] || apiBarPathMatch?.[1];

		if (pathname === "/bars" || pathname === "/bars/new") {
			const url = request.nextUrl.clone();
			url.pathname = userBarId ? `/bars/${userBarId}` : "/login";
			return NextResponse.redirect(url);
		}

		if (pathBarId && userBarId && Number(pathBarId) !== userBarId) {
			const url = request.nextUrl.clone();
			url.pathname = `/bars/${userBarId}`;
			return NextResponse.redirect(url);
		}
	}

	if (role === "admin" && MUTATION_METHODS.includes(request.method)) {
		const barSubResourcePattern =
			/^\/api\/bars\/\d+\/(menus|articles|coupons|events)/;
		if (barSubResourcePattern.test(pathname)) {
			return NextResponse.json(
				{ error: "管理者は店舗配下データの変更権限がありません" },
				{ status: 403 },
			);
		}
	}

	return NextResponse.next();
}

export const config = {
	matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
