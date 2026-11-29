const BASE_ORIGIN = "http://same-origin.invalid";

// biome-ignore lint/suspicious/noControlCharactersInRegex: 改行・タブなどの制御文字を拒否するため
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function looksLikeSameOriginPath(path: string): boolean {
	return (
		path.startsWith("/") &&
		!path.startsWith("//") &&
		!path.includes("\\") &&
		!CONTROL_CHARS.test(path)
	);
}

export function resolveSafeNextPath(
	next: string | null,
	fallback: string,
): string {
	if (!next) return fallback;

	let decoded: string;
	try {
		decoded = decodeURIComponent(next);
	} catch {
		return fallback;
	}

	// Why not 文字列の検査だけ / new URL のオリジン比較だけ: ブラウザは `\` を `/` とみなし、
	// エンコードされた値もデコード後に解釈され得るため、生の値とデコード後の両方を形で弾いたうえで、
	// 実行環境の URL 解釈にも外部オリジンにならないことを二重に確かめる。
	if (!looksLikeSameOriginPath(next) || !looksLikeSameOriginPath(decoded)) {
		return fallback;
	}
	if (new URL(next, BASE_ORIGIN).origin !== BASE_ORIGIN) {
		return fallback;
	}

	return next;
}
