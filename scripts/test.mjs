import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { packages, requireNode, root, runIsolated } from "./lib/workspace.mjs";

const integrationTests = {
	"pi-codex-conversion": ["cards.test.mjs", "codex-tools.test.mjs"],
	"pi-ui": ["ui.test.mjs"],
};

requireNode();
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const packagesOnly = args.length === 1 && args[0] === "--packages-only";
const focused = args.length === 2 && args[0] === "--package";
if (args.length && !packagesOnly && !focused)
	throw new Error("Usage: test [--packages-only | --package name]");
const all = await packages();
const selected = focused ? all.filter((pkg) => pkg.name === args[1]) : all;
if (!selected.length) throw new Error(`Unknown package: ${args[1]}`);
const testable = selected.filter((pkg) => pkg.manifest.scripts?.test);

const testPackage = (pkg, echo) =>
	runIsolated("bun", ["run", "test"], {
		cwd: pkg.directory,
		env: { PI_SERRALY_ALLOW_LOOPBACK: "1" },
		echo,
	});
// Drain each write before switching streams so merged logs stay grouped by package.
const writeOutput = (stream, output) =>
	new Promise((resolve, reject) => {
		stream.write(output, (error) => (error ? reject(error) : resolve()));
	});

if (testable.length === 1) {
	const [pkg] = testable;
	console.log(`Test ${pkg.name}`);
	await testPackage(pkg, true);
} else if (testable.length > 1) {
	const results = await Promise.allSettled(
		testable.map((pkg) => testPackage(pkg, false)),
	);
	for (const [index, result] of results.entries()) {
		const heading = `Test ${testable[index].name}\n`;
		if (result.status === "fulfilled") {
			await writeOutput(process.stdout, heading + result.value.stdout);
			await writeOutput(process.stderr, result.value.stderr);
		} else {
			await writeOutput(process.stdout, heading);
			await writeOutput(process.stderr, `${result.reason}\n`);
			process.exitCode = 1;
		}
	}
}
if (!packagesOnly && !process.exitCode) {
	const tests = focused
		? (integrationTests[args[1]] ?? []).map((name) =>
				join(root, "test/integration", name),
			)
		: (await readdir(join(root, "test/integration")))
				.filter((name) => name.endsWith(".test.mjs"))
				.sort()
				.map((name) => join(root, "test/integration", name));
	if (tests.length) {
		const bunCacheDir =
			process.env.BUN_INSTALL_CACHE_DIR ??
			(process.env.BUN_INSTALL
				? join(process.env.BUN_INSTALL, "install", "cache")
				: process.env.HOME
					? join(process.env.HOME, ".bun/install/cache")
					: undefined);
		await runIsolated(process.execPath, ["--test", ...tests], {
			env: {
				PI_SERRALY_ALLOW_LOOPBACK: "1",
				...(bunCacheDir && existsSync(bunCacheDir)
					? { PI_SERRALY_BUN_CACHE_DIR: resolve(bunCacheDir) }
					: {}),
			},
			echo: true,
			timeoutMs: 300_000,
		});
	}
}
