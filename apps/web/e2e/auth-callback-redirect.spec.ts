import { expect, test } from "@playwright/test";

test.describe("認証コールバックの移動先（Issue #607）", () => {
	for (const next of [
		"https://evil.example",
		"//evil.example",
		"/\\evil.example",
	]) {
		test(`next=${next} でも外部オリジンへは移動しない`, async ({
			request,
			baseURL,
		}) => {
			const response = await request.get(
				`/auth/callback?next=${encodeURIComponent(next)}`,
				{ maxRedirects: 0 },
			);

			expect(response.status()).toBe(307);
			const location = new URL(response.headers().location, baseURL as string);
			expect(location.origin).toBe(new URL(baseURL as string).origin);
			expect(location.pathname).toBe("/signup/profile");
		});
	}

	test("next=/password/reset のような同じオリジンのパスへは移動する", async ({
		request,
		baseURL,
	}) => {
		const response = await request.get(
			"/auth/callback?next=%2Fpassword%2Freset",
			{ maxRedirects: 0 },
		);

		expect(response.status()).toBe(307);
		const location = new URL(response.headers().location, baseURL as string);
		expect(location.origin).toBe(new URL(baseURL as string).origin);
		expect(location.pathname).toBe("/password/reset");
	});
});
