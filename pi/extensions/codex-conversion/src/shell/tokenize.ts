const NON_ASCII_WHITESPACE_RE = /\s/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const UNQUOTED_OK_ASCII = new Uint8Array(128);
for (const char of "+-./:@]_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") {
	UNQUOTED_OK_ASCII[char.charCodeAt(0)] = 1;
}

function isWhitespace(code: number, char: string): boolean {
	if (code <= 0x7f) {
		return (
			code === 0x20 ||
			code === 0x09 ||
			code === 0x0a ||
			code === 0x0b ||
			code === 0x0c ||
			code === 0x0d
		);
	}
	return code >= 0xa0 && NON_ASCII_WHITESPACE_RE.test(char);
}

// Shell tokenization is intentionally lightweight: it only needs enough fidelity
// to classify obvious read/list/search commands for compact Codex-style rendering.
export function shellSplit(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | undefined;
	let escaping = false;

	const pushCurrent = () => {
		if (current.length > 0) {
			tokens.push(current);
			current = "";
		}
	};

	for (let index = 0; index < input.length; index++) {
		const char = input[index]!;
		const next = input[index + 1]!;

		if (escaping) {
			current += char;
			escaping = false;
			continue;
		}

		if (char === "\\") {
			if (!quote) {
				escaping = true;
				continue;
			}
			if (quote === '"') {
				if (
					next &&
					(next === "\\" || next === '"' || next === "$" || next === "`")
				) {
					escaping = true;
					continue;
				}
				current += char;
				continue;
			}
		}

		if (quote) {
			if (char === quote) {
				quote = undefined;
			} else {
				current += char;
			}
			continue;
		}

		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}

		if (char === "&" && next === "&") {
			pushCurrent();
			tokens.push("&&");
			index += 1;
			continue;
		}
		if (char === "|" && next === "|") {
			pushCurrent();
			tokens.push("||");
			index += 1;
			continue;
		}
		if (char === "|" || char === ";") {
			pushCurrent();
			tokens.push(char);
			continue;
		}
		if (char === "\r" || char === "\n") {
			pushCurrent();
			if (char === "\r" && next === "\n") index += 1;
			tokens.push(";");
			continue;
		}

		if (isWhitespace(input.charCodeAt(index), char)) {
			pushCurrent();
			continue;
		}

		current += char;
	}

	pushCurrent();
	return tokens;
}

export function shellQuote(token: string): string {
	if (token.length === 0) return "''";
	if (canEmitUnquoted(token)) return token;
	return `'${token.replace(/'/g, `'"'"'`)}'`;
}

function canEmitUnquoted(token: string): boolean {
	for (let index = 0; index < token.length; index++) {
		const code = token.charCodeAt(index);
		if (code >= 128 || UNQUOTED_OK_ASCII[code] !== 1) return false;
	}
	return true;
}

export function joinCommandTokens(tokens: string[]): string {
	return tokens
		.map((token) =>
			token === "&&" || token === "||" || token === "|" || token === ";"
				? token
				: shellQuote(token),
		)
		.join(" ");
}

export function normalizeTokens(tokens: string[]): string[] {
	if (
		tokens.length >= 3 &&
		(tokens[0] === "yes" ||
			tokens[0] === "y" ||
			tokens[0] === "no" ||
			tokens[0] === "n") &&
		tokens[1] === "|"
	) {
		return normalizeTokens(tokens.slice(2));
	}
	const shell = tokens[0]?.replace(/\\/g, "/").split("/").pop();
	if (
		tokens.length === 3 &&
		(shell === "bash" || shell === "zsh" || shell === "sh") &&
		(tokens[1] === "-c" || tokens[1] === "-lc")
	) {
		return normalizeTokens(shellSplit(tokens[2]!));
	}
	return tokens;
}

export function splitOnConnectors(tokens: string[]): string[][] {
	const parts: string[][] = [];
	let current: string[] = [];
	for (const token of tokens) {
		if (token === "&&" || token === "||" || token === "|" || token === ";") {
			if (current.length > 0) {
				parts.push(current);
				current = [];
			}
			continue;
		}
		current.push(token);
	}
	if (current.length > 0) {
		parts.push(current);
	}
	return parts;
}

export function shortDisplayPath(path: string): string {
	const normalized = path.replace(/\\/g, "/").replace(/\/$/, "");
	const parts = normalized
		.split("/")
		.filter(
			(part) =>
				part.length > 0 &&
				part !== "src" &&
				part !== "dist" &&
				part !== "build" &&
				part !== "node_modules",
		);
	return parts[parts.length - 1] ?? normalized;
}

export function joinPaths(base: string, extra: string): string {
	if (isAbsoluteLike(extra)) return extra;
	const left = base.replace(/\\/g, "/").replace(/\/$/, "");
	const right = extra.replace(/\\/g, "/").replace(/^\.\//, "");
	return `${left}/${right}`;
}

export function isAbsoluteLike(path: string): boolean {
	return (
		path.startsWith("/") ||
		WINDOWS_DRIVE_RE.test(path) ||
		path.startsWith("\\\\")
	);
}
