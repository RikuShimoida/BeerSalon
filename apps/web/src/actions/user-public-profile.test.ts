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
const mockFollowRelationFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
	prisma: {
		userProfile: {
			findUnique: (...args: unknown[]) => mockUserProfileFindUnique(...args),
		},
		userFollowRelation: {
			findMany: (...args: unknown[]) => mockFollowRelationFindMany(...args),
		},
	},
}));

import {
	getFollowerUsers,
	getFollowingUsers,
	getUserById,
	getUserFollowers,
	getUserFollowing,
} from "./user";

const PRIVATE_KEYS = [
	"lastName",
	"firstName",
	"birthday",
	"gender",
	"prefecture",
	"userAuthId",
];

const PUBLIC_SELECT = {
	id: true,
	nickname: true,
	profileImageUrl: true,
	bio: true,
};

const fullProfileRow = (id: string) => ({
	id,
	userAuthId: `auth-${id}`,
	nickname: `nick-${id}`,
	lastName: "山田",
	firstName: "太郎",
	birthday: new Date("1990-01-01"),
	gender: "male",
	prefecture: "静岡県",
	profileImageUrl: null,
	bio: "よろしく",
});

const expectNoPrivateKeys = (value: object) => {
	for (const key of PRIVATE_KEYS) {
		expect(value).not.toHaveProperty(key);
	}
};

describe("他人の情報を返す処理は、公開してよい項目だけを扱う（Issue #611）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockGetUser.mockResolvedValue({
			data: { user: { id: "auth-me" } },
			error: null,
		});
	});

	describe("getUserById", () => {
		it("Prisma に公開項目だけの select を渡し、include で全項目を取らない", async () => {
			mockUserProfileFindUnique.mockResolvedValue({
				...fullProfileRow("u1"),
				_count: { following: 1, followedBy: 2, posts: 3 },
			});

			await getUserById("u1");

			const args = mockUserProfileFindUnique.mock.calls[0][0];
			expect(args.include).toBeUndefined();
			expect(args.select).toEqual({
				...PUBLIC_SELECT,
				_count: {
					select: { following: true, followedBy: true, posts: true },
				},
			});
		});

		it("戻り値に姓・名などの個人情報を含めない", async () => {
			mockUserProfileFindUnique.mockResolvedValue({
				...fullProfileRow("u1"),
				_count: { following: 1, followedBy: 2, posts: 3 },
			});

			const result = await getUserById("u1");

			expect(result).toEqual({
				id: "u1",
				nickname: "nick-u1",
				profileImageUrl: null,
				bio: "よろしく",
				followingCount: 1,
				followersCount: 2,
				postsCount: 3,
			});
			expectNoPrivateKeys(result as object);
		});

		it("ユーザーがいなければ null を返す", async () => {
			mockUserProfileFindUnique.mockResolvedValue(null);

			expect(await getUserById("missing")).toBeNull();
		});
	});

	describe.each([
		{
			name: "getUserFollowing",
			call: () => getUserFollowing("u1"),
			relation: "followee",
		},
		{
			name: "getUserFollowers",
			call: () => getUserFollowers("u1"),
			relation: "follower",
		},
		{
			name: "getFollowingUsers",
			call: () => getFollowingUsers(),
			relation: "followee",
		},
		{
			name: "getFollowerUsers",
			call: () => getFollowerUsers(),
			relation: "follower",
		},
	])("$name", ({ call, relation }) => {
		beforeEach(() => {
			mockUserProfileFindUnique.mockResolvedValue({ id: "me" });
			mockFollowRelationFindMany.mockResolvedValue([
				{ [relation]: fullProfileRow("other-1") },
				{ [relation]: fullProfileRow("other-2") },
			]);
		});

		it(`${relation} を公開項目だけの select で取る`, async () => {
			await call();

			const args = mockFollowRelationFindMany.mock.calls[0][0];
			expect(args.include).toBeUndefined();
			expect(args.select).toEqual({ [relation]: { select: PUBLIC_SELECT } });
		});

		it("一覧の各要素に姓・名などの個人情報を含めない", async () => {
			const result = await call();

			expect(result).toEqual([
				{ id: "other-1", nickname: "nick-other-1" },
				{ id: "other-2", nickname: "nick-other-2" },
			]);
			for (const item of result ?? []) {
				expectNoPrivateKeys(item);
			}
		});
	});
});
