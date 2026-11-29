import { expect, type Page, test } from "@playwright/test";
import { loginAsSmokeUser } from "./helpers/auth";

// Issue #610: 応答にセキュリティヘッダーが付き、主な画面で CSP 違反が起きないこと。
const EXPECTED_HEADERS = [
	"content-security-policy",
	"x-frame-options",
	"x-content-type-options",
	"referrer-policy",
	"strict-transport-security",
	"permissions-policy",
];

async function collectCspViolations(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as { __cspViolations: string[] };
		w.__cspViolations = [];
		document.addEventListener("securitypolicyviolation", (e) => {
			w.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
		});
	});
}

const readViolations = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { __cspViolations: string[] }).__cspViolations,
	);

test.describe("セキュリティヘッダー（Issue #610）", () => {
	test("未ログインの /login の応答に6種類のヘッダーが付く", async ({
		request,
	}) => {
		const response = await request.get("/login");

		const headers = response.headers();
		for (const name of EXPECTED_HEADERS) {
			expect(headers[name], name).toBeTruthy();
		}
		expect(headers["x-frame-options"]).toBe("DENY");
		expect(headers["permissions-policy"]).toContain("geolocation=(self)");
	});

	test("ログイン後のトップと店舗詳細で CSP 違反が起きず、店舗の画像が表示される", async ({
		page,
	}) => {
		await collectCspViolations(page);
		await loginAsSmokeUser(page);

		const top = await page.goto("/");
		expect(top?.headers()["content-security-policy"]).toBeTruthy();
		await page.waitForLoadState("networkidle");
		expect(await readViolations(page)).toEqual([]);

		await page.goto("/bars/100002");
		await page.waitForLoadState("networkidle");
		expect(await readViolations(page)).toEqual([]);

		const firstImage = page.locator("img").first();
		await expect(firstImage).toBeVisible();
		await expect
			.poll(() =>
				firstImage.evaluate((img: HTMLImageElement) => img.naturalWidth),
			)
			.toBeGreaterThan(0);
	});
});
