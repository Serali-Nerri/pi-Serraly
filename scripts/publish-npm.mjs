import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { sharedSources, sharedTarget } from "./shared-sources.mjs";
import {
	packages,
	requireNode,
	resolveNpmCommand,
	root,
} from "./lib/workspace.mjs";

const aggregate = "@thelya/pi-extensions";
const timeout = 120_000;
const isRoam = (relativeDir) => relativeDir.startsWith("roam/plugins/");

function publicationOrder(workspaces) {
	const pending = new Map(workspaces.map((pkg) => [pkg.manifest.name, pkg]));
	const ordered = [];
	while (pending.size) {
		const remaining = [...pending.values()];
		const terminal = remaining.filter(
			({ relativeDir }) => !isRoam(relativeDir),
		);
		const batch = terminal.length ? terminal : remaining;
		const ready = batch.find(({ manifest }) => {
			if (manifest.name === aggregate && batch.length > 1) return false;
			return !Object.keys({
				...manifest.dependencies,
				...manifest.peerDependencies,
			}).some((name) => pending.has(name));
		});
		if (!ready)
			throw new Error(
				`Cannot satisfy publish order for ${[...pending.keys()].join(", ")}`,
			);
		pending.delete(ready.manifest.name);
		ordered.push(ready);
	}
	return ordered;
}

async function alreadyPublished(name, version) {
	const spec = `${name}@${version}`;
	const npm = await resolveNpmCommand(["view", spec, "version", "--json"]);
	const result = spawnSync(npm.command, npm.args, {
		cwd: root,
		encoding: "utf8",
		timeout,
	});
	if (result.error) throw result.error;
	const output = result.stdout.trim();
	if (result.status === 0 && output === JSON.stringify(version)) return true;
	if (
		result.status !== 0 &&
		JSON.parse(output || "null")?.error?.code === "E404"
	)
		return false;
	throw new Error(
		`npm view ${spec} failed: ${result.stderr.trim() || output || result.signal || result.status}`,
	);
}

async function main() {
	requireNode();
	const args = process.argv.slice(2);
	const unknown = args.find(
		(arg) => arg !== "--dry-run" && arg !== "--skip-registry-check",
	);
	if (unknown !== undefined)
		throw new Error(
			`Unknown argument: ${unknown}\nUsage: node scripts/publish-npm.mjs [--dry-run] [--skip-registry-check]`,
		);
	const dryRun = args.includes("--dry-run");
	const skipRegistryCheck = args.includes("--skip-registry-check");
	const workspaces = await packages();
	for (const { directory, manifest } of workspaces) {
		if (
			!manifest.name?.startsWith("@thelya/") ||
			manifest.private === true ||
			manifest.publishConfig?.access !== "public" ||
			!manifest.repository?.url
		)
			throw new Error(
				`${join(directory, "package.json")}: expected a public @thelya package with a repository URL`,
			);
	}
	const ordered = publicationOrder(workspaces);
	execFileSync(process.execPath, ["scripts/sync-shared.mjs"], {
		cwd: root,
		timeout,
	});
	const tempDir = await mkdtemp(join(tmpdir(), "pi-serraly-npm-"));
	try {
		const tarballs = ordered.map(
			({ directory, relativeDir, manifest: { name, version } }) => {
				const tarball = execFileSync(
					"bun",
					[
						"pm",
						"pack",
						"--destination",
						tempDir,
						"--ignore-scripts",
						"--quiet",
					],
					{ cwd: directory, encoding: "utf8", timeout },
				).trim();
				const packed = JSON.parse(
					execFileSync("tar", ["-xOf", tarball, "package/package.json"], {
						encoding: "utf8",
						timeout,
					}),
				);
				if (packed.name !== name || packed.version !== version)
					throw new Error(`${tarball}: expected ${name}@${version}`);
				const entries = execFileSync("tar", ["-tzf", tarball], {
					encoding: "utf8",
					timeout,
				}).split(/\r?\n/);
				const required = ["LICENSE", ...(packed.pi?.extensions ?? [])];
				if (isRoam(relativeDir)) required.push("plugin.json", "plugin.ts");
				for (const path of required)
					if (!entries.includes(posix.join("package", path)))
						throw new Error(`${tarball}: missing ${path}`);
				if (
					sharedSources.has(relativeDir) &&
					!entries.some((path) =>
						path.startsWith("package/" + sharedTarget(relativeDir) + "/"),
					)
				)
					throw new Error(`${tarball}: missing staged shared sources`);
				for (const field of [
					"dependencies",
					"optionalDependencies",
					"peerDependencies",
				]) {
					for (const [dependency, spec] of Object.entries(
						packed[field] ?? {},
					)) {
						if (spec.includes("workspace:"))
							throw new Error(
								`${name}@${version}: packed ${field}.${dependency} contains ${spec}`,
							);
					}
				}
				console.log(`Packed ${name}@${version} (no workspace: protocols)`);
				return { tarball, name, version };
			},
		);
		for (const { tarball, name, version } of tarballs) {
			if (!skipRegistryCheck && (await alreadyPublished(name, version))) {
				console.log(`Skip ${name}@${version}: already published`);
				continue;
			}
			const npm = await resolveNpmCommand([
				"publish",
				tarball,
				"--access",
				"public",
				...(dryRun ? ["--dry-run"] : []),
				...(dryRun && skipRegistryCheck ? ["--offline"] : []),
			]);
			execFileSync(npm.command, npm.args, {
				cwd: root,
				stdio: "inherit",
				timeout,
			});
		}
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
