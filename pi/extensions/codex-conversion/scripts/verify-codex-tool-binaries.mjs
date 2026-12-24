#!/usr/bin/env node
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundledCodexToolBinaries } from "./bundled-codex-tool-binaries.mjs";

const missing = [];
const notExecutable = [];
const packageRoot = fileURLToPath(new URL("../", import.meta.url));

for (const { platformArch, path } of bundledCodexToolBinaries) {
	const binaryPath = join(packageRoot, path);
	if (!existsSync(binaryPath)) {
		missing.push(binaryPath);
		continue;
	}
	if (
		process.platform !== "win32" &&
		!platformArch.startsWith("win32-") &&
		(statSync(binaryPath).mode & 0o111) === 0
	)
		notExecutable.push(binaryPath);
}

if (missing.length > 0 || notExecutable.length > 0) {
	console.error("Bundled Codex tool binaries are incomplete.");
	if (missing.length > 0) {
		console.error("Missing:");
		for (const path of missing) console.error(`  - ${path}`);
	}
	if (notExecutable.length > 0) {
		console.error("Not executable:");
		for (const path of notExecutable) console.error(`  - ${path}`);
	}
	console.error(
		"Rebuild the affected native targets with the package's build scripts.",
	);
	process.exit(1);
}

console.log("All bundled Codex tool binaries are present.");
