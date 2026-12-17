import { codeModeGlobalName } from "./tool-identity.ts";
import type { CodeModeToolDefinition } from "./types.js";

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

// Share formatting across runtimes without changing returned objects.
export const commandOutputFormatterSource =
	'(value,plain)=>{const metadata=Object.fromEntries(Object.entries(value).filter(([key])=>key!=="output"&&key!=="chunk_id"&&key!=="wall_time_seconds"&&(key!=="original_token_count"||value.truncated)));const keys=Object.keys(metadata);if(plain&&keys.length===1&&metadata.exit_code===0){return value.output||\'{"exit_code":0}\';}const projected=plain?metadata:{output:value.output,...metadata};let text;try{text=JSON.stringify(projected);}catch{text=String(projected);}return plain?text+"\\nOutput:\\n"+value.output:text;}';

const COMMAND_OUTPUT_PREFIX = `(()=>{const registry=globalThis.tools;const emit=globalThis.text;const results=new WeakMap();const format=${commandOutputFormatterSource};for(const [name,plain] of `;
const COMMAND_OUTPUT_SUFFIX =
	'){const invoke=registry[name];registry[name]=async(...args)=>{const value=await invoke.apply(registry,args);if(value!==null&&typeof value==="object")results.set(value,plain);return value;};}globalThis.text=(value)=>emit(results.has(value)&&typeof value.output==="string"?format(value,results.get(value)):value);})();';

export function withCommandOutput(
	source: string,
	tools: CodeModeToolDefinition[],
): string {
	const hints: [string, boolean][] = [];
	for (let i = 0; i < tools.length; i++) {
		const tool = tools[i]!;
		if ("textOutput" in tool && tool.textOutput !== undefined) {
			hints.push([
				codeModeGlobalName(tool.name),
				tool.textOutput === "plain-command",
			]);
		}
	}
	if (hints.length === 0) return source;
	// Keep the injected prefix on one line so cell line numbers do not shift.
	return `${COMMAND_OUTPUT_PREFIX}${JSON.stringify(hints)}${COMMAND_OUTPUT_SUFFIX}${source}`;
}
