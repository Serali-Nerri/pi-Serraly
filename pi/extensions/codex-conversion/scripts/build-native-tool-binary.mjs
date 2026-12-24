#!/usr/bin/env node
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { platformByTarget } from "./bundled-codex-tool-binaries.mjs";

const packageName = process.argv[2] ?? "codex-exec-shim";
const binName = process.argv[3] ?? "exec_bridge";
const toolDirs = { exec_bridge: "exec" };
const sourceRoot = resolve(process.env.CODEX_TOOLS_SOURCE_DIR ?? "src/tools");
const rustTarget = process.env.RUST_TARGET?.trim() || undefined;
const platformArch = rustTarget
	? platformByTarget[rustTarget]
	: `${process.platform}-${process.arch}`;
if (!platformArch)
	throw new Error(`Unsupported native tool Rust target: ${rustTarget}`);
const isWindows = platformArch.startsWith("win32-");
const exe = isWindows ? `${binName}.exe` : binName;
const outDir = resolve(
	"src",
	"tools",
	toolDirs[binName] ?? binName,
	"bin",
	platformArch,
);
const source = rustTarget
	? join(sourceRoot, "target", rustTarget, "release", exe)
	: join(sourceRoot, "target", "release", exe);

const cargo = spawnSync(
	"cargo",
	[
		"build",
		"--release",
		"--locked",
		...(rustTarget ? ["--target", rustTarget] : []),
		"-p",
		packageName,
	],
	{
		cwd: sourceRoot,
		stdio: "inherit",
		env: process.env,
	},
);
if (cargo.status !== 0) process.exit(cargo.status ?? 1);
if (!existsSync(source)) {
	console.error(`Expected ${source} after cargo build`);
	process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const dest = join(outDir, basename(source));
copyFileSync(source, dest);
if (!isWindows) chmodSync(dest, 0o755);
console.log(`Wrote ${dest}`);
