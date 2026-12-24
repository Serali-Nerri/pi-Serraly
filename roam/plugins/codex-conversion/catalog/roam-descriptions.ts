import { isStockTool } from "./roam-scaffold.ts";

const descriptions = new Map<string, string>([
	[
		"handoff",
		"Direct call only on explicit handoff request from user. Never initiate, even for length (compaction handles it). After round: same conversation, transcript intact, fresh context starting with your text alone. Include goal, state, decisions, open items, files",
	],
	[
		"read",
		"Text or image attachment (jpg/png/gif/webp/bmp). Text cap: first of 2,000 lines/50 KB. Page via offset/limit until complete as needed",
	],
	["write", "Create or overwrite file, adding missing parents"],
	[
		"edit",
		"One file, one or more replacements. Each oldText: exact, unique match against original. No overlaps. Merge nearby/same-block edits. Don’t bridge distant edits with unchanged spans",
	],
	[
		"bash",
		"Shell command in cwd via Bash. Combined stdout/stderr tail: 2,000 lines or 50 KB, whichever smaller. Truncated→full output in temp file",
	],
	[
		"codemode",
		'Raw async JS body only (no JSON/fences). Sandbox: no Node/browser/fetch/timers. Files/commands/network via await tools.NAME(args) (offered + codemode namespaces). JSON or untyped text. Failure rejects or typed fields report it: check. Filter inside, return or text() results. Before first use: return await api(...) for namespace signatures (names if large), tool names→full docs, search {query,namespace?}. Batch lookups. …=cut. console.log(), image(dataUrlOrImageBlock), exit(), persistent store(key,value)/load(key). Optional first line: // @options: {"max_output_tokens":10000,"timeout_ms":60000}',
	],
]);

// The fingerprint covers the entire declaration, including nested schemas.
// Keep unknown tools and the transcript's original declarations untouched.
type StockSchema = {
	description?: string;
	properties?: Record<string, StockSchema>;
	items?: StockSchema;
};

const argumentDescriptions = new Map<string, string>([
	["path", "Relative or absolute path"],
	["offset", "First line, 1-based"],
	["limit", "Line cap"],
	["timeout", "Seconds. Default: no timeout"],
]);

function tailorArguments(schema: StockSchema) {
	for (const [name, field] of Object.entries(schema.properties ?? {})) {
		const description = argumentDescriptions.get(name);
		if (description) field.description = description;
		else delete field.description;
		if (field.items) tailorArguments(field.items);
	}
}

export function tailorDescription<
	T extends { name: string; parameters: object },
>(tool: T): T {
	const description = descriptions.get(tool.name);
	if (description === undefined || !isStockTool(tool)) return tool;
	const parameters = structuredClone(tool.parameters);
	tailorArguments(parameters);
	return { ...tool, parameters, description };
}
