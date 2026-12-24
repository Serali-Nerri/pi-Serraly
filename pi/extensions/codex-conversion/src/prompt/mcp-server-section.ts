import type { AgentMessage } from "@earendil-works/pi-agent-core";

const INTRO = "MCP servers whose tools are not declared to you.";
const PCC_INTRO =
	"MCP servers in exec. Call a server without arguments to list its tools.";
const CODEMODE = " Call the tools of `codemode` servers from codemode scripts.";
const SEARCH = " Load the tools of `tool_search` servers with `tool_search`.";
const KNOWN_INTROS = new Set([
	INTRO,
	INTRO + CODEMODE,
	INTRO + SEARCH,
	INTRO + CODEMODE + SEARCH,
]);
const UNSUPPORTED =
	"Unsupported Pi MCP server summary format; update Codex Conversion or turn it off for this model";
const OPEN = "<mcp_servers>\n";
const CLOSE = "\n</mcp_servers>";
const SERVER_LINE =
	/^- (mcp__[A-Za-z0-9_]+)(?: \((codemode|tool_search)\))?((?:: [\s\S]*)?)$/;
const NAMESPACE_INTRO =
	'Namespaces of tools scripts can call; a namespace is not a tool, api("<namespace>") shows its tools:';
const MCP_NAMESPACE =
	/^- (mcp__[A-Za-z0-9_]+)( \(connecting: its tools are not listed yet; a call to one by name waits for it\))?((?:: .*)?)$/;

/** Use the namespace rows recorded at this turn, never today's pending or registered tools. */
function codemodeServers(section: string) {
	if (!section.startsWith("<codemode>\n") || !section.endsWith("\n</codemode>"))
		return [];
	const lines = section.split("\n");
	const intro = lines.indexOf(NAMESPACE_INTRO);
	if (intro < 0) return [];
	return lines.slice(intro + 1).flatMap((line) => {
		const row = MCP_NAMESPACE.exec(line);
		return row
			? [{ namespace: row[1]!, connecting: !!row[2], summary: row[3]! }]
			: [];
	});
}

/** Configured exposure can put an all-direct admitted server in Pi's summary too. */
export function announcedMcpServers(
	messages: readonly AgentMessage[],
): Set<string> {
	const currentSection = (key: string) => {
		const current = messages.findLast(
			(message) =>
				message.role === "system" &&
				message.sections &&
				key in message.sections,
		);
		const section =
			current?.role === "system" ? current.sections?.[key] : undefined;
		return typeof section === "string" ? section : "";
	};
	const names = new Set(
		codemodeServers(currentSection("codemode")).map((row) => row.namespace),
	);
	for (const line of currentSection("mcp_servers").split("\n")) {
		const namespace = SERVER_LINE.exec(line)?.[1];
		if (namespace) names.add(namespace);
	}
	return names;
}

/** Only native renderer positions are adapted; namespace names and summary suffixes are opaque. */
function adaptSection(
	section: string,
	binding: (namespace: string) => string,
): string {
	if (!section.startsWith(OPEN) || !section.endsWith(CLOSE))
		throw new Error(UNSUPPORTED);
	const [intro, ...lines] = section
		.slice(OPEN.length, -CLOSE.length)
		.split("\n");
	if (!KNOWN_INTROS.has(intro!) || lines.length === 0)
		throw new Error(UNSUPPORTED);
	const adapted = lines.map((line, index) => {
		const header = SERVER_LINE.exec(line);
		if (header && (header[2] || intro === INTRO))
			return `- tools.${binding(header[1]!)}()${header[3]}`;
		const omitted =
			/^(- … [1-9]\d* more servers?)(?:; find their tools with (?:api|searchTools)\(\))?$/.exec(
				line,
			);
		if (omitted && index === lines.length - 1)
			return `${omitted[1]}; list with ALL_TOOLS`;
		throw new Error(UNSUPPORTED);
	});
	return OPEN + [PCC_INTRO, ...adapted].join("\n") + CLOSE;
}

/** Fresh request projection after all preparation, never persisted-message mutation. */
export function projectCodeModeMcpSections(
	messages: AgentMessage[],
	binding?: (namespace: string) => string,
): AgentMessage[] {
	if (!binding) return messages;
	return messages.map((message) => {
		if (message.role !== "system" || !message.sections) return message;
		const { mcp_servers, codemode } = message.sections;
		if (mcp_servers != null && typeof mcp_servers !== "string")
			throw new Error(UNSUPPORTED);
		const servers =
			typeof codemode === "string" ? codemodeServers(codemode) : [];
		if (!mcp_servers && !servers.length) return message;
		const sections = { ...message.sections };
		if (mcp_servers)
			sections["mcp_servers"] = adaptSection(mcp_servers, binding);
		if (servers.length) {
			// Keep Pi's patch key. The exec toolkit already announces non-MCP tools.
			sections["codemode"] = [
				"<codemode>",
				PCC_INTRO,
				...servers.map(
					({ namespace, connecting, summary }) =>
						`- tools.${binding(namespace)}()${connecting ? " (call waits for connection)" : ""}${summary}`,
				),
				"</codemode>",
			].join("\n");
		}
		return { ...message, sections };
	});
}
