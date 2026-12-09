import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { describe, test } from "node:test";
import { createRelease } from "../../scripts/lib/release.mjs";
import { releaseTarget } from "../../scripts/release.mjs";

const execFileAsync = promisify(execFile);
const repository = resolve(import.meta.dirname, "../..");
const cli = join(repository, "scripts/release.mjs");
const emptyPi = { extensions: [], skills: [], prompts: [], themes: [] };
const peers = { "@earendil-works/pi-coding-agent": "*", typebox: "*" };
const windows = process.platform === "win32";
const stagingOptions = { skip: windows, timeout: 180_000 };
const posixOnly =
	/require POSIX symlinks.*install-workspace workflow in docs\/development\.md/;

const exists = async (path) => {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
};

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) =>
	writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

async function run(command, args, { cwd, env, timeout = 120_000 } = {}) {
	try {
		return await execFileAsync(command, args, {
			cwd,
			env,
			encoding: "utf8",
			timeout,
			maxBuffer: 32 * 1024 * 1024,
		});
	} catch (error) {
		throw new Error(
			`${command} ${args.join(" ")} failed: ${error.stderr || error.stdout || error.message}`,
			{ cause: error },
		);
	}
}

async function isolatedEnvironment(base, extra = {}) {
	const home = join(base, "home");
	const tmp = join(base, "tmp");
	await mkdir(home, { recursive: true });
	await mkdir(tmp, { recursive: true });
	const environment = {
		PATH: process.env.PATH,
		HOME: home,
		TMPDIR: tmp,
		LANG: "C.UTF-8",
		BUN_INSTALL_CACHE_DIR: join(base, "bun-cache"),
		...extra,
	};
	for (const key of ["NODE_OPTIONS", "PI_SERRALY_NETWORK_LOG"]) {
		if (process.env[key]) environment[key] = process.env[key];
	}
	return environment;
}

const specifications = [
	{ slug: "p-a" },
	{
		slug: "p-b",
		dependencies: { "@fx/p-a": "1.0.0" },
		bin: { "fx-p-b-worker": "./worker.mjs" },
	},
	{
		slug: "p-c",
		dependencies: { "@fx/p-prod": "1.0.0", "@fx/p-e": "1.0.0" },
		devDependencies: { "@fx/p-c-dev": "1.0.0" },
	},
	{ slug: "p-prod" },
	{ slug: "p-c-dev" },
	{ slug: "p-d" },
	{
		slug: "p-e",
		peerDependencies: { "@fx/p-c": "1.0.0" },
		peerDependenciesMeta: { "@fx/p-c": { optional: true } },
	},
	{ slug: "p-skills", skillsOnly: true },
];

async function makeFixture(base) {
	const source = join(base, "source");
	const marker = join(base, "prepack-ran");
	for (const specification of specifications) {
		const directory = join(source, "packages", specification.slug);
		await mkdir(join(directory, "resources"), { recursive: true });
		await writeJson(join(directory, "package.json"), {
			name: `@fx/${specification.slug}`,
			version: "1.0.0",
			type: "module",
			files: [
				specification.skillsOnly ? "skills/**" : "index.js",
				"resources/**",
				"LICENSE",
				...(specification.bin ? ["worker.mjs"] : []),
			],
			bin: specification.bin,
			pi: specification.skillsOnly
				? { skills: ["./skills"] }
				: { extensions: ["./index.js"] },
			peerDependencies: { ...peers, ...specification.peerDependencies },
			peerDependenciesMeta: specification.peerDependenciesMeta,
			dependencies: specification.dependencies ?? {},
			devDependencies: specification.devDependencies ?? {},
			scripts: { prepack: "node prepack.mjs", postpack: "node prepack.mjs" },
		});
		if (specification.skillsOnly) {
			await mkdir(join(directory, "skills/review/references"), {
				recursive: true,
			});
			await writeFile(
				join(directory, "skills/review/SKILL.md"),
				"---\nname: review\ndescription: Review a change.\n---\nReview the change using references/checklist.md.\n",
			);
			await writeFile(
				join(directory, "skills/review/references/checklist.md"),
				"Check the declared behavior.\n",
			);
		} else {
			await writeFile(
				join(directory, "index.js"),
				`export default ${JSON.stringify(specification.slug)};\n`,
			);
		}
		if (specification.bin) {
			await writeFile(
				join(directory, "worker.mjs"),
				`#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(`${specification.slug}-worker`)} + "\\n");\n`,
				{ mode: 0o755 },
			);
		}
		await writeFile(
			join(directory, "resources/runtime.json"),
			`${JSON.stringify({ member: specification.slug })}\n`,
		);
		await writeFile(join(directory, "LICENSE"), "MIT\n");
		await writeFile(join(directory, "secret.txt"), "must not be packed\n");
		await writeFile(
			join(directory, "prepack.mjs"),
			`import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(specification.slug)} + "\\n");\n`,
		);
	}
	await writeJson(join(source, "package.json"), {
		name: "fx-root",
		version: "0.4.0-preview.1",
		private: true,
		type: "module",
		workspaces: ["packages/*"],
		pi: emptyPi,
		dependencies: {},
		devDependencies: { "@fx/p-d": "1.0.0" },
	});
	const env = await isolatedEnvironment(base);
	await mkdir(env.BUN_INSTALL_CACHE_DIR, { recursive: true });
	await run(
		"bun",
		[
			"install",
			"--lockfile-only",
			"--offline",
			"--omit",
			"peer",
			"--ignore-scripts",
		],
		{ cwd: source, env },
	);
	return { source, marker, env };
}

async function collectLinks(directory) {
	const links = [];
	const walk = async (current) => {
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const path = join(current, entry.name);
			const stats = await lstat(path);
			if (stats.isSymbolicLink()) {
				links.push({
					path,
					link: await readlink(path),
					target: await realpath(path),
				});
			} else if (stats.isDirectory()) await walk(path);
		}
	};
	await walk(directory);
	return links;
}

async function installedPackageNames(directory) {
	const names = new Set();
	const walk = async (current) => {
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const path = join(current, entry.name);
			if (entry.name === "node_modules" && entry.isDirectory()) {
				for (const child of await readdir(path, { withFileTypes: true })) {
					if (child.name.startsWith("@") && child.isDirectory()) {
						for (const scoped of await readdir(join(path, child.name), {
							withFileTypes: true,
						})) {
							if (scoped.isDirectory() || scoped.isSymbolicLink())
								names.add(`${child.name}/${scoped.name}`);
						}
					} else if (child.isDirectory() || child.isSymbolicLink())
						names.add(child.name);
				}
			}
			const stats = await lstat(path);
			if (stats.isDirectory()) await walk(path);
		}
	};
	await walk(directory);
	return names;
}

test(
	"createRelease rejects Windows before validating the destination",
	{ skip: !windows },
	async () => {
		await assert.rejects(createRelease("relative"), posixOnly);
	},
);

test(
	"release validates declared member prompts and themes without allowing resource-only packages",
	stagingOptions,
	async () => {
		const base = await mkdtemp(join(tmpdir(), "serraly-release-resources-"));
		try {
			const { source, env } = await makeFixture(base);
			const member = join(source, "packages/p-a");
			const manifestPath = join(member, "package.json");
			const manifest = await readJson(manifestPath);
			const prompt = "prompts/sample.md";
			const theme = "themes/sample.json";
			const pi = {
				extensions: ["./index.js"],
				prompts: ["./prompts/sample.md", "./prompts"],
				themes: ["./themes/sample.json", "./themes"],
			};
			const files = [...manifest.files, "prompts/**", "themes/**"];

			await mkdir(join(member, "prompts"), { recursive: true });
			await mkdir(join(member, "themes"), { recursive: true });
			await writeFile(join(member, prompt), "Example prompt\n");
			await writeJson(join(member, theme), { name: "example theme" });
			await writeJson(manifestPath, { ...manifest, files, pi });

			const releases = join(base, "releases");
			const output = join(releases, "valid");
			await createRelease(output, { root: source, env });
			const published = join(output, "packages/p-a");
			assert.deepEqual(
				(await readJson(join(published, "package.json"))).pi,
				pi,
			);
			assert.equal(
				await readFile(join(published, prompt), "utf8"),
				"Example prompt\n",
			);
			assert.deepEqual(await readJson(join(published, theme)), {
				name: "example theme",
			});

			const invalid = join(releases, "invalid");
			for (const { overrides, diagnostic } of [
				{
					overrides: { pi: { prompts: pi.prompts, themes: pi.themes } },
					diagnostic:
						/packages\/p-a\/package\.json must register at least one \.\/extension or \.\/skill entry/,
				},
				{
					overrides: { pi: { ...pi, prompts: ["./prompts/*.md"] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.prompts entry "\.\/prompts\/\*\.md"/,
				},
				{
					overrides: { pi: { ...pi, themes: ["./themes/[a-z].json"] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.themes entry "\.\/themes\/\[a-z\]\.json"/,
				},
				{
					overrides: { pi: { ...pi, prompts: ["./prompts/note.md\0"] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.prompts entry "\.\/prompts\/note\.md\\u0000"/,
				},
				{
					overrides: { pi: { ...pi, themes: ["./themes/theme.json\0"] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.themes entry "\.\/themes\/theme\.json\\u0000"/,
				},
				{
					overrides: { pi: { ...pi, prompts: [] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.prompts: \[\]/,
				},
				{
					overrides: { pi: { ...pi, themes: [] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.themes: \[\]/,
				},
				{
					overrides: { pi: { ...pi, themes: ["./themes/../other.json"] } },
					diagnostic:
						/packages\/p-a\/package\.json has invalid pi\.themes entry "\.\/themes\/\.\.\/other\.json"/,
				},
				{
					overrides: { files: [...manifest.files, "themes/**"] },
					diagnostic:
						/Packed @fx\/p-a pi\.prompts entry \.\/prompts\/sample\.md is missing/,
				},
				{
					overrides: { files: [...manifest.files, "prompts/**"] },
					diagnostic:
						/Packed @fx\/p-a pi\.themes entry \.\/themes\/sample\.json is missing/,
				},
			]) {
				await writeJson(manifestPath, { ...manifest, files, pi, ...overrides });
				await assert.rejects(
					createRelease(invalid, { root: source, env }),
					diagnostic,
				);
				assert.equal(await exists(invalid), false);
				assert.deepEqual(
					await readdir(releases),
					["valid"],
					"failed publication removes staging",
				);
			}
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	},
);

test(
	"publishes, relocates, and loads better-sqlite3 from the real workspace release",
	stagingOptions,
	async (t) => {
		const bunCacheDir =
			process.env.PI_SERRALY_BUN_CACHE_DIR ??
			process.env.BUN_INSTALL_CACHE_DIR ??
			(process.env.BUN_INSTALL
				? join(process.env.BUN_INSTALL, "install", "cache")
				: join(homedir(), ".bun/install/cache"));
		assert.ok(
			(await stat(bunCacheDir).catch(() => null))?.isDirectory(),
			"Real release integration requires an offline Bun cache at " +
				bunCacheDir,
		);
		for (const path of [
			"packages/pi-codex-conversion/dist/index.js",
			"packages/pi-agent-comms/dist/viewer/server.js",
			"packages/pi-ui/dist/index.ts",
		]) {
			assert.ok(
				await exists(join(repository, path)),
				"Run npm run build first; missing " + path,
			);
		}
		const base = await mkdtemp(join(tmpdir(), "serraly-release-sqlite-"));
		try {
			const output = join(base, "published");
			const env = await isolatedEnvironment(base, {
				BUN_INSTALL_CACHE_DIR: bunCacheDir,
			});
			await createRelease(output, { root: repository, env });

			const manifest = await readJson(join(repository, "package.json"));
			assert.deepEqual(
				(await readJson(join(output, "package.json"))).pi,
				emptyPi,
			);
			assert.deepEqual(
				await readFile(join(output, "bun.lock")),
				await readFile(join(repository, "bun.lock")),
			);
			const expectedMembers = {};
			for (const directory of await readdir(join(repository, "packages"), {
				withFileTypes: true,
			})) {
				if (!directory.isDirectory() || directory.name.startsWith("."))
					continue;
				const path = "packages/" + directory.name;
				const member = await readJson(join(repository, path, "package.json"));
				expectedMembers[member.name] = { version: member.version, path };
			}
			assert.equal(Object.keys(expectedMembers).length, 11);
			assert.deepEqual(await readJson(join(output, "release.json")), {
				version: manifest.version,
				members: expectedMembers,
			});
			assert.deepEqual(
				(await readJson(join(output, "packages/pi-pstack/package.json"))).pi,
				{ skills: ["./skills"] },
			);
			assert.ok(Object.hasOwn(expectedMembers, "@thelya/pi-extensions"));
			for (const asset of [
				"packages/pi-pstack/skills/poteto-mode/SKILL.md",
				"packages/pi-agent-comms/dist/viewer/server.js",
				"packages/pi-agent-comms/dist/viewer/web/index.html",
				"packages/pi-agent-comms/src/notes/history-search-worker.mjs",
				"packages/pi-codex-conversion/vendor/tree-sitter-bash/tree-sitter-bash.wasm",
				"packages/pi-extensions/extensions/pi-agent-comms.ts",
			]) {
				assert.ok(
					await exists(join(output, asset)),
					"Missing packed asset " + asset,
				);
			}
			const pins = Object.entries(manifest.dependencies).filter(([name]) =>
				name.startsWith("@howaboua/"),
			);
			assert.equal(pins.length, 5);
			for (const [name, version] of pins) {
				assert.equal(
					(await readJson(join(output, "node_modules", name, "package.json")))
						.version,
					version,
					name,
				);
			}
			const installed = await installedPackageNames(output);
			for (const excluded of [
				"@earendil-works/pi-coding-agent",
				"@earendil-works/pi-ai",
				"@earendil-works/pi-tui",
				"typescript",
				"oxlint",
				"oxfmt",
			]) {
				assert.equal(
					installed.has(excluded),
					false,
					excluded + " is not a production dependency",
				);
			}

			const outputReal = await realpath(output);
			const repositoryReal = await realpath(repository);
			const relocated = join(base, "renamed-release");
			await rename(output, relocated);
			assert.equal(await exists(output), false);
			assert.equal(
				await realpath(
					join(relocated, "node_modules/@howaboua/pi-codex-conversion"),
				),
				await realpath(join(relocated, "packages/pi-codex-conversion")),
			);
			const relocatedReal = await realpath(relocated);
			const links = await collectLinks(relocated);
			assert.ok(links.length > 0, "expected installed workspace links");
			for (const { path, link, target } of links) {
				assert.equal(isAbsolute(link), false, path);
				assert.ok(
					target.startsWith(relocatedReal + sep),
					path + " must resolve inside the relocated release",
				);
				for (const forbidden of [outputReal, repositoryReal]) {
					assert.ok(
						target !== forbidden && !target.startsWith(forbidden + sep),
						path,
					);
				}
			}

			const probe = await run(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`
					import { realpathSync } from "node:fs";
					import { createRequire } from "node:module";
					import { join } from "node:path";

					const require = createRequire(join(process.cwd(), "package.json"));
					const entryReal = realpathSync(require.resolve("better-sqlite3"));
					const Database = require("better-sqlite3");
					const db = new Database(":memory:");
					let row;
					try {
						db.exec("CREATE TABLE probe (value TEXT NOT NULL)");
						db.prepare("INSERT INTO probe (value) VALUES (?)").run("release-probe");
						row = db.prepare("SELECT sqlite_version() AS sqlite, value FROM probe").get();
					} finally {
						db.close();
					}
					const addons = Object.keys(require.cache)
						.filter((path) => path.endsWith(".node")).map((path) => realpathSync(path));
					console.log(JSON.stringify({ entryReal, row, addons }));
				`,
				],
				{
					cwd: join(relocated, "packages/pi-agent-comms"),
					env,
					timeout: 15_000,
				},
			);
			const { entryReal, row, addons } = JSON.parse(probe.stdout);
			assert.ok(entryReal.startsWith(relocatedReal + sep), entryReal);
			assert.ok(addons.length > 0, "SQLite probe must load a native addon");
			for (const addon of addons) {
				assert.ok(addon.startsWith(relocatedReal + sep), addon);
				t.diagnostic("Relocated better-sqlite3 native addon: " + addon);
			}
			assert.equal(row.value, "release-probe");
			assert.match(row.sqlite, /^\d+\.\d+\.\d+/);
			t.diagnostic("Relocated SQLite version: " + row.sqlite);
			assert.equal(await exists(join(env.HOME, ".pi")), false);
			assert.equal(await exists(join(env.HOME, ".config/pi")), false);
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	},
);

describe("release", { concurrency: true }, () => {
	test(
		"createRelease publishes one packed, production-only, relocatable offline release",
		stagingOptions,
		async () => {
			const base = await mkdtemp(join(tmpdir(), "serraly-release-"));
			try {
				const { source, marker, env } = await makeFixture(base);
				const output = join(base, "releases", "0.4.0-preview.1");

				await assert.rejects(
					createRelease("relative/release", { root: source, env }),
					/absolute path/,
				);
				await assert.rejects(
					createRelease(join(source, "release"), { root: source, env }),
					/outside the development tree/,
				);
				assert.equal(await exists(join(base, "relative")), false);
				assert.equal(await exists(join(source, "release")), false);
				const existingEmpty = join(base, "releases", "existing-empty");
				await mkdir(existingEmpty, { recursive: true });
				await assert.rejects(
					createRelease(existingEmpty, { root: source, env }),
					/already exists/,
				);
				assert.deepEqual(
					await readdir(existingEmpty),
					[],
					"an existing empty destination is never replaced",
				);

				const result = await createRelease(output, { root: source, env });
				assert.equal(result.path, output);
				assert.equal(
					await exists(join(source, "node_modules")),
					false,
					"release installs only into its staged copy",
				);
				assert.equal(
					await exists(marker),
					false,
					"release never runs prepack or build scripts",
				);

				const sourceManifest = await readJson(join(source, "package.json"));
				const releaseManifest = await readJson(join(output, "package.json"));
				assert.deepEqual(
					releaseManifest,
					sourceManifest,
					"release keeps the full locked root manifest",
				);
				assert.deepEqual(releaseManifest.pi, emptyPi);
				assert.deepEqual(releaseManifest.workspaces, ["packages/*"]);
				assert.deepEqual(releaseManifest.dependencies, {});
				assert.deepEqual(releaseManifest.devDependencies, {
					"@fx/p-d": "1.0.0",
				});
				assert.equal(
					await readFile(join(output, "bun.lock"), "utf8"),
					await readFile(join(source, "bun.lock"), "utf8"),
				);

				const expectedMembers = Object.fromEntries(
					specifications.map(({ slug }) => [
						`@fx/${slug}`,
						{ version: "1.0.0", path: `packages/${slug}` },
					]),
				);
				const record = await readJson(join(output, "release.json"));
				assert.deepEqual(record, {
					version: "0.4.0-preview.1",
					members: expectedMembers,
				});
				assert.deepEqual(result.members, expectedMembers);

				for (const { slug, skillsOnly } of specifications) {
					const directory = join(output, "packages", slug);
					if (skillsOnly) {
						assert.deepEqual(
							(await readJson(join(directory, "package.json"))).pi,
							{ skills: ["./skills"] },
						);
						assert.equal(
							await exists(join(directory, "index.js")),
							false,
							"skills-only members need no extension entry",
						);
						assert.equal(
							await readFile(join(directory, "skills/review/SKILL.md"), "utf8"),
							await readFile(
								join(source, "packages", slug, "skills/review/SKILL.md"),
								"utf8",
							),
						);
						assert.equal(
							await readFile(
								join(directory, "skills/review/references/checklist.md"),
								"utf8",
							),
							"Check the declared behavior.\n",
						);
					} else {
						assert.equal(
							await readFile(join(directory, "index.js"), "utf8"),
							`export default ${JSON.stringify(slug)};\n`,
						);
					}
					assert.deepEqual(
						await readJson(join(directory, "resources/runtime.json")),
						{ member: slug },
					);
					assert.equal(
						await readFile(join(directory, "LICENSE"), "utf8"),
						"MIT\n",
					);
					assert.equal(
						await exists(join(directory, "secret.txt")),
						false,
						"files allowlist excludes secrets",
					);
					assert.equal(
						await exists(join(directory, "prepack.mjs")),
						false,
						"scripts outside the allowlist are not packed",
					);
				}

				const links = await collectLinks(output);
				const releaseReal = await realpath(output);
				for (const link of links) {
					assert.equal(
						isAbsolute(link.link),
						false,
						`relocatable relative link: ${link.path}`,
					);
					assert.ok(
						link.target === releaseReal ||
							link.target.startsWith(`${releaseReal}${sep}`),
						`link stays inside: ${link.path}`,
					);
					assert.equal(
						link.target === source || link.target.startsWith(`${source}${sep}`),
						false,
						`link never reaches the development tree: ${link.path}`,
					);
				}
				const localDependencies = new Set();
				for (const link of links.filter(
					({ path }) =>
						path.includes(`${sep}node_modules${sep}`) &&
						!path.includes(`${sep}.bin${sep}`),
				)) {
					localDependencies.add(
						(await readJson(join(link.target, "package.json"))).name,
					);
				}
				assert.deepEqual(
					[...localDependencies].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
					["@fx/p-a", "@fx/p-c", "@fx/p-e", "@fx/p-prod"],
					"runtime dependencies and supplied workspace peers remain importable",
				);
				const installed = await installedPackageNames(output);
				for (const excluded of [
					"@fx/p-c-dev",
					"@fx/p-d",
					"@earendil-works/pi-ai",
					"@earendil-works/pi-coding-agent",
					"@earendil-works/pi-tui",
					"typebox",
				]) {
					assert.equal(
						installed.has(excluded),
						false,
						`${excluded} must not be installed`,
					);
				}

				const releaseRecord = await readFile(
					join(output, "release.json"),
					"utf8",
				);
				await assert.rejects(
					createRelease(output, { root: source, env }),
					/already exists/,
				);
				assert.equal(
					await readFile(join(output, "release.json"), "utf8"),
					releaseRecord,
					"a live release is immutable",
				);
				assert.deepEqual(
					(await readdir(join(base, "releases"))).filter((name) =>
						name.startsWith(".pi-serraly-release-"),
					),
					[],
				);

				const relocated = join(base, "relocated");
				await rename(output, relocated);
				assert.equal(
					await readFile(
						join(
							relocated,
							"packages/p-skills/skills/review/references/checklist.md",
						),
						"utf8",
					),
					"Check the declared behavior.\n",
					"skill references remain available after relocation",
				);
				const relocatedReal = await realpath(relocated);
				for (const link of await collectLinks(relocated)) {
					assert.equal(isAbsolute(link.link), false);
					assert.ok(
						link.target === relocatedReal ||
							link.target.startsWith(`${relocatedReal}${sep}`),
						`relocated link: ${link.path}`,
					);
					assert.equal(
						link.target === output || link.target.startsWith(`${output}${sep}`),
						false,
						"relocation rewires every link",
					);
				}
				const imported = await run(
					process.execPath,
					[
						"--input-type=module",
						"-e",
						"import('@fx/p-a').then((module) => process.stdout.write(module.default))",
					],
					{ cwd: join(relocated, "packages/p-b"), env, timeout: 30_000 },
				);
				assert.equal(
					imported.stdout,
					"p-a",
					"the relocated production dependency graph is usable",
				);
				const peer = await run(
					process.execPath,
					[
						"--input-type=module",
						"-e",
						"import('@fx/p-c').then((module) => process.stdout.write(module.default))",
					],
					{ cwd: join(relocated, "packages/p-e"), env, timeout: 30_000 },
				);
				assert.equal(
					peer.stdout,
					"p-c",
					"a supplied optional peer remains importable after relocation",
				);

				const workerLink = join(
					relocated,
					"node_modules",
					".bin",
					"fx-p-b-worker",
				);
				const workerTarget = await realpath(workerLink);
				assert.equal(
					workerTarget,
					join(relocatedReal, "packages/p-b/worker.mjs"),
					"a declared member bin resolves to its packed payload after relocation",
				);
				const worker = await run(process.execPath, [workerTarget], {
					cwd: join(relocated, "packages/p-b"),
					env,
					timeout: 30_000,
				});
				assert.equal(
					worker.stdout,
					"p-b-worker\n",
					"the relocated member bin remains executable",
				);

				assert.equal(
					await exists(join(env.HOME, ".pi")),
					false,
					"release does not touch Pi settings",
				);
				assert.equal(
					await exists(join(env.HOME, ".config/pi")),
					false,
					"release does not touch Pi config",
				);
			} finally {
				await rm(base, { recursive: true, force: true });
			}
		},
	);

	test(
		"release validates packed skill payload without relaxing extension requirements",
		stagingOptions,
		async () => {
			const base = await mkdtemp(join(tmpdir(), "serraly-release-skills-"));
			try {
				const { source, env } = await makeFixture(base);
				const output = join(base, "releases", "invalid");
				const manifestPath = join(source, "packages/p-skills/package.json");
				const manifest = await readJson(manifestPath);

				manifest.pi.extensions = [];
				await writeJson(manifestPath, manifest);
				await assert.rejects(
					createRelease(output, { root: source, env }),
					/must register at least one \.\/extension entry/,
				);

				manifest.pi.extensions = ["./missing.js"];
				await writeJson(manifestPath, manifest);
				await assert.rejects(
					createRelease(output, { root: source, env }),
					/missing extension entry \.\/missing\.js/,
				);

				delete manifest.pi.extensions;
				manifest.files = ["resources/**", "LICENSE"];
				await writeJson(manifestPath, manifest);
				await assert.rejects(
					createRelease(output, { root: source, env }),
					/missing skill directory \.\/skills/,
				);

				manifest.files = [
					"skills/review/references/**",
					"resources/**",
					"LICENSE",
				];
				await writeJson(manifestPath, manifest);
				await assert.rejects(
					createRelease(output, { root: source, env }),
					/no SKILL\.md in skill directory \.\/skills/,
				);

				assert.equal(
					await exists(output),
					false,
					"invalid payloads never publish a release",
				);
				assert.deepEqual(
					await readdir(join(base, "releases")),
					[],
					"failed release staging is removed",
				);
			} finally {
				await rm(base, { recursive: true, force: true });
			}
		},
	);

	test(
		"concurrent publications cannot replace a reserved destination",
		stagingOptions,
		async () => {
			const base = await mkdtemp(join(tmpdir(), "serraly-release-race-"));
			try {
				const { source, marker, env } = await makeFixture(base);
				const output = join(base, "releases", "0.4.0-preview.1");
				const outcomes = await Promise.allSettled([
					createRelease(output, { root: source, env }),
					createRelease(output, { root: source, env }),
				]);
				const successes = outcomes.filter(
					(outcome) => outcome.status === "fulfilled",
				);
				const failures = outcomes.filter(
					(outcome) => outcome.status === "rejected",
				);
				assert.equal(
					successes.length,
					1,
					"exactly one concurrent publication wins",
				);
				assert.equal(failures.length, 1, "the other publication is rejected");
				assert.match(failures[0].reason.message, /already exists|immutable/);
				assert.equal(
					(await readJson(join(output, "release.json"))).version,
					"0.4.0-preview.1",
				);
				assert.equal(await exists(marker), false);
				assert.deepEqual(
					(await readdir(join(base, "releases"))).filter((name) =>
						name.startsWith(".pi-serraly-release-"),
					),
					[],
				);
			} finally {
				await rm(base, { recursive: true, force: true });
			}
		},
	);

	test("the CLI defaults to the versioned user release path and rejects non-absolute or in-tree outputs", async () => {
		const base = await mkdtemp(join(tmpdir(), "serraly-release-cli-"));
		try {
			const source = join(base, "source");
			const home = join(base, "home");
			await mkdir(source, { recursive: true });
			await writeJson(join(source, "package.json"), {
				name: "fixture",
				version: "0.4.0-preview.1",
				private: true,
			});
			assert.deepEqual(await releaseTarget([], { root: source, home }), {
				output: join(home, ".local/share/pi-Serraly/releases/0.4.0-preview.1"),
			});
			assert.deepEqual(
				await releaseTarget(["--output", join(base, "elsewhere")], {
					root: source,
					home,
				}),
				{
					output: join(base, "elsewhere"),
				},
			);
			await assert.rejects(
				releaseTarget(["--output", "relative"], { root: source, home }),
				/absolute path/,
			);
			await assert.rejects(
				releaseTarget(["--nope"], { root: source, home }),
				/Usage/,
			);
			await assert.rejects(
				releaseTarget(["--output"], { root: source, home }),
				/Usage/,
			);

			const env = await isolatedEnvironment(base);
			const relative = spawnSync(
				process.execPath,
				[cli, "--output", "relative"],
				{ cwd: repository, env, encoding: "utf8" },
			);
			assert.notEqual(relative.status, 0);
			assert.match(relative.stderr, /absolute path/);
			const inside = spawnSync(
				process.execPath,
				[cli, "--output", join(repository, "release-should-not-exist")],
				{
					cwd: repository,
					env,
					encoding: "utf8",
				},
			);
			assert.notEqual(inside.status, 0);
			assert.match(
				inside.stderr,
				windows ? posixOnly : /outside the development tree/,
			);
			assert.equal(
				await exists(join(repository, "release-should-not-exist")),
				false,
			);
			assert.equal(await exists(join(env.HOME, ".pi")), false);
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	});
});
