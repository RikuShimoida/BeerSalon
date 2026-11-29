import type { Prisma } from "@/generated/prisma";

// Why not "use server" ファイル内に定数を置く: Server Actions ファイルの top-level export は
// 全て async 関数として扱われる制約があるため、list-limits.ts と同じくこの非 "use server" ファイルに切り出す。
// Why not 呼び出し側ごとに select を書く: 他人向けに出してよい項目を1か所に固定し、
// include（全項目取得）や項目の足し忘れで姓・名などの個人情報が漏れるのを防ぐ。
export const PUBLIC_USER_SELECT = {
	id: true,
	nickname: true,
	profileImageUrl: true,
	bio: true,
} satisfies Prisma.UserProfileSelect;

export const POST_AUTHOR_SELECT = {
	id: true,
	nickname: true,
	profileImageUrl: true,
} satisfies Prisma.UserProfileSelect;
