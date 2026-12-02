import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";

function adminClient() {
	const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
	if (!url || !key) {
		throw new Error(
			"NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、E2E 用のアカウントを作れません",
		);
	}
	return createClient(url, key, {
		auth: { autoRefreshToken: false, persistSession: false },
	});
}

export type SessionTestAccount = {
	barId: number;
	adminUserId: string;
	barManageId: string;
	password: string;
};

// Why not seed の共有アカウントを使う: パスワード変更や無効化でセッションを切るので、
// 並列に走るほかの spec が巻き添えでログアウトされる。テストごとに専用の店舗とオーナーを作って消す。
export async function createSessionTestAccount(): Promise<SessionTestAccount> {
	const client = adminClient();
	const suffix = randomUUID().slice(0, 8);
	const password = `Pw-${randomBytes(8).toString("hex")}`;

	const { data: bar, error: barError } = await client
		.from("bars")
		.insert({
			name: `E2E セッション確認 ${suffix}`,
			prefecture: "静岡県",
			city: "静岡市",
			address_line1: "1-1-1",
			is_active: true,
		})
		.select("id")
		.single();
	if (barError || !bar) {
		throw new Error(`E2E 用の店舗を作れませんでした: ${barError?.message}`);
	}

	const barManageId = `e2e-session-${suffix}`;
	const { data: user, error: userError } = await client
		.from("admin_users")
		.insert({
			bar_manage_id: barManageId,
			password_hash: bcrypt.hashSync(password, 10),
			name: "E2E セッション確認",
			role: "bar_owner",
			bar_id: bar.id,
			is_active: true,
		})
		.select("id")
		.single();
	if (userError || !user) {
		throw new Error(
			`E2E 用のオーナーを作れませんでした: ${userError?.message}`,
		);
	}

	return { barId: bar.id, adminUserId: user.id, barManageId, password };
}

export async function deleteSessionTestAccount(
	account: SessionTestAccount | undefined,
): Promise<void> {
	if (!account) return;
	const client = adminClient();
	await client.from("admin_users").delete().eq("id", account.adminUserId);
	await client.from("bars").delete().eq("id", account.barId);
}

export async function deactivateAdminUser(adminUserId: string): Promise<void> {
	const { error } = await adminClient()
		.from("admin_users")
		.update({ is_active: false })
		.eq("id", adminUserId);
	if (error) throw new Error(`無効化できませんでした: ${error.message}`);
}

export async function issueResetToken(adminUserId: string): Promise<string> {
	const token = randomBytes(32).toString("hex");
	const { error } = await adminClient()
		.from("admin_password_reset_tokens")
		.insert({
			admin_user_id: adminUserId,
			token_hash: createHash("sha256").update(token).digest("hex"),
			expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		});
	if (error)
		throw new Error(`再設定トークンを作れませんでした: ${error.message}`);
	return token;
}
