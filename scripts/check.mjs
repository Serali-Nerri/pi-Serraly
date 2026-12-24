import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { checkPccOfflineAssets, runRepoChecks } from "./lib/repo-checks.mjs";
import { packages, requireNode, root, runIsolated } from "./lib/workspace.mjs";

requireNode();
const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.length && (args.length !== 2 || args[0] !== "--package"))
	throw new Error("Usage: check [--package name]");
const all = await packages();
const selected = args.length ? all.filter((pkg) => pkg.name === args[1]) : all;
if (!selected.length) throw new Error(`Unknown package: ${args[1]}`);
for (const pkg of selected) {
	console.log(`Check ${pkg.name}`);
	await runIsolated("bun", ["run", "check"], {
		cwd: pkg.directory,
		echo: true,
	});
}
async function checkSyntax(directory) {
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) await checkSyntax(path);
		else if (path.endsWith(".mjs"))
			await runIsolated(process.execPath, ["--check", path]);
	}
}
await checkSyntax(join(root, "scripts"));
await checkSyntax(join(root, "test"));
await checkSyntax(join(root, "roam/scripts"));
if (!args.length) {
	await runIsolated(
		"bun",
		[
			"run",
			"oxfmt",
			"--check",
			"scripts/**/*.mjs",
			"roam/scripts/**/*.mjs",
			"shared/**/*.{ts,tsx}",
			"pi/shared/**/*.ts",
			"test/**/*.mjs",
			"roam/tsconfig.base.json",
			"package.json",
			".oxfmtrc.json",
			".oxlintrc.json",
			"tsconfig.base.json",
		],
		{ echo: true },
	);
	await runIsolated(
		"bun",
		["run", "oxlint", "--type-aware", "scripts", "roam/scripts", "test"],
		{
			echo: true,
		},
	);
	await runRepoChecks({
		workspacePackages: all,
		onTiming: (name, elapsedMs) =>
			console.log(`Check repo: ${name} (${elapsedMs.toFixed(0)}ms)`),
	});
} else if (selected[0].name === "pi-codex-conversion") {
	await checkPccOfflineAssets({ rootDir: root });
}
