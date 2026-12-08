import { lstatSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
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

function htmlState() {
	return { openComment: false, openRawTag: null };
}

function isHidden(state) {
	return state.openComment || state.openRawTag !== null;
}

// Stop at the close so an inline token's remaining Markdown can be lexed again.
function skipHiddenHtml(html, state, start = 0) {
	if (state.openComment) {
		const end = html.indexOf("-->", start);
		if (end === -1) return html.length;
		state.openComment = false;
		return end + 3;
	}

	const closeTag = new RegExp(`</${state.openRawTag}[ \\t]*>`, "iy");
	for (
		let i = html.indexOf("</", start);
		i !== -1;
		i = html.indexOf("</", i + 2)
	) {
		closeTag.lastIndex = i;
		if (closeTag.test(html)) {
			state.openRawTag = null;
			return closeTag.lastIndex;
		}
	}
	return html.length;
}

// Unquoted '<' can't be part of an attribute; let it start a new candidate.
const tagRe =
	/<\/?([A-Za-z][A-Za-z0-9-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/y;
const rawTag = /^(?:pre|script|style|textarea)$/i;

function scanHtmlFragment(html, state) {
	let out = "";
	for (let i = 0; i < html.length;) {
		if (isHidden(state)) {
			i = skipHiddenHtml(html, state, i);
		} else if (html[i] !== "<") {
			const next = html.indexOf("<", i);
			const end = next === -1 ? html.length : next;
			out += html.slice(i, end);
			i = end;
		} else if (html.startsWith("<!-->", i)) {
			i += 5;
		} else if (html.startsWith("<!--->", i)) {
			i += 6;
		} else if (html.startsWith("<!--", i)) {
			i += 4;
			state.openComment = true;
		} else {
			let endMarker;
			if (html.startsWith("<![CDATA[", i)) endMarker = "]]>";
			else if (html.startsWith("<?", i)) endMarker = "?>";
			else if (html[i + 1] === "!" && /[A-Za-z]/.test(html[i + 2] ?? ""))
				endMarker = ">";

			if (endMarker) {
				const end = html.indexOf(endMarker, i + 2);
				i = end === -1 ? html.length : end + endMarker.length;
				continue;
			}

			tagRe.lastIndex = i;
			const tag = tagRe.exec(html);
			if (tag) {
				if (
					html[i + 1] !== "/" &&
					!tag[0].endsWith("/>") &&
					rawTag.test(tag[1])
				)
					state.openRawTag = tag[1].toLowerCase();
				i = tagRe.lastIndex;
			} else {
				out += "<";
				i++;
			}
		}
	}
	return out;
}

const namedWhitespaceEntity =
	/&(?:nbsp|NonBreakingSpace|Tab|NewLine|ensp|emsp|emsp13|emsp14|numsp|puncsp|thinsp|ThinSpace|hairsp|VeryThinSpace|MediumSpace|ThickSpace|ZeroWidthSpace);/g;
const numericEntity = /&#(?:(\d+)|[xX]([0-9a-fA-F]+));/g;
const blankChars = /^[\s\u200b\ufeff]*$/;

function stripWhitespaceEntities(text) {
	return text
		.replace(namedWhitespaceEntity, " ")
		.replace(numericEntity, (match, dec, hex) => {
			const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
			if (code > 0x10ffff) return match;
			return blankChars.test(String.fromCodePoint(code)) ? " " : match;
		});
}

function hasVisibleText(text) {
	return !blankChars.test(text);
}

function visibleInline(tokens, state = htmlState(), visit) {
	let out = "";
	function append(inline) {
		for (const token of inline) {
			if (isHidden(state)) {
				const end = skipHiddenHtml(token.raw, state);
				if (end < token.raw.length)
					append(marked.Lexer.lexInline(token.raw.slice(end)));
				continue;
			}

			visit?.(token, out);
			switch (token.type) {
				case "text":
					if (token.tokens) append(token.tokens);
					else out += stripWhitespaceEntities(token.text);
					break;
				case "image":
					if (token.tokens?.length) append(token.tokens);
					else out += stripWhitespaceEntities(token.text ?? "");
					break;
				case "codespan":
				case "escape":
					out += token.text;
					break;
				case "strong":
				case "em":
				case "del":
				case "link":
					append(token.tokens ?? []);
					break;
				case "html":
					out += stripWhitespaceEntities(
						scanHtmlFragment(token.raw ?? token.text, state),
					);
					break;
			}
		}
	}
	append(tokens);
	return out;
}

function* visibleListItems(items, state) {
	for (const item of items) {
		if (isHidden(state)) scanHtmlFragment(item.raw, state);
		else yield item;
	}
}

function* visibleTopLevelTokens(tokens) {
	const docState = htmlState();
	for (const token of tokens) {
		if (token.type === "html") {
			scanHtmlFragment(token.raw, docState);
		} else if (!isHidden(docState)) {
			yield token;
		} else if (token.type === "list") {
			const items = [...visibleListItems(token.items, docState)];
			if (items.length) yield { ...token, items };
		} else {
			scanHtmlFragment(token.raw, docState);
		}
	}
}

function upstreamSection(tokens, depth, title) {
	const matches = (token) =>
		token.type === "heading" &&
		token.depth === depth &&
		visibleInline(token.tokens ?? []).trim() === title;
	const start = tokens.findIndex(matches);
	if (start === -1 || start !== tokens.findLastIndex(matches))
		throw new Error(
			`UPSTREAM.md: expected one ${"#".repeat(depth)} ${title} section`,
		);
	const end = tokens.findIndex(
		(token, index) => index > start && token.type === "heading",
	);
	return tokens.slice(start + 1, end === -1 ? tokens.length : end);
}

function auditedRows(tokens, depth, title, expectedVersions, minColumns) {
	const label = `UPSTREAM.md (${"#".repeat(depth)} ${title})`;
	const tables = upstreamSection(tokens, depth, title).filter(
		(token) => token.type === "table",
	);
	if (tables.length !== 1)
		throw new Error(`${label}: expected one Markdown table`);
	const [table] = tables;
	if (table.header.length < minColumns)
		throw new Error(
			`${label}: expected at least ${minColumns} rendered table columns`,
		);

	const rows = new Map();
	for (const row of table.rows) {
		const [name = "", versionCell, maintenance, sourceCell] = row
			.slice(0, table.header.length)
			.map((cell) => visibleInline(cell.tokens).trim());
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

const githubTree = /https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/tree\//;

function looksPinned(tokens) {
	let hasPin = false;
	const text = visibleInline(tokens, htmlState(), (token, prefix) => {
		hasPin ||=
			(token.type === "link" && token.href.search(githubTree) === 0) ||
			(token.type === "codespan" && prefix.endsWith(" @ "));
	});
	return hasPin || githubTree.test(text);
}

function withoutEmptyHtml(tokens) {
	const state = htmlState();
	const result = [];
	for (const token of tokens) {
		if (isHidden(state)) {
			const end = skipHiddenHtml(token.raw, state);
			if (end < token.raw.length)
				result.push(
					...withoutEmptyHtml(marked.Lexer.lexInline(token.raw.slice(end))),
				);
			continue;
		}
		if (token.type === "html") {
			const visible = stripWhitespaceEntities(
				scanHtmlFragment(token.raw, state),
			);
			if (hasVisibleText(visible) || isHidden(state)) result.push(token);
			continue;
		}
		const prev = result.at(-1);
		if (
			token.type === "text" &&
			!token.tokens &&
			prev?.type === "text" &&
			!prev.tokens
		) {
			result[result.length - 1] = { ...prev, text: prev.text + token.text };
		} else {
			result.push(token);
		}
	}
	return result;
}

function auditedBaselines(tokens, referencedSources) {
	const baselines = new Map();
	const pinOwners = new Map();
	for (const list of upstreamSection(tokens, 3, "源码基线")) {
		if (list.type !== "list" || list.ordered) continue;
		for (const item of list.items) {
			const state = htmlState();
			const first = item.tokens.find(
				(token) =>
					token.type !== "space" &&
					(token.type !== "html" ||
						hasVisibleText(
							stripWhitespaceEntities(scanHtmlFragment(token.raw, state)),
						)),
			);
			if (
				isHidden(state) ||
				(first?.type !== "text" && first?.type !== "paragraph")
			)
				continue;

			const [label, ...definition] = withoutEmptyHtml(first.tokens ?? []);
			if (label?.type !== "strong") continue;
			const source = visibleInline(label.tokens ?? []).trim();
			if (!referencedSources.has(source) && !looksPinned(definition)) continue;

			const [separator, link] = definition;
			const linkTokens =
				link?.type === "link" ? withoutEmptyHtml(link.tokens) : [];
			const last = linkTokens.at(-1);
			if (
				last?.type === "text" &&
				!last.tokens &&
				!hasVisibleText(stripWhitespaceEntities(last.text))
			)
				linkTokens.pop();
			const [labelRepository, labelCommit, extra] = linkTokens;
			const repository =
				labelRepository?.type === "text" &&
				/^\s*([\w.-]+\/[\w.-]+)[ \t]+@[ \t]+$/.exec(
					stripWhitespaceEntities(labelRepository.text),
				)?.[1];
			const commit = labelCommit?.type === "codespan" && labelCommit.text;
			const urlPin =
				link?.type === "link" &&
				/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/tree\/([0-9a-fA-F]{40})(?:\/[^\s)#?]*)?$/.exec(
					link.href,
				);
			if (
				separator?.type !== "text" ||
				!/^\s*[:：]\s*$/.test(stripWhitespaceEntities(separator.text)) ||
				extra ||
				!repository ||
				repository !== urlPin?.[1] ||
				commit !== urlPin?.[2]
			)
				throw new Error(
					`UPSTREAM.md: ${source} requires a GitHub tree link matching its displayed repository and 40-hex commit`,
				);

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
	}
	return baselines;
}

function sourceName(sourceCell) {
	return sourceCell?.split(/[;；]/, 1)[0].trim();
}

function countList(list, parentState = htmlState()) {
	let count = 0;
	for (const item of visibleListItems(list.items, parentState)) {
		const state = htmlState();
		let hasVisible = false;
		for (const token of item.tokens) {
			switch (token.type) {
				case "list":
					count += countList(token, state);
					break;
				case "text":
				case "paragraph":
				case "heading":
					if (hasVisibleText(visibleInline(token.tokens ?? [token], state)))
						hasVisible = true;
					break;
				case "html":
					if (
						hasVisibleText(
							stripWhitespaceEntities(scanHtmlFragment(token.raw, state)),
						)
					)
						hasVisible = true;
					break;
				case "table":
					for (const row of [token.header, ...token.rows]) {
						for (const cell of row) {
							if (hasVisibleText(visibleInline(cell.tokens, state)))
								hasVisible = true;
						}
					}
					break;
				default:
					if (isHidden(state)) scanHtmlFragment(token.raw, state);
			}
		}
		if (hasVisible) count++;
	}
	return count;
}

function countLocalChanges(changelog) {
	let count = 0;
	for (const token of visibleTopLevelTokens(
		marked.lexer(changelog, { gfm: true }),
	)) {
		if (token.type === "list") count += countList(token);
	}
	return count;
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

	const tokens = [
		...visibleTopLevelTokens(marked.lexer(upstream, { gfm: true })),
	];
	const workspaceRows = auditedRows(
		tokens,
		2,
		"工作区包",
		new Map(workspaces.map(({ name, manifest }) => [name, manifest.version])),
		4,
	);
	const referencedSources = new Set(
		workspaceRows
			.filter(
				({ maintenance }) =>
					maintenance === "跟踪上游" || maintenance === "自有分叉",
			)
			.map(({ sourceCell }) => sourceName(sourceCell)),
	);
	const baselines = auditedBaselines(tokens, referencedSources);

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
	const npmExtensions = auditedRows(tokens, 2, "锁定的 npm 扩展", pins, 2).map(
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
