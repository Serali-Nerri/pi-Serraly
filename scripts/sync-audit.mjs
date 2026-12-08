import { lstatSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packages, requireNode, root } from "./lib/workspace.mjs";

const usage = "Usage: node scripts/sync-audit.mjs [--json | --help]";
const maintenanceByName = {
	"pi-codex-conversion": "跟踪上游",
	"pi-agent-comms": "跟踪上游",
	"pi-shepherdr": "跟踪上游",
	"pi-pstack": "跟踪上游",
	"pi-auto-trees": "自有分叉",
	"pi-suggestions": "自有分叉",
	"pi-codex-imagegen": "自有分叉",
	"pi-ui": "本地原创",
	"pi-session-recap": "本地原创",
	"pi-schedule": "本地原创",
	"pi-extensions": "本地原创",
};

const blankLine = /^[ \t]*$/;
const quoteMarker = /^ {0,3}>/;
const fenceMarker = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const bulletMarker = /^( {0,3})([-*+])(?:([ \t]+)(.*)|[ \t]*)$/;
const orderedMarker = /^( {0,3})(\d{1,9}[.)])(?:([ \t]+)(.*)|[ \t]*)$/;
const htmlCommentEnd = /-->/;
const htmlBlocks = [
	[
		/^ {0,3}<(?:pre|script|style|textarea)(?:[\s>]|$)/i,
		/<\/(?:pre|script|style|textarea)>/i,
	],
	[/^ {0,3}<!--/, htmlCommentEnd],
	[/^ {0,3}<\?/, /\?>/],
	[/^ {0,3}<![A-Za-z]/, />/],
	[/^ {0,3}<!\[CDATA\[/, /\]\]>/],
	[
		/^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s>]|\/?>|$)/i,
		blankLine,
	],
];

function expandIndent(line, column) {
	return line.replace(/^ *\t[ \t]*/, (indent) => {
		let end = column;
		for (const char of indent) end += char === "\t" ? 4 - (end % 4) : 1;
		return " ".repeat(end - column);
	});
}

function scanHtmlCommentLine(line, inComment) {
	let hasVisible = false;
	let open = inComment;
	for (let i = 0; i < line.length;) {
		if (open) {
			const end = line.indexOf("-->", i);
			if (end === -1) return { hasVisible, open: true };
			i = end + 3;
			open = false;
		} else if (line.startsWith("<!-->", i)) {
			i += 5;
		} else if (line.startsWith("<!--->", i)) {
			i += 6;
		} else if (line.startsWith("<!--", i)) {
			i += 4;
			open = true;
		} else {
			const next = line.indexOf("<!--", i);
			const slice = next === -1 ? line.slice(i) : line.slice(i, next);
			if (slice.trim()) hasVisible = true;
			if (next === -1) return { hasVisible, open: false };
			i = next;
		}
	}
	return { hasVisible, open };
}

function visibleInlineText(text) {
	const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
	const backticks = /`+/g;
	const unmatchedBackticks = new Set();
	let nextCommentClose = text.indexOf("-->");
	let visible = "";
	for (let i = 0; i < text.length;) {
		if (text[i] === "\\" && punctuation.test(text[i + 1] ?? "")) {
			visible += text[i + 1];
			i += 2;
		} else if (text[i] === "`") {
			backticks.lastIndex = i;
			const length = backticks.exec(text)[0].length;
			const start = i + length;
			let close = null;
			if (!unmatchedBackticks.has(length)) {
				close = backticks.exec(text);
				while (close && close[0].length !== length)
					close = backticks.exec(text);
				if (!close) unmatchedBackticks.add(length);
			}
			visible += close ? text.slice(start, close.index) : text.slice(i, start);
			i = close ? backticks.lastIndex : start;
		} else if (text.startsWith("<!-->", i)) {
			i += 5;
		} else if (text.startsWith("<!--->", i)) {
			i += 6;
		} else if (text.startsWith("<!--", i)) {
			if (nextCommentClose !== -1 && nextCommentClose < i + 4) {
				nextCommentClose = text.indexOf("-->", i + 4);
			}
			if (nextCommentClose === -1) {
				visible += "<!--";
				i += 4;
			} else {
				i = nextCommentClose + 3;
			}
		} else {
			visible += text[i++];
		}
	}
	return visible;
}

function openingBlock(line, inParagraph) {
	if (blankLine.test(line)) return { type: "break" };
	const quote = quoteMarker.exec(line);
	if (quote) return { type: "blockquote", width: quote[0].length };
	const fence = fenceMarker.exec(line);
	if (fence && (fence[1][0] === "~" || !fence[2].includes("`")))
		return { type: "fence", marker: fence[1] };
	const html = htmlBlocks.find(([open]) => open.test(line));
	if (html) return { type: "html", end: html[1] };
	const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line);
	if (heading) {
		const [, level, content = ""] = heading;
		const text = content.replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
		return { type: "heading", heading: `${level} ${text}`, text };
	}
	if (
		(inParagraph && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) ||
		/^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line)
	)
		return { type: "break" };

	const list = bulletMarker.exec(line) ?? orderedMarker.exec(line);
	if (!list) return;
	const [, leading, marker, , rest = ""] = list;
	if (
		inParagraph &&
		(blankLine.test(rest) ||
			(marker.length > 1 && Number.parseInt(marker, 10) !== 1))
	)
		return;
	return { type: "listItem", width: leading.length + marker.length, marker };
}

// Retain only audit-relevant events. The open leaf belongs to the innermost container.
function scanMarkdown(markdown) {
	const events = [];
	const containers = [];
	let fence;
	let htmlBlock;
	let inParagraph = false;

	function appendParagraph(line) {
		const item = containers.at(-1);
		if (item?.type === "listItem") item.paragraphLines.push(line);
		inParagraph = true;
	}

	function finishParagraph() {
		if (!inParagraph) return;
		const item = containers.at(-1);
		if (item?.type === "listItem") {
			item.hasVisibleText ||= Boolean(
				visibleInlineText(item.paragraphLines.join("\n")).trim(),
			);
			item.paragraphLines.length = 0;
		}
		inParagraph = false;
	}

	const rawLines = markdown.split(/\r\n?|\n/);
	for (let lineNumber = 0; lineNumber < rawLines.length; lineNumber++) {
		const raw = rawLines[lineNumber];
		let column = 0;
		let line = expandIndent(raw, column);
		function consume(width) {
			column += width;
			line = expandIndent(line.slice(width), column);
		}
		function consumeQuote(width) {
			consume(width);
			if (line.startsWith(" ")) consume(1);
		}

		let matched = 0;
		for (; matched < containers.length; matched++) {
			const container = containers[matched];
			if (container.type === "blockquote") {
				const quote = quoteMarker.exec(line);
				if (!quote) break;
				consumeQuote(quote[0].length);
			} else if (blankLine.test(line)) {
				if (container.justOpenedEmpty) break;
			} else {
				if (!line.startsWith(" ".repeat(container.indent))) break;
				consume(container.indent);
				container.justOpenedEmpty = false;
			}
		}
		if (matched < containers.length) {
			// Only paragraph text can continue after a missing container prefix.
			if (inParagraph && !openingBlock(line, false)) {
				appendParagraph(line);
				continue;
			}
			finishParagraph();
			containers.length = matched;
			fence = undefined;
			htmlBlock = undefined;
		}

		for (;;) {
			if (fence) {
				const close = fenceMarker.exec(line);
				if (
					close &&
					close[1][0] === fence[0] &&
					close[1].length >= fence.length &&
					blankLine.test(close[2])
				)
					fence = undefined;
				break;
			}
			const block = htmlBlock ? undefined : openingBlock(line, inParagraph);
			const htmlEnd =
				htmlBlock ?? (block?.type === "html" ? block.end : undefined);
			if (htmlEnd) {
				finishParagraph();
				if (htmlEnd === htmlCommentEnd) {
					const result = scanHtmlCommentLine(
						line,
						htmlBlock === htmlCommentEnd,
					);
					htmlBlock = result.open ? htmlCommentEnd : undefined;
					const item = containers.at(-1);
					if (result.hasVisible && item?.type === "listItem")
						item.hasVisibleText = true;
				} else {
					htmlBlock = htmlEnd.test(line) ? undefined : htmlEnd;
				}
				break;
			}
			if (!block) {
				if (!inParagraph && line.startsWith("    ")) break;
				if (!containers.length && /^ {0,3}\|/.test(line))
					events.push({ type: "tableLine", line: line.trim(), lineNumber });
				appendParagraph(line);
				break;
			}

			finishParagraph();
			if (block.type === "blockquote") {
				consumeQuote(block.width);
				containers.push({ type: "blockquote" });
				continue;
			}
			if (block.type === "listItem") {
				consume(block.width);
				const empty = blankLine.test(line);
				const spaces = /^ */.exec(line)[0].length;
				const padding = empty || spaces >= 5 ? 1 : spaces;
				consume(padding);
				const item = {
					type: "listItem",
					indent: block.width + padding,
					depth:
						1 +
						(containers.findLast(({ type }) => type === "listItem")?.depth ??
							0),
					inBlockquote: containers.some(({ type }) => type === "blockquote"),
					justOpenedEmpty: empty,
					hasVisibleText: false,
					paragraphLines: [],
					firstLineRest: line,
					marker: block.marker,
				};
				events.push(item);
				containers.push(item);
				continue;
			}
			if (block.type === "fence") fence = block.marker;
			if (block.type === "heading") {
				const item = containers.at(-1);
				if (!item) events.push(block);
				else if (item.type === "listItem")
					item.hasVisibleText ||= Boolean(visibleInlineText(block.text).trim());
			}
			break;
		}
	}
	finishParagraph();
	return events;
}

function upstreamSection(events, heading) {
	const matches = (event) =>
		event.type === "heading" && event.heading === heading;
	const start = events.findIndex(matches);
	if (start === -1 || start !== events.findLastIndex(matches))
		throw new Error(`UPSTREAM.md: expected one ${heading} section`);
	const end = events.findIndex(
		(event, index) => index > start && event.type === "heading",
	);
	return events.slice(start + 1, end === -1 ? events.length : end);
}

function tableCells(line) {
	return line
		.replace(/^\||\|$/g, "")
		.split("|")
		.map((cell) => cell.trim());
}

function auditedRows(events, heading, expectedVersions) {
	const label = `UPSTREAM.md (${heading})`;
	const rows = new Map();
	const runs = [];
	let current = [];
	for (const event of upstreamSection(events, heading)) {
		if (event.type !== "tableLine") {
			if (current.length) runs.push(current);
			current = [];
			continue;
		}
		const prev = current.at(-1);
		if (prev && event.lineNumber !== prev.lineNumber + 1) {
			runs.push(current);
			current = [];
		}
		current.push(event);
	}
	if (current.length) runs.push(current);
	const tables = runs.filter((run) => {
		if (run.length < 2) return false;
		const header = tableCells(run[0].line);
		const delimiter = tableCells(run[1].line);
		return (
			delimiter.length >= 1 &&
			header.length === delimiter.length &&
			delimiter.every((cell) => /^:?-+:?$/.test(cell))
		);
	});
	if (tables.length !== 1)
		throw new Error(`${label}: expected one Markdown table`);
	for (const { line } of tables[0].slice(2)) {
		const [nameCell = "", versionCell, maintenance, sourceCell] =
			tableCells(line);
		const name = nameCell.replace(/^`|`$/g, "");
		const version = versionCell?.split(/[;；(（]/, 1)[0].trim();
		if (!expectedVersions.has(name))
			throw new Error(`${label}: unexpected package ${name}`);
		if (rows.has(name)) throw new Error(`${label}: duplicate package ${name}`);
		const expected = expectedVersions.get(name);
		if (
			version !== expected ||
			!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)
		)
			throw new Error(
				`${label}: ${name} is documented as ${version}; expected the exact manifest version (${expected})`,
			);
		rows.set(name, { name, version, maintenance, sourceCell });
	}
	for (const name of expectedVersions.keys()) {
		if (!rows.has(name)) throw new Error(`${label}: missing package ${name}`);
	}
	return [...rows.values()];
}

function sourceName(sourceCell) {
	return sourceCell?.split(/[;；]/, 1)[0].trim();
}

function countLocalChanges(changelog) {
	return scanMarkdown(changelog).filter(
		(event) =>
			event.type === "listItem" && !event.inBlockquote && event.hasVisibleText,
	).length;
}

export async function auditSync({ rootDir = root } = {}) {
	requireNode();
	const [upstream, manifestText, workspaces, lockfile] = await Promise.all([
		readFile(join(rootDir, "UPSTREAM.md"), "utf8"),
		readFile(join(rootDir, "package.json"), "utf8"),
		packages(rootDir),
		stat(join(rootDir, "bun.lock")),
	]);
	if (!lockfile.isFile()) throw new Error("bun.lock must be a file");
	const manifest = JSON.parse(manifestText);
	if (
		!Array.isArray(manifest.workspaces) ||
		manifest.workspaces.length !== 1 ||
		manifest.workspaces[0] !== "packages/*"
	)
		throw new Error('package.json: expected workspaces ["packages/*"]');
	const byName = new Map(workspaces.map((pkg) => [pkg.name, pkg]));
	for (const name of Object.keys(maintenanceByName)) {
		if (!byName.has(name)) throw new Error(`Missing workspace package ${name}`);
	}

	const events = scanMarkdown(upstream);
	const workspaceRows = auditedRows(
		events,
		"## 工作区包",
		new Map(workspaces.map(({ name, manifest }) => [name, manifest.version])),
	);
	const referencedSources = new Set(
		workspaceRows
			.filter(
				({ maintenance }) =>
					maintenance === "跟踪上游" || maintenance === "自有分叉",
			)
			.map(({ sourceCell }) => sourceName(sourceCell)),
	);
	const baselines = new Map();
	const pinOwners = new Map();
	for (const item of upstreamSection(events, "### 源码基线")) {
		if (
			item.type !== "listItem" ||
			item.depth !== 1 ||
			item.inBlockquote ||
			item.marker !== "-"
		)
			continue;
		const entry = /^\*\*([^*]+)\*\*(.*)$/.exec(item.firstLineRest);
		if (!entry) continue;
		const [, source, definition] = entry;
		if (
			!referencedSources.has(source) &&
			!definition.includes(" @ `") &&
			!/https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/tree\//.test(definition)
		)
			continue;
		const match =
			/^[：:]\s*\[([\w.-]+\/[\w.-]+) @ `([0-9a-fA-F]{40})`\]\(https:\/\/github\.com\/\1\/tree\/\2(?:\/[^\s)#?]*)?\)/.exec(
				definition,
			);
		if (!match)
			throw new Error(
				`UPSTREAM.md: ${source} requires a GitHub tree link matching its displayed repository and 40-hex commit`,
			);
		const [, repository, commit] = match;
		if (baselines.has(source))
			throw new Error(`UPSTREAM.md: duplicate source baseline ${source}`);
		const pin = `${repository} @ ${commit}`;
		const pinKey = pin.toLowerCase();
		if (pinOwners.has(pinKey))
			throw new Error(
				`UPSTREAM.md: ${source} and ${pinOwners.get(pinKey)} share source pin ${pin}`,
			);
		pinOwners.set(pinKey, source);
		baselines.set(source, { source, repository, commit });
	}

	const workspacePackages = [];
	for (const { name, version, maintenance, sourceCell } of workspaceRows) {
		const pkg = byName.get(name);
		if (pkg.manifest.name?.split("/").at(-1) !== name)
			throw new Error(
				`packages/${name}/package.json: name does not match ${name}`,
			);
		if (
			!Object.hasOwn(maintenanceByName, name) ||
			maintenance !== maintenanceByName[name]
		)
			throw new Error(
				`UPSTREAM.md: unexpected maintenance category for ${name}: ${maintenance}`,
			);

		const path = `packages/${name}/CHANGELOG.local.md`;
		const changelogPath = join(pkg.directory, "CHANGELOG.local.md");
		const entry = lstatSync(changelogPath, { throwIfNoEntry: false });
		let baselineSource = null;
		let localChangelog = null;
		if (maintenance === "本地原创") {
			if (entry) throw new Error(`${path}: unexpected on a pure-local package`);
		} else {
			baselineSource = sourceName(sourceCell);
			if (!baselines.has(baselineSource))
				throw new Error(
					`UPSTREAM.md: ${name} has no pinned source baseline for ${baselineSource}`,
				);
			if (!entry) throw new Error(`${path}: missing`);
			const changelog = await readFile(changelogPath, "utf8");
			const bulletCount = countLocalChanges(changelog);
			if (!bulletCount)
				throw new Error(`${path}: expected at least one local-change bullet`);
			localChangelog = { path, bulletCount };
		}
		workspacePackages.push({
			name,
			version,
			maintenance,
			baselineSource,
			localChangelog,
		});
	}

	const pins = new Map(Object.entries(manifest.dependencies ?? {}));
	const aggregate = byName.get("pi-extensions").manifest;
	const aggregatePins = new Map(
		Object.entries(aggregate.dependencies ?? {}).filter(
			([, version]) => version !== "workspace:*",
		),
	);
	for (const name of new Set([...pins.keys(), ...aggregatePins.keys()])) {
		if (pins.get(name) !== aggregatePins.get(name))
			throw new Error(
				`packages/pi-extensions/package.json: npm pin for ${name} does not match the root manifest`,
			);
	}
	const npmExtensions = auditedRows(events, "## 锁定的 npm 扩展", pins).map(
		({ name, version }) => ({ name, version }),
	);
	return {
		lockfile: "bun.lock",
		workspacePackages,
		npmExtensions,
		baselines: [...baselines.values()],
	};
}

async function main() {
	const args = process.argv.slice(2);
	const unknown = args.find((arg) => arg !== "--json" && arg !== "--help");
	if (unknown !== undefined)
		throw new Error(`Unknown argument: ${unknown}\n${usage}`);
	if (args.includes("--help")) {
		console.log(
			`${usage}\nAudit workspace provenance, pinned npm versions and local changelogs offline.`,
		);
		return;
	}

	const report = await auditSync();
	if (args.includes("--json")) {
		console.log(JSON.stringify(report, null, 2));
		return;
	}
	console.log(`Offline sync audit passed (${report.lockfile} present).`);
	console.table(
		report.workspacePackages.map((pkg) => ({
			Package: pkg.name,
			Version: pkg.version,
			Maintenance: pkg.maintenance,
			"Baseline source": pkg.baselineSource ?? "—",
			"Local bullets": pkg.localChangelog?.bulletCount ?? "—",
		})),
	);
	console.log("Pinned source baselines:");
	console.table(report.baselines);
	console.log("Pinned npm extensions:");
	console.table(report.npmExtensions);
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 1;
	});
}
