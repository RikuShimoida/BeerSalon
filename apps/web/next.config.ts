import { buildSecurityHeaders } from "@beersalon/shared";
import type { NextConfig } from "next";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseHost = supabaseUrl ? new URL(supabaseUrl).hostname : undefined;

const nextConfig: NextConfig = {
	// Why not トップレベル serverActions: next@16 の NextConfig 型では serverActions は experimental 配下にあり、
	// トップレベルに置くと型エラー(TS2353)になる。アプリ側の画像バリデーション(5MB)とフレームワーク制限を揃える。
	experimental: {
		serverActions: {
			bodySizeLimit: "5mb",
		},
	},
	// Why not middleware / vercel.json で付ける: middleware は分岐ごとに応答を返すので付け漏れやすく、
	// vercel.json はローカルと CI の E2E で効かず検証できない。
	async headers() {
		return [
			{
				source: "/(.*)",
				headers: buildSecurityHeaders({
					app: "web",
					supabaseUrl,
					isDev: process.env.NODE_ENV === "development",
					vercelEnv: process.env.VERCEL_ENV,
				}),
			},
		];
	},
	images: {
		remotePatterns: [
			// Why not **.supabase.co: 他の Supabase プロジェクトの画像まで自分のオリジンから配信できてしまう。
			...(supabaseHost?.endsWith(".supabase.co")
				? [{ protocol: "https" as const, hostname: supabaseHost }]
				: []),
			{
				protocol: "http",
				hostname: "127.0.0.1",
				port: "54421",
			},
			{
				protocol: "https",
				hostname: "images.unsplash.com",
			},
			{
				protocol: "https",
				hostname: "placehold.co",
			},
		],
		unoptimized: process.env.NODE_ENV === "development",
	},
};

export default nextConfig;
