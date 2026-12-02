import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./helpers/auth";

// Issue #610: 応答にセキュリティヘッダーが付き、主な画面で CSP 違反が起きないこと。
const EXPECTED_HEADERS = [
	"content-security-policy",
	"x-frame-options",
	"x-content-type-options",
	"referrer-policy",
	"strict-transport-security",
	"permissions-policy",
];

test.describe("セキュリティヘッダー（Issue #610）", () => {
	test("/login の応答に6種類のヘッダーが付き、埋め込みを禁止している", async ({
		request,
	}) => {
		const response = await request.get("/login");

		const headers = response.headers();
		for (const name of EXPECTED_HEADERS) {
			expect(headers[name], name).toBeTruthy();
		}
		expect(headers["x-frame-options"]).toBe("DENY");
		expect(headers["content-security-policy"]).toContain(
			"frame-ancestors 'none'",
		);
		expect(headers["permissions-policy"]).toContain("geolocation=()");
	});

	test("ログイン後の店舗詳細で CSP 違反が起きない", async ({ page }) => {
		await page.addInitScript(() => {
			const w = window as unknown as { __cspViolations: string[] };
			w.__cspViolations = [];
			document.addEventListener("securitypolicyviolation", (e) => {
				w.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`);
			});
		});

		await loginAsAdmin(page);
		const response = await page.goto("/bars/100001");
		expect(response?.headers()["content-security-policy"]).toBeTruthy();
		await page.waitForLoadState("networkidle");

		const violations = await page.evaluate(
			() =>
				(window as unknown as { __cspViolations: string[] }).__cspViolations,
		);
		expect(violations).toEqual([]);
	});
});
