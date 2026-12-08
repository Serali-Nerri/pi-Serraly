import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const maxBuffer = 64 * 1024 * 1024;

function git(args) {
	return execFileSync("git", args, { cwd: root, maxBuffer });
}

function stagedBlob(path) {
	return git(["show", `:${path}`]);
}

function checkStagedFormat() {
	const staged = git([
		"diff",
		"--cached",
		"--name-only",
		"--diff-filter=ACMR",
		"-z",
	])
		.toString("utf8")
		.split("\0")
		.filter(Boolean);
	const packagePaths = staged.filter((path) => packageFile.test(path));
	const managed = staged.filter(
		(path) => rootConfigs.has(path) || /^(scripts|test)\/.+\.mjs$/s.test(path),
	);
	if (packagePaths.length) {
		const manifests = new Set(
			git(["ls-files", "-z", "--", ":(glob)packages/*/package.json"])
				.toString("utf8")
				.split("\0"),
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
				"bun",
				[
					"run",
					"--no-env-file",
					"oxfmt",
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

requireNode();
const unformatted = checkStagedFormat();
if (unformatted.length) {
	console.error("Staged files that did not pass Oxfmt:");
	for (const path of unformatted) console.error(`  ${JSON.stringify(path)}`);
	console.error(
		"Run bun run oxfmt --write <file>, restage the intended changes, then retry.",
	);
	process.exitCode = 1;
}
