#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const tools = [
	{
		key: "exec",
		packageName: "codex-exec-shim",
		binName: "exec_bridge",
		roots: ["src/tools/exec/rust/", "src/tools/rust/crates/codex-utils-pty/"],
	},
];

const allTargetKeys = new Set(tools.map((tool) => tool.key));
const allRoots = [
	"src/tools/Cargo.toml",
	"src/tools/Cargo.lock",
	"scripts/build-native-tool-binary.mjs",
	"scripts/bundled-codex-tool-binaries.mjs",
];

function run(command, args, options = {}) {
	const result = spawnSync(command, args, {
		stdio: options.capture ? "pipe" : "inherit",
		encoding: "utf8",
		env: process.env,
	});
	if (result.status !== 0) {
		if (options.capture) {
			if (result.stdout) process.stdout.write(result.stdout);
			if (result.stderr) process.stderr.write(result.stderr);
		}
		process.exit(result.status ?? 1);
	}
	return result.stdout ?? "";
}

function git(args) {
	return run("git", args, { capture: true })
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
}

function hasCommit(rev) {
	if (!rev) return false;
	const result = spawnSync("git", ["cat-file", "-e", `${rev}^{commit}`], {
		stdio: "ignore",
		env: process.env,
	});
	return result.status === 0;
}

function isAncestor(base, head) {
	const result = spawnSync("git", ["merge-base", "--is-ancestor", base, head], {
		stdio: "ignore",
		env: process.env,
	});
	if (result.status !== 0 && result.status !== 1)
		throw new Error(`Cannot compare ${base} and ${head}`);
	return result.status === 0;
}

// A branch can restore the exact inputs shipped with the existing binaries.
// Compare tree entries, not file contents: the planner uses a blobless checkout.
function restoresBundledTools(base, head) {
	const bins = tools.map(({ key }) => `src/tools/${key}/bin/`);
	const revisions = bins.map(
		(bin) =>
			git(["log", "-1", "--format=%H", "--no-renames", base, "--", bin])[0],
	);
	const [bundle] = revisions;
	if (!bundle || revisions.some((revision) => revision !== bundle))
		return false;
	return (
		git([
			"diff",
			"--name-only",
			"--no-renames",
			bundle,
			head,
			"--",
			...bins,
			...allRoots,
			...tools.flatMap(({ roots }) => roots),
		]).length === 0
	);
}

// Exact renames need no blobs. Ignore package moves, but keep both sides
// of renames within the package so moving a Rust input still selects its tool.
function changedPaths(...revisions) {
	return git([
		"diff",
		"--name-status",
		"--find-renames=100%",
		...revisions,
	]).flatMap((line) => {
		const [status, from, to] = line.split("\t");
		if (status !== "R100") return [from];
		const relative = normalize(to);
		if (relative !== to && from.endsWith(`codex-conversion/${relative}`))
			return [];
		return [from, to];
	});
}

function changedFiles() {
	const explicit = process.env.CHANGED_FILES?.split(/\r?\n|,/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (explicit?.length) return explicit;

	const base = process.env.BASE_SHA;
	const head = process.env.HEAD_SHA || process.env.GITHUB_SHA || "HEAD";
	const fallbackBase =
		process.env.FALLBACK_BASE_REF ||
		(process.env.GITHUB_BASE_REF
			? `origin/${process.env.GITHUB_BASE_REF}`
			: "origin/main");
	if (base) {
		if (!hasCommit(base) || !isAncestor(base, head))
			throw new Error(
				`Native build base ${base} is unavailable or not an ancestor`,
			);
		return changedPaths(base, head);
	}

	// Plan the whole unshipped branch: a superseded build may have been cancelled.
	// Resetting onto main then naturally selects nothing.
	if (hasCommit(fallbackBase)) {
		const changed = changedPaths(`${fallbackBase}...${head}`);
		if (changed.length && restoresBundledTools(fallbackBase, head)) return [];
		return changed;
	}
	if (process.env.GITHUB_ACTIONS === "true")
		throw new Error("Cannot resolve native build base in CI");

	return changedPaths("HEAD");
}

function normalize(path) {
	return path.replace(/^pi\/extensions\/codex-conversion\//, "");
}

const planned = process.env.CODEX_NATIVE_TARGETS;
const targets = planned === undefined ? [] : JSON.parse(planned);
if (!Array.isArray(targets) || targets.some((key) => !allTargetKeys.has(key))) {
	throw new Error("Invalid CODEX_NATIVE_TARGETS build plan");
}
const changed = planned === undefined ? changedFiles().map(normalize) : [];
const selected = new Set(targets);

if (
	process.argv.includes("--all") ||
	process.env.FORCE_ALL_CODEX_TOOL_BUILDS === "1"
) {
	for (const key of allTargetKeys) selected.add(key);
}

for (const file of changed) {
	if (allRoots.some((root) => file === root || file.startsWith(root))) {
		for (const tool of tools) selected.add(tool.key);
		continue;
	}
	for (const tool of tools) {
		if (tool.roots.some((root) => file.startsWith(root)))
			selected.add(tool.key);
	}
}

if (process.argv.includes("--list")) {
	console.log(JSON.stringify([...selected]));
	process.exit(0);
}

if (selected.size === 0) {
	console.log("No native target changes detected.");
	process.exit(0);
}

console.log(`Changed native targets: ${[...selected].join(", ")}`);
for (const tool of tools) {
	if (!selected.has(tool.key)) continue;
	run(process.execPath, [
		"scripts/build-native-tool-binary.mjs",
		tool.packageName,
		tool.binName,
	]);
}
