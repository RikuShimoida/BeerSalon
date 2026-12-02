import bcrypt from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import {
	loadSessionUser,
	SESSION_MAX_AGE_SECONDS,
	type SessionUser,
} from "@/lib/session";

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
	throw new Error("JWT_SECRET environment variable is not set");
}
const JWT_SECRET = new TextEncoder().encode(jwtSecret);

const TOKEN_NAME = "admin-token";
const TOKEN_MAX_AGE = SESSION_MAX_AGE_SECONDS;

export async function hashPassword(password: string): Promise<string> {
	return bcrypt.hash(password, 10);
}

export async function verifyPassword(
	password: string,
	hash: string,
): Promise<boolean> {
	return bcrypt.compare(password, hash);
}

// Why not 権限や店舗をトークンに入れる: DB で変えても発行済みトークンには反映されない。
// トークンには本人とセッション（jti）だけを入れ、権限は毎回 DB の最新値を見る。
export async function createToken(
	userId: string,
	jti: string,
): Promise<string> {
	const token = await new SignJWT({ id: userId })
		.setProtectedHeader({ alg: "HS256" })
		.setJti(jti)
		.setIssuedAt()
		.setExpirationTime("7d")
		.sign(JWT_SECRET);

	return token;
}

export async function verifyToken(token: string) {
	try {
		const { payload } = await jwtVerify(token, JWT_SECRET);
		return payload;
	} catch (_error) {
		return null;
	}
}

export async function setAuthCookie(token: string) {
	const cookieStore = await cookies();
	cookieStore.set(TOKEN_NAME, token, {
		httpOnly: true,
		secure: process.env.NODE_ENV === "production",
		sameSite: "lax",
		maxAge: TOKEN_MAX_AGE,
		path: "/",
	});
}

export async function getAuthCookie(): Promise<string | undefined> {
	const cookieStore = await cookies();
	return cookieStore.get(TOKEN_NAME)?.value;
}

export async function removeAuthCookie() {
	const cookieStore = await cookies();
	cookieStore.delete(TOKEN_NAME);
}

export type CurrentUser = SessionUser;

export async function getCurrentJti(): Promise<string | null> {
	const token = await getAuthCookie();
	if (!token) return null;
	const payload = await verifyToken(token);
	return typeof payload?.jti === "string" ? payload.jti : null;
}

// Why not 呼ぶたびに DB を見る: 1回の描画で layout・page・API から何度も呼ばれるので、
// 同じリクエストの中では1回の問い合わせにまとめる。
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
	const jti = await getCurrentJti();
	if (!jti) return null;
	return loadSessionUser(jti);
});

export function canAccessBar(
	user: CurrentUser,
	barId: string | number,
): boolean {
	if (user.role === "admin") return true;
	return user.barId === Number(barId);
}

export async function requireBarAccess(barId: string): Promise<CurrentUser> {
	const user = await getCurrentUser();
	if (!user) redirect("/login");
	if (!canAccessBar(user, barId)) redirect("/bars");
	return user;
}

export async function requireBarOwnerAccess(
	barId: string,
): Promise<CurrentUser> {
	const user = await getCurrentUser();
	if (!user) redirect("/login");
	if (user.role !== "bar_owner") redirect("/bars");
	if (!canAccessBar(user, barId)) redirect("/bars");
	return user;
}
