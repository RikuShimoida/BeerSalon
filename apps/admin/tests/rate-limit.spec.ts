import { expect, type Page, test } from "@playwright/test";
import {
	adminUserExists,
	clearRateLimits,
	deleteRegisteredBars,
} from "./helpers/rate-limit";

// Issue #608: 管理画面の認証まわりに試行回数の制限がかかり、上限を超えたら分かるメッセージが出ること。
const RATE_LIMIT_MESSAGE =
	"試行回数が上限に達しました。しばらく時間をおいてから、もう一度お試しください。";
const WRONG_CREDENTIALS = "店舗IDまたはパスワードが正しくありません";
const RATE_LIMIT_USER = "e2e-rate-limit";
const LOGIN_LIMIT = 5;
const REGISTER_PREFIX = "e2e-rl-";

async function submitLogin(page: Page, barManageId: string, password: string) {
	await page.getByLabel("店舗ID").fill(barManageId);
	await page.getByLabel("パスワード").fill(password);
	await page.getByRole("button", { name: "ログイン" }).click();
}

test.describe("認証まわりの試行回数の制限（Issue #608）", () => {
	// Why not 並列: 同じ専用ユーザーと同じ IP（localhost）のカウンタを使うため、ケース同士で数がずれる。
	test.describe.configure({ mode: "serial" });

	test.beforeEach(async () => {
		await clearRateLimits();
	});

	test.afterAll(async () => {
		await clearRateLimits();
		await deleteRegisteredBars(REGISTER_PREFIX);
	});

	test("ログイン: 誤ったパスワードを上限回数まで送ると、次は上限メッセージが出る", async ({
		page,
	}) => {
		await page.goto("/login");

		for (let i = 0; i < LOGIN_LIMIT; i++) {
			await submitLogin(page, RATE_LIMIT_USER, `wrong-password-${i}`);
			await expect(page.getByText(WRONG_CREDENTIALS)).toBeVisible();
		}

		await submitLogin(page, RATE_LIMIT_USER, "wrong-password-last");
		await expect(page.getByText(RATE_LIMIT_MESSAGE)).toBeVisible();
		await expect(page).toHaveURL(/\/login$/);
	});

	test("ログイン: 上限の手前で正しいパスワードを送れば、ログインできる", async ({
		page,
	}) => {
		const password = process.env.E2E_ADMIN_PASSWORD;
		if (!password) throw new Error("E2E_ADMIN_PASSWORD is not set");
		await page.goto("/login");

		for (let i = 0; i < LOGIN_LIMIT - 1; i++) {
			await submitLogin(page, RATE_LIMIT_USER, `wrong-password-${i}`);
			await expect(page.getByText(WRONG_CREDENTIALS)).toBeVisible();
		}

		await submitLogin(page, RATE_LIMIT_USER, password);
		await expect(page).toHaveURL(/\/bars\/100001$/);
	});

	test("店舗の申し込み: 上限を超えると上限メッセージが出て、店舗は作られない", async ({
		page,
	}) => {
		// Why not ちょうど5件送ってから確かめる: ローカルでは他の spec も同じ IP から並列に申し込むため、
		// 何件目で上限に当たるかは決まらない。上限に当たるまで送ってから、画面での表示を確かめる。
		let reachedLimit = false;
		for (let i = 0; i < 10 && !reachedLimit; i++) {
			const response = await page.request.post("/api/bars/register", {
				data: {
					bar_manage_id: `${REGISTER_PREFIX}${Date.now()}-${i}`,
					password: "Password123",
					contact_email: "owner@example.com",
					contact_phone: "09012345678",
				},
			});
			reachedLimit = response.status() === 429;
		}
		expect(reachedLimit).toBe(true);

		const blockedId = `${REGISTER_PREFIX}${Date.now()}-ui`;
		await page.goto("/bars/register");
		await page.getByLabel("店舗ID").fill(blockedId);
		await page.getByLabel("パスワード").fill("Password123");
		await page.getByLabel("管理者メールアドレス").fill("owner@example.com");
		await page.getByLabel("管理者電話番号").fill("09012345678");
		await page.getByRole("button", { name: "登録を申し込む" }).click();

		await expect(page.getByText(RATE_LIMIT_MESSAGE)).toBeVisible();
		expect(await adminUserExists(blockedId)).toBe(false);
	});

	test("パスワード再設定: 存在する店舗IDでも存在しない店舗IDでも、上限を超えたときの表示が同じ", async ({
		page,
	}) => {
		const finalResponses: { status: number; body: unknown }[] = [];
		for (const barManageId of [RATE_LIMIT_USER, `no-such-bar-${Date.now()}`]) {
			await page.goto("/password/forgot");
			let last = { status: 0, body: {} as unknown };
			for (let i = 0; i < 10 && last.status !== 429; i++) {
				await page.getByLabel("店舗ID").fill(barManageId);
				const responsePromise = page.waitForResponse(
					"**/api/auth/password/forgot",
				);
				await page.getByRole("button", { name: "再設定メールを送信" }).click();
				const response = await responsePromise;
				last = { status: response.status(), body: await response.json() };
				if (last.status !== 429) {
					await page.goto("/password/forgot");
				}
			}
			expect(last.status).toBe(429);
			await expect(page.getByText(RATE_LIMIT_MESSAGE)).toBeVisible();
			finalResponses.push(last);
		}

		expect(finalResponses[0]).toEqual(finalResponses[1]);
	});
});
