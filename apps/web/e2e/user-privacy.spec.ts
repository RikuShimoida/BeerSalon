import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "../src/lib/prisma";
import { loginAsSmokeUser } from "./helpers/auth";

// Issue #611: 他人の姓・名・生年月日を、他人向けの画面にも RSC ペイロードにも出さない。
// 印の文字列を姓・名に入れたユーザーを用意し、各画面のどこにも印が現れないことで確かめる。
const RUN = Date.now().toString(36);
const LAST_NAME_MARKER = `pii-last-${RUN}`;
const FIRST_NAME_MARKER = `pii-first-${RUN}`;
const BIRTHDAY_MARKER = "1911-11-11";
const BAR_ID = 100002n; // seed.e2e.sql で固定投入される店舗

let smokeUserId: string;
let other: { id: string; nickname: string };
let third: { id: string; nickname: string };
const postBody = `privacy-post-${RUN}`;

async function createMarkedUser(label: string) {
	return prisma.userProfile.create({
		data: {
			userAuthId: randomUUID(),
			lastName: LAST_NAME_MARKER,
			firstName: FIRST_NAME_MARKER,
			nickname: `privacy-${label}-${RUN}`,
			birthday: new Date(BIRTHDAY_MARKER),
			gender: "other",
			prefecture: "静岡県",
		},
		select: { id: true, nickname: true },
	});
}

const expectNoMarkers = (text: string) => {
	expect(text).not.toContain(LAST_NAME_MARKER);
	expect(text).not.toContain(FIRST_NAME_MARKER);
	expect(text).not.toContain(BIRTHDAY_MARKER);
};

test.describe("他のユーザーに個人情報を見せない（Issue #611）", () => {
	test.beforeAll(async () => {
		const smoke = await prisma.userProfile.findFirst({
			where: { nickname: "smoke-user" },
			select: { id: true },
		});
		if (!smoke) {
			throw new Error("smoke-user の user_profiles が見つかりません");
		}
		smokeUserId = smoke.id;
		other = await createMarkedUser("other");
		third = await createMarkedUser("third");

		await prisma.userFollowRelation.createMany({
			data: [
				{ followerId: smokeUserId, followeeId: other.id },
				{ followerId: other.id, followeeId: smokeUserId },
				{ followerId: other.id, followeeId: third.id },
				{ followerId: third.id, followeeId: other.id },
			],
		});
		await prisma.post.create({
			data: {
				userId: other.id,
				barId: BAR_ID,
				body: postBody,
				createdAt: new Date(Date.now() + 60 * 60 * 1000),
			},
		});
	});

	test.afterAll(async () => {
		const ids = [other.id, third.id];
		await prisma.post.deleteMany({ where: { body: postBody } });
		await prisma.userFollowRelation.deleteMany({
			where: { OR: [{ followerId: { in: ids } }, { followeeId: { in: ids } }] },
		});
		await prisma.userProfile.deleteMany({ where: { id: { in: ids } } });
	});

	test.beforeEach(async ({ page }) => {
		await loginAsSmokeUser(page);
	});

	test("他人のページにニックネームは出るが、姓・名は出ない", async ({
		page,
	}) => {
		await page.goto(`/users/${other.id}`);

		await expect(
			page.getByRole("heading", { name: other.nickname }),
		).toBeVisible();
		expectNoMarkers(await page.content());
	});

	test("他人のフォロー一覧・フォロワー一覧に、並ぶ人の姓・名が出ない", async ({
		page,
	}) => {
		for (const path of [
			`/users/${other.id}/following`,
			`/users/${other.id}/followers`,
		]) {
			await page.goto(path);
			await expect(
				page.getByRole("link", { name: new RegExp(third.nickname) }),
			).toBeVisible();
			expectNoMarkers(await page.content());
		}
	});

	test("自分のフォロー一覧・フォロワー一覧でも、並ぶ他人の姓・名が出ない", async ({
		page,
	}) => {
		for (const path of ["/mypage/following", "/mypage/followers"]) {
			await page.goto(path);
			await expect(
				page.getByRole("link", { name: new RegExp(other.nickname) }),
			).toBeVisible();
			expectNoMarkers(await page.content());
		}
	});

	test("店舗詳細の HTML と RSC ペイロードに、投稿者の姓・名・生年月日が入らない", async ({
		page,
	}) => {
		const html = await page.request.get(`/bars/${BAR_ID}`);
		expect(html.ok()).toBe(true);
		const htmlText = await html.text();
		expect(htmlText).toContain(other.nickname);
		expectNoMarkers(htmlText);

		const rsc = await page.request.get(`/bars/${BAR_ID}`, {
			headers: { RSC: "1" },
		});
		expect(rsc.ok()).toBe(true);
		const rscText = await rsc.text();
		expect(rscText).toContain(other.nickname);
		expectNoMarkers(rscText);

		await page.goto(`/bars/${BAR_ID}`);
		await page.getByRole("button", { name: "タグ付けされた投稿" }).click();
		await expect(page.getByText(postBody)).toBeVisible();
		await expect(
			page.locator(`a[href="/users/${other.id}"]`).first(),
		).toBeVisible();
	});

	test("自分の /mypage/edit には自分の姓・名が表示される", async ({ page }) => {
		const me = await prisma.userProfile.findUniqueOrThrow({
			where: { id: smokeUserId },
			select: { lastName: true, firstName: true },
		});

		await page.goto("/mypage/edit");

		await expect(page.getByText(me.lastName, { exact: true })).toBeVisible();
		await expect(page.getByText(me.firstName, { exact: true })).toBeVisible();
	});
});
