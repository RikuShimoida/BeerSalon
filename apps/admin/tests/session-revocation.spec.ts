import { type Browser, expect, type Page, test } from "@playwright/test";
import { login } from "./helpers/auth";
import {
	createSessionTestAccount,
	deactivateAdminUser,
	deleteSessionTestAccount,
	issueResetToken,
	type SessionTestAccount,
} from "./helpers/session-accounts";

// Issue #609: パスワード変更・再設定・無効化・ログアウトで、発行済みのログイン状態が取り消されること。
let account: SessionTestAccount;

async function loginOnNewDevice(browser: Browser): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await login(page, account.barManageId, account.password);
	await expect(page).toHaveURL(new RegExp(`/bars/${account.barId}$`));
	return page;
}

async function expectLoggedOut(page: Page) {
	await page.goto(`/bars/${account.barId}`);
	await expect(page).toHaveURL(/\/login$/);
}

async function expectStillLoggedIn(page: Page) {
	await page.goto(`/bars/${account.barId}`);
	await expect(page).toHaveURL(new RegExp(`/bars/${account.barId}$`));
}

test.describe("ログイン状態の取り消し（Issue #609）", () => {
	test.beforeEach(async () => {
		account = await createSessionTestAccount();
	});

	test.afterEach(async () => {
		await deleteSessionTestAccount(account);
	});

	test("パスワードを変えると、ほかの端末はログアウトされ、変えた端末はログインしたまま", async ({
		browser,
	}) => {
		const deviceA = await loginOnNewDevice(browser);
		const deviceB = await loginOnNewDevice(browser);

		const response = await deviceA.request.put(
			`/api/bars/${account.barId}/admin-user`,
			{
				data: {
					current_password: account.password,
					new_password: "Changed-password-123",
				},
			},
		);
		expect(response.status()).toBe(200);

		await expectLoggedOut(deviceB);
		await expectStillLoggedIn(deviceA);
	});

	test("パスワードを再設定すると、ログイン中の端末はログアウトされる", async ({
		browser,
	}) => {
		const deviceB = await loginOnNewDevice(browser);
		const token = await issueResetToken(account.adminUserId);

		const resetPage = await (await browser.newContext()).newPage();
		await resetPage.goto(`/password/reset?token=${token}`);
		await resetPage
			.getByLabel("新しいパスワード", { exact: true })
			.fill("Reset-password-123");
		await resetPage
			.getByLabel("新しいパスワード（確認）")
			.fill("Reset-password-123");
		await resetPage.getByRole("button", { name: "パスワードを設定" }).click();
		await expect(
			resetPage.getByText("パスワードを再設定しました"),
		).toBeVisible();

		await expectLoggedOut(deviceB);
	});

	test("アカウントを無効にすると、次の画面遷移でログアウトされる", async ({
		browser,
	}) => {
		const device = await loginOnNewDevice(browser);

		await deactivateAdminUser(account.adminUserId);

		await expectLoggedOut(device);
	});

	test("ログアウトした後は、控えておいたトークンで API を呼んでも 401 になる", async ({
		browser,
		playwright,
		baseURL,
	}) => {
		const device = await loginOnNewDevice(browser);
		const saved = (await device.context().cookies()).find(
			(c) => c.name === "admin-token",
		);
		expect(saved).toBeTruthy();

		await device.request.post("/api/auth/logout");

		const attacker = await playwright.request.newContext({
			baseURL,
			extraHTTPHeaders: { Cookie: `admin-token=${saved?.value}` },
		});
		const session = await attacker.get("/api/auth/session");
		expect(session.status()).toBe(401);
		const adminUser = await attacker.get(
			`/api/bars/${account.barId}/admin-user`,
		);
		expect(adminUser.status()).toBe(401);
		await attacker.dispose();
	});
});
