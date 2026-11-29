import { describe, expect, it } from "vitest";
import { resolveSafeNextPath } from "./safe-redirect";

const FALLBACK = "/signup/profile";

describe("resolveSafeNextPath", () => {
	describe("同じオリジンの / 始まりのパスは、そのまま返す", () => {
		it.each([
			"/",
			"/password/reset",
			"/signup/profile",
			"/foo?x=1#a",
		])("%s", (next) => {
			expect(resolveSafeNextPath(next, FALLBACK)).toBe(next);
		});
	});

	describe("外へ出られる値・パスでない値は、fallback を返す", () => {
		it.each([
			["絶対URL", "https://evil.example"],
			["スキームだけの URL", "http:evil.example"],
			["プロトコル相対", "//evil.example"],
			["スラッシュとバックスラッシュ", "/\\evil.example"],
			["バックスラッシュ2つ", "\\\\evil.example"],
			["エンコードしたバックスラッシュ", "/%5Cevil.example"],
			["エンコードしたスラッシュでプロトコル相対", "/%2Fevil.example"],
			["javascript スキーム", "javascript:alert(1)"],
			["/ で始まらない相対パス", "evil.example"],
			["改行を含む", "/foo\nbar"],
			["タブを含む", "/\t/evil.example"],
			["壊れたパーセントエンコード", "/%E0%A4%A"],
			["空文字", ""],
		])("%s（%s）", (_label, next) => {
			expect(resolveSafeNextPath(next, FALLBACK)).toBe(FALLBACK);
		});

		it("null", () => {
			expect(resolveSafeNextPath(null, FALLBACK)).toBe(FALLBACK);
		});
	});
});
