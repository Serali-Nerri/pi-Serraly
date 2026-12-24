/** Only models that call exec with JSON see this. Grammar calls send the source alone. */
export const EXEC_CODE_DESCRIPTION = "Raw source, no Markdown fences";

const EXEC_GRAMMAR = String.raw`
start: pragma_source | plain_source
pragma_source: PRAGMA_LINE NEWLINE SOURCE
plain_source: SOURCE

PRAGMA_LINE: /[ \t]*\/\/ @exec:[^\r\n]*/
NEWLINE: /\r?\n/
SOURCE: /[\s\S]+/
`;

export const EXEC_CONSTRAINED_SAMPLING = {
	type: "grammar",
	variants: { openai_lark: EXEC_GRAMMAR },
} as const;

type ExecCall = {
	type: "toolCall";
	name: string;
	arguments: Record<string, unknown>;
	argumentsError?: string;
};

/** Pi keeps arguments it could not parse only as text, after this line. */
const RECEIVED = "\n\nReceived arguments:\n";

function unparsed({ argumentsError }: ExecCall): string | undefined {
	const start = argumentsError?.indexOf(RECEIVED) ?? -1;
	return start < 0 ? undefined : argumentsError?.slice(start + RECEIVED.length);
}

/** Finds the source of a call that named it `input` or sent it without JSON around it. */
function recoverSource(call: ExecCall): ExecCall | undefined {
	const { input, ...others } = call.arguments;
	if (typeof input === "string")
		return { ...call, arguments: { ...others, code: input } };
	const sent = unparsed(call);
	// Broken JSON is not source. Let it fail so the model sends it again.
	if (!sent?.trim() || /^\s*[{["]/.test(sent)) return undefined;
	const { argumentsError: _, ...rest } = call;
	return { ...rest, arguments: { code: sent } };
}

function fixCalls<Block extends { type: string }>(
	content: readonly Block[],
	fix: (call: ExecCall) => ExecCall | undefined,
): Block[] | undefined {
	let changed = false;
	const fixed = content.map((block) => {
		const call = block as unknown as ExecCall;
		if (call.type !== "toolCall" || call.name !== "exec") return block;
		if (typeof call.arguments["code"] === "string") return block;
		const next = fix(call);
		if (!next) return block;
		changed = true;
		return next as unknown as Block;
	});
	return changed ? fixed : undefined;
}

/** For a new reply, before its calls run. Undefined when nothing changed. */
export function recoverExecCalls<Block extends { type: string }>(
	content: readonly Block[],
): Block[] | undefined {
	return fixCalls(content, recoverSource);
}

/**
 * For history, before a request. Pi throws on every request when a model takes
 * exec as plain source and an earlier call has no `code`, even one that failed.
 */
export function replayableExecCalls<Block extends { type: string }>(
	content: readonly Block[],
): Block[] | undefined {
	return fixCalls(
		content,
		(call) =>
			recoverSource(call) ?? {
				...call,
				arguments: {
					...call.arguments,
					code: unparsed(call) ?? JSON.stringify(call.arguments),
				},
			},
	);
}
