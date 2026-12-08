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

function upstreamSection(lines, heading) {
	const start = lines.indexOf(heading);
	if (start === -1 || start !== lines.lastIndexOf(heading))
		throw new Error(`UPSTREAM.md: expected one ${heading} section`);
	const end = lines.findIndex(
		(line, index) => index > start && /^#{1,6} /.test(line),
	);
	return lines.slice(start + 1, end === -1 ? lines.length : end);
}

function auditedRows(lines, heading, expectedVersions) {
	const label = `UPSTREAM.md (${heading})`;
	const rows = new Map();
	const table = upstreamSection(lines, heading)
		.map((line) => line.trim())
		.filter((line) => line.startsWith("|"));
	for (const line of table.slice(2)) {
		const [, nameCell, versionCell, maintenance, sourceCell] = line
			.split("|")
			.map((cell) => cell.trim());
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
	let fence;
	let inComment = false;
	let count = 0;
	for (const line of changelog.split(/\r?\n/)) {
		const [, marker, suffix] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
		if (fence) {
			if (
				marker?.[0] === fence[0] &&
				marker.length >= fence.length &&
				/^[ \t]*$/.test(suffix)
			)
				fence = undefined;
			continue;
		}
		if (!inComment && marker && (marker[0] === "~" || !suffix.includes("`"))) {
			fence = marker;
			continue;
		}

		let uncommented = "";
		let offset = 0;
		while (offset < line.length) {
			if (inComment) {
				const end = line.indexOf("-->", offset);
				if (end === -1) break;
				offset = end + 3;
				inComment = false;
			} else {
				const start = line.indexOf("<!--", offset);
				if (start === -1) {
					uncommented += line.slice(offset);
					break;
				}
				uncommented += line.slice(offset, start);
				offset = start + 4;
				inComment = true;
			}
		}
		if (/^ {0,3}(?:[-*+]|\d+[.)])[ \t]+(.*)$/.exec(uncommented)?.[1].trim())
			count++;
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

	const lines = upstream.split(/\r?\n/);
	const workspaceRows = auditedRows(
		lines,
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
	for (const line of upstreamSection(lines, "### 源码基线")) {
		const entry = /^ {0,3}- \*\*([^*]+)\*\*(.*)$/.exec(line);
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
		if (pinOwners.has(pin))
			throw new Error(
				`UPSTREAM.md: ${source} and ${pinOwners.get(pin)} share source pin ${pin}`,
			);
		pinOwners.set(pin, source);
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
	const npmExtensions = auditedRows(lines, "## 锁定的 npm 扩展", pins).map(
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
