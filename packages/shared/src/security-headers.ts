export type SecurityHeadersOptions = {
	app: "web" | "admin";
	supabaseUrl: string | undefined;
	isDev: boolean;
	vercelEnv?: string;
};

export type SecurityHeader = { key: string; value: string };

// Google Maps JavaScript API が公式に案内している CSP の許可先（web のトップの地図で使う）。
const GOOGLE_MAPS = {
	script: [
		"https://maps.googleapis.com",
		"https://*.googleapis.com",
		"https://*.gstatic.com",
	],
	img: [
		"https://*.googleapis.com",
		"https://*.gstatic.com",
		"https://*.google.com",
		"https://*.googleusercontent.com",
	],
	connect: [
		"https://*.googleapis.com",
		"https://*.google.com",
		"https://*.gstatic.com",
	],
	font: ["https://fonts.gstatic.com"],
	style: ["https://fonts.googleapis.com"],
	frame: ["https://*.google.com"],
};

const WEB_IMAGE_HOSTS = ["https://images.unsplash.com", "https://placehold.co"];

const VERCEL_PREVIEW = {
	script: ["https://vercel.live"],
	connect: ["https://vercel.live", "wss://ws-us3.pusher.com"],
	img: ["https://vercel.live", "https://vercel.com"],
	style: ["https://vercel.live"],
	font: ["https://vercel.live", "https://assets.vercel.com"],
	frame: ["https://vercel.live"],
};

function parseSupabaseOrigin(supabaseUrl: string | undefined): URL {
	let url: URL;
	try {
		url = new URL(supabaseUrl ?? "");
	} catch {
		throw new Error(
			"NEXT_PUBLIC_SUPABASE_URL が未設定か URL の形をしていないため、CSP を組み立てられません",
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(
			"NEXT_PUBLIC_SUPABASE_URL は http か https の URL である必要があります",
		);
	}
	return url;
}

export function buildContentSecurityPolicy(
	options: SecurityHeadersOptions,
): string {
	const supabase = parseSupabaseOrigin(options.supabaseUrl);
	const supabaseOrigin = supabase.origin;
	const supabaseWs = `${supabase.protocol === "https:" ? "wss:" : "ws:"}//${supabase.host}`;
	const pick = <T>(cond: boolean, values: T[]): T[] => (cond ? values : []);
	const isWeb = options.app === "web";
	const isPreview = options.vercelEnv === "preview";
	// Why not 自プロジェクトだけ: DB に別プロジェクトで保存した画像 URL が残っていても表示を壊さないため（#623 レビュー）。
	// 通信先（connect-src）は自プロジェクトに絞ったままにする。
	const storedFileHosts = pick(supabase.protocol === "https:", [
		"https://*.supabase.co",
	]);

	const directives: [string, string[]][] = [
		["default-src", ["'self'"]],
		[
			"script-src",
			[
				"'self'",
				// Why not nonce: nonce を使うには全ページを動的レンダリングにする必要があり、
				// 静的配信と両立しない。外部スクリプトの出どころは許可先の列挙で絞る。
				"'unsafe-inline'",
				...pick(options.isDev, ["'unsafe-eval'"]),
				...pick(isWeb, GOOGLE_MAPS.script),
				...pick(isPreview, VERCEL_PREVIEW.script),
			],
		],
		[
			"style-src",
			[
				"'self'",
				"'unsafe-inline'",
				...pick(isWeb, GOOGLE_MAPS.style),
				...pick(isPreview, VERCEL_PREVIEW.style),
			],
		],
		[
			"img-src",
			[
				"'self'",
				"data:",
				"blob:",
				supabaseOrigin,
				...storedFileHosts,
				...pick(isWeb, [...WEB_IMAGE_HOSTS, ...GOOGLE_MAPS.img]),
				...pick(isPreview, VERCEL_PREVIEW.img),
			],
		],
		["media-src", ["'self'", "blob:", supabaseOrigin, ...storedFileHosts]],
		[
			"font-src",
			[
				"'self'",
				...pick(isWeb, GOOGLE_MAPS.font),
				...pick(isPreview, VERCEL_PREVIEW.font),
			],
		],
		[
			"connect-src",
			[
				"'self'",
				supabaseOrigin,
				supabaseWs,
				...pick(options.isDev, ["ws:"]),
				...pick(isWeb, [...GOOGLE_MAPS.connect, "data:", "blob:"]),
				...pick(isPreview, VERCEL_PREVIEW.connect),
			],
		],
		["worker-src", ["'self'", ...pick(isWeb, ["blob:"])]],
		[
			"frame-src",
			[
				"'self'",
				...pick(isWeb, GOOGLE_MAPS.frame),
				...pick(isPreview, VERCEL_PREVIEW.frame),
			],
		],
		["object-src", ["'none'"]],
		["base-uri", ["'self'"]],
		["form-action", ["'self'"]],
		["frame-ancestors", ["'none'"]],
	];

	// Why not 常に付ける: ローカルの http://127.0.0.1:54421 の画像まで https に書き換えられ、読めなくなる。
	if (supabase.protocol === "https:") {
		directives.push(["upgrade-insecure-requests", []]);
	}

	return directives
		.map(([name, values]) => [name, ...values].join(" "))
		.join("; ");
}

export function buildSecurityHeaders(
	options: SecurityHeadersOptions,
): SecurityHeader[] {
	const geolocation =
		options.app === "web" ? "geolocation=(self)" : "geolocation=()";
	return [
		{
			key: "Content-Security-Policy",
			value: buildContentSecurityPolicy(options),
		},
		{ key: "X-Frame-Options", value: "DENY" },
		{ key: "X-Content-Type-Options", value: "nosniff" },
		{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
		// Why not preload: vercel.app 配下のドメインは自分で preload リストに登録できない。
		{
			key: "Strict-Transport-Security",
			value: "max-age=63072000; includeSubDomains",
		},
		{
			key: "Permissions-Policy",
			value: `${geolocation}, camera=(), microphone=(), payment=(), usb=()`,
		},
	];
}
