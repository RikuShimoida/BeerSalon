import { buildSecurityHeaders } from "@beersalon/shared";
import type { NextConfig } from "next";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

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
			// Why not 自プロジェクトのホストだけ: DB に別プロジェクトで保存した画像 URL が残っていると表示が壊れるため（#623 レビュー）。
			{
				protocol: "https",
				hostname: "**.supabase.co",
			},
		],
		unoptimized: process.env.NODE_ENV === "development",
	},
};

export default nextConfig;
