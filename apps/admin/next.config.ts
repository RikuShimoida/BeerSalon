import { buildSecurityHeaders } from "@beersalon/shared";
import type { NextConfig } from "next";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseHost = supabaseUrl ? new URL(supabaseUrl).hostname : undefined;

const nextConfig: NextConfig = {
	// Why not middleware / vercel.json で付ける: middleware は分岐ごとに応答を返すので付け漏れやすく、
	// vercel.json はローカルと CI の E2E で効かず検証できない。
	async headers() {
		return [
			{
				source: "/(.*)",
				headers: buildSecurityHeaders({
					app: "admin",
					supabaseUrl,
					isDev: process.env.NODE_ENV === "development",
					vercelEnv: process.env.VERCEL_ENV,
				}),
			},
		];
	},
	images: {
		remotePatterns: [
			{
				protocol: "http",
				hostname: "127.0.0.1",
				port: "54421",
			},
			// Why not **.supabase.co: 他の Supabase プロジェクトの画像まで自分のオリジンから配信できてしまう。
			...(supabaseHost?.endsWith(".supabase.co")
				? [{ protocol: "https" as const, hostname: supabaseHost }]
				: []),
		],
		unoptimized: process.env.NODE_ENV === "development",
	},
};

export default nextConfig;
