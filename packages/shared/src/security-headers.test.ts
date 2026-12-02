import { describe, expect, it } from "vitest";
import {
	buildContentSecurityPolicy,
	buildSecurityHeaders,
	type SecurityHeadersOptions,
} from "./security-headers";

const PROD_WEB: SecurityHeadersOptions = {
	app: "web",
	supabaseUrl: "https://abcdefgh.supabase.co",
	isDev: false,
};

const directives = (csp: string): Map<string, string[]> =>
	new Map(
		csp
			.split(";")
			.map((d) => d.trim())
			.filter(Boolean)
			.map((d) => {
				const [name, ...values] = d.split(/\s+/);
				return [name, values];
			}),
	);

const headerMap = (options: SecurityHeadersOptions) =>
	new Map(buildSecurityHeaders(options).map((h) => [h.key, h.value]));

describe("buildSecurityHeaders", () => {
	it("CSP・X-Frame-Options・nosniff・Referrer-Policy・HSTS・Permissions-Policy の6種類を返す", () => {
		expect([...headerMap(PROD_WEB).keys()].sort()).toEqual(
			[
				"Content-Security-Policy",
				"Permissions-Policy",
				"Referrer-Policy",
				"Strict-Transport-Security",
				"X-Content-Type-Options",
				"X-Frame-Options",
			].sort(),
		);
	});

	it("埋め込み禁止・MIME 推測禁止・HSTS の値が決めたとおりになる", () => {
		const headers = headerMap(PROD_WEB);
		expect(headers.get("X-Frame-Options")).toBe("DENY");
		expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(headers.get("Referrer-Policy")).toBe(
			"strict-origin-when-cross-origin",
		);
		expect(headers.get("Strict-Transport-Security")).toBe(
			"max-age=63072000; includeSubDomains",
		);
	});

	it("web は現在地だけ自分のオリジンに許可し、admin は現在地も禁止する", () => {
		const web = headerMap(PROD_WEB).get("Permissions-Policy");
		const admin = headerMap({ ...PROD_WEB, app: "admin" }).get(
			"Permissions-Policy",
		);
		expect(web).toContain("geolocation=(self)");
		expect(admin).toContain("geolocation=()");
		for (const policy of [web, admin]) {
			expect(policy).toContain("camera=()");
			expect(policy).toContain("microphone=()");
			expect(policy).toContain("payment=()");
		}
	});
});

describe("buildContentSecurityPolicy", () => {
	it("本番では eval と WebSocket の開発用許可を入れず、埋め込み・object・base を締める", () => {
		const d = directives(buildContentSecurityPolicy(PROD_WEB));
		expect(d.get("script-src")).not.toContain("'unsafe-eval'");
		expect(d.get("connect-src")).not.toContain("ws:");
		expect(d.get("frame-ancestors")).toEqual(["'none'"]);
		expect(d.get("object-src")).toEqual(["'none'"]);
		expect(d.get("base-uri")).toEqual(["'self'"]);
		expect(d.get("form-action")).toEqual(["'self'"]);
		expect(d.get("default-src")).toEqual(["'self'"]);
	});

	it("開発では eval と WebSocket（HMR）を許可する", () => {
		const d = directives(
			buildContentSecurityPolicy({ ...PROD_WEB, isDev: true }),
		);
		expect(d.get("script-src")).toContain("'unsafe-eval'");
		expect(d.get("connect-src")).toContain("ws:");
	});

	it("https の Supabase なら upgrade-insecure-requests を付け、通信先は自プロジェクトだけに絞る", () => {
		const csp = buildContentSecurityPolicy(PROD_WEB);
		const d = directives(csp);
		expect(d.has("upgrade-insecure-requests")).toBe(true);
		expect(d.get("connect-src")).toContain("https://abcdefgh.supabase.co");
		expect(d.get("connect-src")).toContain("wss://abcdefgh.supabase.co");
		expect(d.get("connect-src")).not.toContain("https://*.supabase.co");
	});

	it.each([
		"web",
		"admin",
	] as const)("%s: 保存済みの画像・動画は他の Supabase プロジェクトの URL でも読める", (app) => {
		const d = directives(buildContentSecurityPolicy({ ...PROD_WEB, app }));
		for (const name of ["img-src", "media-src"]) {
			expect(d.get(name)).toContain("https://abcdefgh.supabase.co");
			expect(d.get(name)).toContain("https://*.supabase.co");
		}
	});

	it("ローカルの http Supabase なら upgrade-insecure-requests も *.supabase.co も付けず、そのオリジンを許可する", () => {
		const d = directives(
			buildContentSecurityPolicy({
				...PROD_WEB,
				supabaseUrl: "http://127.0.0.1:54421",
			}),
		);
		expect(d.has("upgrade-insecure-requests")).toBe(false);
		expect(d.get("img-src")).toContain("http://127.0.0.1:54421");
		expect(d.get("media-src")).toContain("http://127.0.0.1:54421");
		expect(d.get("img-src")).not.toContain("https://*.supabase.co");
	});

	it("web だけに Google Maps の読み込み先と blob の worker を許可する", () => {
		const web = directives(buildContentSecurityPolicy(PROD_WEB));
		const admin = directives(
			buildContentSecurityPolicy({ ...PROD_WEB, app: "admin" }),
		);
		expect(web.get("script-src")).toContain("https://maps.googleapis.com");
		expect(web.get("worker-src")).toContain("blob:");
		expect(admin.get("script-src")).not.toContain(
			"https://maps.googleapis.com",
		);
		expect(admin.get("img-src")).not.toContain("https://*.gstatic.com");
	});

	it("Vercel の Preview のときだけ vercel.live を許可する", () => {
		const preview = buildContentSecurityPolicy({
			...PROD_WEB,
			vercelEnv: "preview",
		});
		const production = buildContentSecurityPolicy({
			...PROD_WEB,
			vercelEnv: "production",
		});
		expect(directives(preview).get("script-src")).toContain(
			"https://vercel.live",
		);
		expect(production).not.toContain("vercel.live");
	});

	it.each([
		["未設定", undefined],
		["空文字", ""],
		["URL でない値", "not-a-url"],
		["http/https 以外", "ftp://example.com"],
	])("Supabase の URL が%sなら例外を投げる", (_label, supabaseUrl) => {
		expect(() =>
			buildContentSecurityPolicy({ ...PROD_WEB, supabaseUrl }),
		).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
	});
});
