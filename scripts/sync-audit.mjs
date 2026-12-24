import { lstatSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import {
	isBundlePin,
	packages,
	requireNode,
	root,
	workspaceGlobs,
} from "./lib/workspace.mjs";

const usage = "Usage: node scripts/sync-audit.mjs [--json | --help]";
const githubTree =
	/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/tree\/([0-9a-fA-F]{40})(?:\/[^\s)#?]*)?$/;
const maintenanceByName = {
	"@thelya/pi-codex-conversion": "跟踪上游",
	"@thelya/pi-agent-comms": "跟踪上游",
	"@thelya/pi-shepherdr": "跟踪上游",
	"@thelya/pi-better-skills-tool": "跟踪上游",
	"@thelya/pi-pstack": "跟踪上游",
	"@thelya/pi-auto-trees": "自有分叉",
	"@thelya/pi-roam-codex-conversion": "跟踪上游",
	"@thelya/pi-roam-agent-comms": "跟踪上游",
	"@thelya/pi-roam-better-skills-tool": "跟踪上游",
	"@thelya/pi-roam-github-watch": "自有分叉",
	"@thelya/pi-github-watch": "自有分叉",
	"@thelya/pi-ui": "本地原创",
	"@thelya/pi-session-recap": "本地原创",
	"@thelya/pi-schedule": "本地原创",
	"@thelya/pi-extensions": "本地原创",
};

function inlineText(tokens = []) {
	let out = "";
	for (const token of tokens) {
		if (token.type === "html") continue;
		if (token.tokens?.length) out += inlineText(token.tokens);
		else if (
			token.type === "text" ||
			token.type === "codespan" ||
			token.type === "escape" ||
			token.type === "image"
		)
			out += token.text ?? "";
	}
	return out;
}

function section(tokens, depth, title) {
	const matches = (token) =>
		token.type === "heading" &&
		token.depth === depth &&
		inlineText(token.tokens).trim() === title;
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
	const tables = section(tokens, depth, title).filter(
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
			.map((cell) => inlineText(cell.tokens).trim());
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

function auditedBaselines(tokens, referencedSources) {
	const baselines = new Map();
	const pinOwners = new Map();
	for (const list of section(tokens, 3, "源码基线")) {
		if (list.type !== "list" || list.ordered) continue;
		for (const item of list.items) {
			const first = item.tokens[0];
			if (first?.type !== "text" && first?.type !== "paragraph") continue;
			const inline = (first.tokens ?? []).filter(
				(token) => token.type !== "html",
			);
			const [label, separator, link] = inline;
			if (label?.type !== "strong") continue;
			const source = inlineText(label.tokens).trim();
			const hasPinHint =
				inline.some(
					(token) =>
						token.type === "link" &&
						/^https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/tree\//.test(
							token.href,
						),
				) || inlineText(inline.slice(1)).includes(" @ ");
			if (!referencedSources.has(source) && !hasPinHint) continue;

			const [labelRepo, labelCommit, extra] =
				link?.type === "link"
					? link.tokens.filter((token) => token.type !== "html")
					: [];
			const repository =
				labelRepo?.type === "text" &&
				/^([\w.-]+\/[\w.-]+) @ $/.exec(labelRepo.text)?.[1];
			const commit = labelCommit?.type === "codespan" && labelCommit.text;
			const urlPin = link?.type === "link" && githubTree.exec(link.href);
			if (
				separator?.type !== "text" ||
				!/^[:：]\s*$/.test(separator.text) ||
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

function countList(list) {
	let count = 0;
	for (const item of list.items) {
		let hasText = false;
		for (const token of item.tokens) {
			if (token.type === "list") count += countList(token);
			else if (
				token.type === "text" ||
				token.type === "paragraph" ||
				token.type === "heading"
			)
				hasText ||= Boolean(inlineText(token.tokens ?? [token]).trim());
		}
		if (hasText) count++;
	}
	return count;
}

function countLocalChanges(changelog) {
	let count = 0;
	for (const token of marked.lexer(changelog, { gfm: true })) {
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
		manifest.workspaces.length !== workspaceGlobs.length ||
		workspaceGlobs.some((glob) => !manifest.workspaces.includes(glob))
	)
		throw new Error(
			"package.json: expected workspaces " + workspaceGlobs.join(", "),
		);
	const byName = new Map(workspaces.map((pkg) => [pkg.manifest.name, pkg]));
	for (const name of Object.keys(maintenanceByName)) {
		if (!byName.has(name)) throw new Error(`Missing workspace package ${name}`);
	}

	const tokens = marked.lexer(upstream, { gfm: true });
	const workspaceRows = auditedRows(
		tokens,
		2,
		"工作区包",
		new Map(
			workspaces.map(({ manifest }) => [manifest.name, manifest.version]),
		),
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
		if (
			!Object.hasOwn(maintenanceByName, name) ||
			maintenance !== maintenanceByName[name]
		)
			throw new Error(
				`UPSTREAM.md: unexpected maintenance category for ${name}: ${maintenance}`,
			);

		const path = `${pkg.relativeDir}/CHANGELOG.local.md`;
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
	const aggregate = byName.get("@thelya/pi-extensions").manifest;
	const aggregatePins = new Map(
		Object.entries(aggregate.dependencies ?? {}).filter(
			([, version]) => version !== "workspace:*",
		),
	);
	for (const name of new Set([
		...[...pins.keys()].filter(isBundlePin),
		...aggregatePins.keys(),
	])) {
		if (!isBundlePin(name) || pins.get(name) !== aggregatePins.get(name))
			throw new Error(
				`pi/bundles/extensions/package.json: npm pin for ${name} does not match the root manifest`,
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
