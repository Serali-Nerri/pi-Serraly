import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireNode, root } from "./lib/workspace.mjs";

const rootConfigs = new Set([
	"package.json",
	".oxfmtrc.json",
	".oxlintrc.json",
	"tsconfig.base.json",
]);
const packageFile =
	/^packages\/[^/]+\/.+\.(?:js|cjs|mjs|jsx|ts|cts|mts|tsx|json|jsonc|json5|css)$/s;
const regularModes = new Set(["100644", "100755"]);
const maxBuffer = 64 * 1024 * 1024;

function git(args) {
	return execFileSync("git", args, { cwd: root, maxBuffer });
}

function stagedBlob(path) {
	return git(["show", `:${path}`]);
}

function stagedRegularFiles(pathspec) {
	const entries = git(["ls-files", "--stage", "-z", "--", pathspec])
		.toString("utf8")
		.split("\0");
	const paths = [];
	for (const entry of entries) {
		const tab = entry.indexOf("\t");
		if (tab === -1) continue;
		const [mode, , stage] = entry.slice(0, tab).split(" ");
		if (regularModes.has(mode) && stage === "0")
			paths.push(entry.slice(tab + 1));
	}
	return paths;
}

function checkStagedFormat() {
	const changes = git([
		"diff",
		"--cached",
		"--raw",
		"--no-renames",
		"--diff-filter=ACMT",
		"-z",
	])
		.toString("utf8")
		.split("\0");
	const staged = [];
	for (let index = 0; index + 1 < changes.length; index += 2) {
		const [, newMode] = changes[index].split(" ");
		if (regularModes.has(newMode)) staged.push(changes[index + 1]);
	}
	const packagePaths = staged.filter((path) => packageFile.test(path));
	const managed = staged.filter(
		(path) => rootConfigs.has(path) || /^(scripts|test)\/.+\.mjs$/s.test(path),
	);
	if (packagePaths.length) {
		const manifests = new Set(
			stagedRegularFiles(":(glob)packages/*/package.json"),
		);
		const formattedPackages = new Map();
		for (const path of packagePaths) {
			const [, pkg] = path.split("/");
			if (!formattedPackages.has(pkg)) {
				const manifest = `packages/${pkg}/package.json`;
				const scripts = manifests.has(manifest)
					? JSON.parse(stagedBlob(manifest).toString("utf8")).scripts
					: undefined;
				formattedPackages.set(
					pkg,
					Object.hasOwn(scripts ?? {}, "format:check"),
				);
			}
			if (formattedPackages.get(pkg)) managed.push(path);
		}
	}
	if (!managed.length) return [];

	if (!stagedRegularFiles(".oxfmtrc.json").includes(".oxfmtrc.json"))
		throw new Error(
			"Staged .oxfmtrc.json is required to check staged formatting.",
		);
	const oxfmtCli = join(root, "node_modules/oxfmt/dist/cli.js");
	if (!existsSync(oxfmtCli))
		throw new Error(
			"oxfmt is not installed. Run bun install --frozen-lockfile --ignore-scripts and retry.",
		);

	// Keep the staged config and stdin paths under the same root so Oxfmt
	// applies its own ignores and overrides without consulting the worktree.
	const config = stagedBlob(".oxfmtrc.json");
	const temp = mkdtempSync(join(tmpdir(), "pi-staged-format-"));
	try {
		const configPath = join(temp, ".oxfmtrc.json");
		writeFileSync(configPath, config);
		return managed.filter((path) => {
			const input = stagedBlob(path);
			const result = spawnSync(
				process.execPath,
				[
					oxfmtCli,
					`--config=${configPath}`,
					`--stdin-filepath=${join(temp, path)}`,
				],
				{ cwd: root, input, maxBuffer, stdio: ["pipe", "pipe", "inherit"] },
			);
			if (result.error) throw result.error;
			return result.status !== 0 || !input.equals(result.stdout);
		});
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

try {
	requireNode();
	const unformatted = checkStagedFormat();
	if (unformatted.length) {
		console.error("Staged files that did not pass Oxfmt:");
		for (const path of unformatted) console.error(`  ${JSON.stringify(path)}`);
		console.error(
			"Run node node_modules/oxfmt/dist/cli.js --write <file>, restage the intended changes, then retry.",
		);
		process.exitCode = 1;
	}
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
