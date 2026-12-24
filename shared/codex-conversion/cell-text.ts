import { inspect } from "node:util";
import { printable, visibleJson, visibleText } from "./psychoscript-runtime.ts";

export function formatCommandOutput(
	value: Record<string, unknown>,
	plain: boolean,
): string {
	const metadata: Record<string, unknown> = {};
	let metadataCount = 0;
	for (const key in value) {
		if (!Object.hasOwn(value, key)) continue;
		if (
			key === "output" ||
			key === "chunk_id" ||
			key === "wall_time_seconds" ||
			(key === "original_token_count" && !value["truncated"])
		)
			continue;
		metadata[key] = value[key];
		metadataCount++;
	}
	const output = typeof value["output"] === "string" ? value["output"] : "";
	if (plain && metadataCount === 1 && metadata["exit_code"] === 0) {
		return output || '{"exit_code":0}';
	}
	const projected = plain ? metadata : { output: value["output"], ...metadata };
	let text: string;
	try {
		text = JSON.stringify(projected);
	} catch {
		text = String(projected);
	}
	return plain ? `${text}\nOutput:\n${output}` : text;
}

const MAX_COMMAND_OUTPUT_HINTS = 64;

// Values cross Psychoscript by copy. Remember only actual command results.
export function rememberCommandOutput(
	commandOutputs: Map<string, boolean>,
	value: unknown,
	plain: boolean,
) {
	if (value === null || typeof value !== "object") return;
	const key = commandOutputKey(value as Record<string, unknown>);
	if (key === undefined) return;
	if (commandOutputs.size >= MAX_COMMAND_OUTPUT_HINTS) {
		const oldest = commandOutputs.keys().next().value;
		if (oldest !== undefined) commandOutputs.delete(oldest);
	}
	commandOutputs.set(key, plain);
}

function commandOutputKey(value: Record<string, unknown>): string | undefined {
	if (typeof value["output"] !== "string") return undefined;
	if (
		!(
			"exit_code" in value ||
			"session_id" in value ||
			"wall_time_seconds" in value ||
			"chunk_id" in value
		)
	) {
		return undefined;
	}
	return `${value["output"]}\0${String(value["exit_code"] ?? "")}\0${String(value["session_id"] ?? "")}\0${String(value["chunk_id"] ?? "")}`;
}

export function formatCellTextValue(
	value: unknown,
	commandOutputs: Map<string, boolean>,
): string {
	if (typeof value === "string") return visibleText(value);
	if (value !== null && typeof value === "object") {
		if (commandOutputs.size > 0 && !Array.isArray(value)) {
			const key = commandOutputKey(value as Record<string, unknown>);
			const plain = key !== undefined ? commandOutputs.get(key) : undefined;
			if (plain !== undefined) {
				return visibleText(
					formatCommandOutput(value as Record<string, unknown>, plain),
				);
			}
		}
		try {
			const encoded = visibleJson(value);
			if (encoded !== undefined) return visibleText(encoded);
		} catch {
			// Fall back to util.inspect below.
		}
	}
	if (value === undefined) return "undefined";
	if (
		typeof value === "number" ||
		typeof value === "boolean" ||
		typeof value === "bigint" ||
		value === null
	) {
		return String(value);
	}
	return visibleText(
		inspect(printable(value), {
			depth: 4,
			maxArrayLength: 50,
			breakLength: Infinity,
		}),
	);
}
