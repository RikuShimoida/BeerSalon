import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
	createClient: vi.fn(() => ({
		auth: {
			getUser: mockGetUser,
		},
	})),
}));

const mockUserProfileFindUnique = vi.fn();
const mockBarFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
	prisma: {
		userProfile: {
			findUnique: (...args: unknown[]) => mockUserProfileFindUnique(...args),
		},
		bar: {
			findUnique: (...args: unknown[]) => mockBarFindUnique(...args),
		},
	},
}));

import { getBarDetail } from "./bar";

function buildBar(posts: unknown[]) {
	return {
		id: BigInt(1),
		latitude: null,
		longitude: null,
		barImages: [],
		openingHours: [],
		barPaymentMethods: [],
		beerMenus: [],
		foodMenus: [],
		posts,
		articles: [],
		coupons: [],
		barEvents: [],
	};
}

// Prisma は include に false を渡したリレーションのキーを戻り値に含めないため、
// 未ログイン時の投稿は postLikes キー自体を持たない形で再現する。
function buildPostWithoutLikes(index: number) {
	return {
		id: BigInt(index + 1),
		barId: BigInt(1),
		_count: { postLikes: 3 },
		postImages: [],
	};
}

function buildPostWithLikes(index: number, likeCount: number) {
	return {
		...buildPostWithoutLikes(index),
		postLikes: Array.from({ length: likeCount }, (_, i) => ({
			id: BigInt(i + 1),
		})),
	};
}

describe("getBarDetail の閲覧者ごとのいいね判定（Issue #622）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("未ログインで投稿がある店舗を開いても例外を投げず、全投稿が isLikedByCurrentUser=false になる", async () => {
		mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
		mockBarFindUnique.mockResolvedValue(
			buildBar([buildPostWithoutLikes(0), buildPostWithoutLikes(1)]),
		);

		const result = await getBarDetail("1");

		expect(result?.posts.map((p) => p.isLikedByCurrentUser)).toEqual([
			false,
			false,
		]);
		expect(result?.posts[0].likeCount).toBe(3);
		expect(mockUserProfileFindUnique).not.toHaveBeenCalled();
	});

	it("未ログインのときは postLikes を include しない", async () => {
		mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
		mockBarFindUnique.mockResolvedValue(buildBar([]));

		await getBarDetail("1");

		const args = mockBarFindUnique.mock.calls[0][0];
		expect(args.include.posts.include.postLikes).toBe(false);
	});

	it("ログイン済みでもプロフィールが無いときは、例外を投げず isLikedByCurrentUser=false になる", async () => {
		mockGetUser.mockResolvedValue({
			data: { user: { id: "auth-no-profile" } },
			error: null,
		});
		mockUserProfileFindUnique.mockResolvedValue(null);
		mockBarFindUnique.mockResolvedValue(buildBar([buildPostWithoutLikes(0)]));

		const result = await getBarDetail("1");

		expect(result?.posts[0].isLikedByCurrentUser).toBe(false);
		const args = mockBarFindUnique.mock.calls[0][0];
		expect(args.include.posts.include.postLikes).toBe(false);
	});

	it("ログイン済みで自分のいいねが1件あれば true、0件なら false になる", async () => {
		mockGetUser.mockResolvedValue({
			data: { user: { id: "auth-alice" } },
			error: null,
		});
		mockUserProfileFindUnique.mockResolvedValue({ id: "profile-alice" });
		mockBarFindUnique.mockResolvedValue(
			buildBar([buildPostWithLikes(0, 1), buildPostWithLikes(1, 0)]),
		);

		const result = await getBarDetail("1");

		expect(result?.posts.map((p) => p.isLikedByCurrentUser)).toEqual([
			true,
			false,
		]);
		const args = mockBarFindUnique.mock.calls[0][0];
		expect(args.include.posts.include.postLikes).toEqual({
			where: { userId: "profile-alice" },
		});
	});
});

describe("getBarDetail の投稿に判定用の行を含めない（Issue #631）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockGetUser.mockResolvedValue({
			data: { user: { id: "auth-alice" } },
			error: null,
		});
		mockUserProfileFindUnique.mockResolvedValue({ id: "profile-alice" });
	});

	it("ログイン済みでいいねがあっても、戻り値の posts[] に postLikes と _count が無い", async () => {
		mockBarFindUnique.mockResolvedValue(buildBar([buildPostWithLikes(0, 1)]));

		const result = await getBarDetail("1");

		const post = result?.posts[0];
		expect(post).not.toHaveProperty("postLikes");
		expect(post).not.toHaveProperty("_count");
		expect(post?.isLikedByCurrentUser).toBe(true);
		expect(post?.likeCount).toBe(3);
	});

	it("未ログインでも、戻り値の posts[] に postLikes と _count が無い", async () => {
		mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
		mockBarFindUnique.mockResolvedValue(buildBar([buildPostWithoutLikes(0)]));

		const result = await getBarDetail("1");

		const post = result?.posts[0];
		expect(post).not.toHaveProperty("postLikes");
		expect(post).not.toHaveProperty("_count");
		expect(post?.likeCount).toBe(3);
	});
});
