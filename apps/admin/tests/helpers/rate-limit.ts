import { createClient } from "@supabase/supabase-js";

function adminClient() {
	const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
	if (!url || !key) {
		throw new Error(
			"NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、回数制限のカウンタを消せません",
		);
	}
	return createClient(url, key, {
		auth: { autoRefreshToken: false, persistSession: false },
	});
}

// Why not テストごとに必要な key だけ消す: ローカルで E2E を繰り返すと、同じ IP（localhost）からの
// 申し込みや失敗が前回の実行分まで残り、上限に当たって無関係な spec が落ちる。
export async function clearRateLimits(): Promise<void> {
	// Why not 接続先を見ずに消す: 全行を消すので、誤って共有の dev / Preview の DB を向いていると本物のカウンタまで消える。
	const { hostname } = new URL(
		process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://unset",
	);
	if (hostname !== "127.0.0.1" && hostname !== "localhost") {
		throw new Error(
			`回数制限のカウンタはローカルの Supabase でだけ消せます（接続先: ${hostname}）`,
		);
	}
	const { error } = await adminClient()
		.from("admin_auth_rate_limits")
		.delete()
		.neq("key", "");
	if (error) {
		throw new Error(`回数制限のカウンタを消せませんでした: ${error.message}`);
	}
}

export async function deleteRegisteredBars(prefix: string): Promise<void> {
	const client = adminClient();
	const { data } = await client
		.from("admin_users")
		.select("id, bar_id")
		.like("bar_manage_id", `${prefix}%`);
	const barIds = (data ?? []).map((u) => u.bar_id).filter(Boolean);
	await client.from("admin_users").delete().like("bar_manage_id", `${prefix}%`);
	if (barIds.length > 0) {
		await client.from("bars").delete().in("id", barIds);
	}
}

export async function adminUserExists(barManageId: string): Promise<boolean> {
	const { data } = await adminClient()
		.from("admin_users")
		.select("id")
		.eq("bar_manage_id", barManageId)
		.maybeSingle();
	return data !== null;
}
