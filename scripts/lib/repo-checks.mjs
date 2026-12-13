import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { bundledCodexToolBinaries } from "../../packages/pi-codex-conversion/scripts/bundled-codex-tool-binaries.mjs";
import { checkNoTestSourceReads } from "./test-source-reads.mjs";
import { parseSources } from "./typescript-ast.mjs";
import { resolveNpmCommand, root, runIsolated } from "./workspace.mjs";

export { checkNoTestSourceReads };

async function readJson(path) {
	return JSON.parse(await readFile(path, "utf8"));
}

function assertExact(actual, expected, label) {
	if (!Array.isArray(actual)) throw new Error(`${label}: expected an array`);
	const present = new Set(actual);
	const required = new Set(expected);
	const missing = expected.filter((entry) => !present.has(entry));
	const extra = [...present].filter((entry) => !required.has(entry));
	const problems = [];
	if (missing.length) problems.push(`missing: ${missing.join(", ")}`);
	if (extra.length) problems.push(`unexpected: ${extra.join(", ")}`);
	if (present.size !== actual.length) problems.push("duplicate entries");
	if (required.size !== expected.length)
		problems.push("duplicate expected entries");
	if (problems.length) throw new Error(`${label}: ${problems.join("; ")}`);
}

function checkProvenance(markdown, versions, label) {
	const rows = [];
	for (const [index, line] of markdown.split(/\r?\n/).entries()) {
		const [, nameCell, versionCell] = line.split("|");
		const name = nameCell?.trim().replace(/^\x60|\x60$/g, "");
		if (
			!line.startsWith("|") ||
			!/^(?:@(?:howaboua|thelya)\/)?pi-[a-z0-9-]+$/.test(name ?? "")
		)
			continue;
		const version = versionCell?.split(/[;；(（]/, 1)[0].trim();
		rows.push(name);
		if (versions.has(name) && version !== versions.get(name))
			throw new Error(
				`${label}:${index + 1}: ${name} is documented as ${version}; expected ${versions.get(name)}`,
			);
	}
	assertExact(rows, [...versions.keys()], label);
}

function memberExtension(manifest, directory) {
	const entries = manifest.pi?.extensions;
	if (
		!Array.isArray(entries) ||
		entries.length !== 1 ||
		typeof entries[0] !== "string"
	)
		throw new Error(
			`${directory}/package.json: expected one Pi extension entry`,
		);
	const entry = posix.join(directory, entries[0]);
	if (posix.isAbsolute(entries[0]) || !entry.startsWith(`${directory}/`))
		throw new Error(
			`${directory}/package.json: extension entry must stay in the package`,
		);
	return entry;
}

function checkForwarder(source, member) {
	const [statement] = source.statements;
	const clause =
		statement && ts.isExportDeclaration(statement) && statement.exportClause;
	if (
		source.statements.length === 1 &&
		clause &&
		ts.isNamedExports(clause) &&
		!statement.isTypeOnly &&
		clause.elements.length === 1
	) {
		const [entry] = clause.elements;
		const specifier = statement.moduleSpecifier;
		if (
			!entry.isTypeOnly &&
			entry.name.text === "default" &&
			(!entry.propertyName || entry.propertyName.text === "default") &&
			specifier &&
			ts.isStringLiteral(specifier) &&
			specifier.text === member
		)
			return;
	}
	throw new Error(
		`packages/pi-extensions/extensions/${basename(source.fileName)}: expected a default re-export from ${member}`,
	);
}

function checkRuntimeAssertions(source, entryPaths, directories) {
	const label = "test/integration/runtime.test.mjs";
	const declaration = source.statements
		.filter(ts.isVariableStatement)
		.flatMap((statement) => statement.declarationList.declarations)
		.find(
			({ name }) => ts.isIdentifier(name) && name.text === "extensionEntries",
		);
	let entryArray = declaration?.initializer;
	if (
		entryArray &&
		ts.isCallExpression(entryArray) &&
		ts.isPropertyAccessExpression(entryArray.expression) &&
		entryArray.expression.name.text === "sort"
	)
		entryArray = entryArray.expression.expression;

	function readPaths(node, description) {
		if (
			node &&
			ts.isArrayLiteralExpression(node) &&
			node.elements.every(ts.isStringLiteral)
		)
			return node.elements.map(({ text }) => text);
		throw new Error(`${label}: expected a literal array for ${description}`);
	}
	assertExact(
		readPaths(entryArray, "extensionEntries"),
		entryPaths,
		`${label}: extensionEntries`,
	);

	let extensionAssertions = 0;
	const directoryAssertions = [];
	function visit(node) {
		if (
			ts.isCallExpression(node) &&
			node.expression.getText() === "assert.deepEqual"
		) {
			const [actual, expected] = node.arguments;
			if (
				actual &&
				expected &&
				ts.isCallExpression(actual) &&
				actual.expression.getText() === "report.extensions.map" &&
				ts.isIdentifier(expected) &&
				expected.text === "extensionEntries"
			)
				extensionAssertions++;
			if (actual?.getText() === "report.packageDirectories")
				directoryAssertions.push(expected);
		}
		node.forEachChild(visit);
	}
	visit(source);
	if (extensionAssertions !== 1 || directoryAssertions.length !== 1)
		throw new Error(
			`${label}: expected one extension entry assertion and one package directory assertion`,
		);
	const expected = readPaths(directoryAssertions[0], "package directories");
	const sorted = directories.toSorted();
	if (
		expected.length !== sorted.length ||
		expected.some((directory, index) => directory !== sorted[index])
	)
		throw new Error(
			`${label}: package directories must match manifest directories in code-unit order`,
		);
}

function assertEmptyRootResources(manifest) {
	for (const key of ["extensions", "skills", "prompts", "themes"]) {
		if (!Array.isArray(manifest.pi?.[key]) || manifest.pi[key].length !== 0) {
			throw new Error(
				`Root package.json must declare an empty pi.${key} array`,
			);
		}
	}
}

export async function checkManifestAlignment({
	rootDir,
	rootManifest,
	workspacePackages,
}) {
	assertExact(
		rootManifest.workspaces,
		["packages/*"],
		"package.json workspaces",
	);
	const standalone = workspacePackages.filter(
		({ name }) => name !== "pi-extensions" && name !== "pi-pstack",
	);
	const skills = workspacePackages.find(({ name }) => name === "pi-pstack")
		?.manifest.pi;
	if (
		workspacePackages.length !== 13 ||
		standalone.length !== 11 ||
		!workspacePackages.some(({ name }) => name === "pi-extensions") ||
		!Array.isArray(skills?.skills) ||
		!skills.skills.length ||
		["extensions", "prompts", "themes"].some((key) => skills[key]?.length)
	) {
		throw new Error(
			"Expected 13 workspace packages: pi-extensions, skills-only pi-pstack, and eleven standalone extensions",
		);
	}

	const aggregateDir = join(rootDir, "packages/pi-extensions");
	const aggregate = await readJson(join(aggregateDir, "package.json"));
	const pinned = Object.entries(rootManifest.dependencies ?? {});
	if (
		pinned.length !== 4 ||
		pinned.some(
			([name, version]) =>
				!/^@howaboua\/pi-[a-z0-9-]+$/.test(name) ||
				typeof version !== "string" ||
				!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version),
		)
	)
		throw new Error(
			"package.json: expected four exact @howaboua npm extension pins",
		);
	assertExact(
		Object.entries(aggregate.dependencies ?? {}).map(
			([name, spec]) => `${name} ${spec}`,
		),
		[
			...standalone.map(({ manifest }) => `${manifest.name} workspace:*`),
			...pinned.map(([name, version]) => `${name} ${version}`),
		],
		"packages/pi-extensions/package.json dependencies",
	);
	const conversion = standalone.find(
		({ name }) => name === "pi-codex-conversion",
	)?.manifest;
	const legacyConversion = "@howaboua/pi-codex-conversion";
	const alias = `npm:${conversion?.name}@${conversion?.version}`;
	for (const [path, manifest] of [
		["package.json", rootManifest],
		["packages/pi-extensions/package.json", aggregate],
	]) {
		if (manifest.optionalDependencies?.[legacyConversion] !== alias)
			throw new Error(
				`${path}: expected optional ${legacyConversion} alias to ${alias}`,
			);
	}

	const members = [
		...standalone.map(({ name, manifest }) => ({
			slug: name,
			manifest,
			directory: `packages/${name}`,
		})),
		...(await Promise.all(
			pinned.map(async ([name, version]) => {
				const directory = `node_modules/${name}`;
				const manifest = await readJson(
					join(rootDir, directory, "package.json"),
				);
				if (manifest.name !== name || manifest.version !== version)
					throw new Error(
						`${directory}/package.json: expected installed ${name}@${version}`,
					);
				return { slug: name.split("/")[1], manifest, directory };
			}),
		)),
	];

	const expectedForwarders = members.map(({ slug }) => `${slug}.ts`);
	const forwarding = (await readdir(join(aggregateDir, "extensions"))).filter(
		(file) => file.endsWith(".ts"),
	);
	assertExact(
		forwarding,
		expectedForwarders,
		"packages/pi-extensions/extensions",
	);
	assertExact(
		aggregate.pi?.extensions,
		expectedForwarders.map((file) => `./extensions/${file}`),
		"packages/pi-extensions/package.json pi.extensions",
	);

	const [rootProvenance, [runtime, ...forwarders]] = await Promise.all([
		readFile(join(rootDir, "UPSTREAM.md"), "utf8"),
		parseSources([
			join(rootDir, "test/integration/runtime.test.mjs"),
			...expectedForwarders.map((file) =>
				join(aggregateDir, "extensions", file),
			),
		]),
	]);
	checkProvenance(
		rootProvenance,
		new Map([
			...workspacePackages.map(({ manifest }) => [
				manifest.name,
				manifest.version,
			]),
			...pinned,
		]),
		"UPSTREAM.md",
	);
	for (const [index, source] of forwarders.entries())
		checkForwarder(source, members[index].manifest.name);
	checkRuntimeAssertions(
		runtime,
		members.map(({ manifest, directory }) =>
			memberExtension(manifest, directory),
		),
		[...members.map(({ directory }) => directory), "packages/pi-pstack"],
	);
}

const allowedHomes = new Set([
	"runner",
	"runneradmin",
	"you",
	"user",
	"username",
	"example",
]);
// Consume HTTP(S) links as a unit without changing the offsets in binary scans.
const homePaths =
	/https?:\/\/[^\s\p{C}"'`<>]+|([a-z]:[/\\]{1,2}users[/\\]{1,2}|\/(?:Users|home)\/)/giu;
const quotedHomeComponents = {
	'"': /[^/\\\p{C}\u2028\u2029"]+/uy,
	"'": /[^/\\\p{C}\u2028\u2029']+/uy,
	"`": /[^/\\\p{C}\u2028\u2029`]+/uy,
};
const unquotedHomeComponent = /[^/\\\s\p{C}"'`<>]+/uy;

const nativeMagic = {
	// Mach-O and Fat Mach-O, 32-bit and 64-bit, in both byte orders.
	darwin: [
		"feedface",
		"cefaedfe",
		"feedfacf",
		"cffaedfe",
		"cafebabe",
		"bebafeca",
		"cafebabf",
		"bfbafeca",
	],
	linux: ["7f454c46"],
	win32: ["4d5a"],
};

// Existing PCC apply_patch binaries only. Rebuild with --remap-path-prefix
// and retire the matching entries when publishing clean binaries.
const applyPatchPathDebt = new Map([
	[
		"darwin-arm64/apply_patch",
		"09979026e1c8cdbd3095352bc541bc0fa9b4a4eb631c21549b493b8d92661ac2",
	],
	[
		"darwin-x64/apply_patch",
		"5433e4f7ce9e50298110274ad6e2ce61e71cf26b60050f8cdd634fad617c0757",
	],
	[
		"linux-arm64/apply_patch",
		"f56bd2b078866a7318f672080e4c1a1a03ceb71c8b0cb78eb686f748b3c33678",
	],
	[
		"linux-x64/apply_patch",
		"b3879d3d15f55b4e6d5a1e121dd6ce3592c32da5e9e3ca877101d226db436eeb",
	],
	[
		"win32-arm64/apply_patch.exe",
		"d6c0f84593f4857e545139804eb4c98c6f92153f3005f957436a46dcc106e461",
	],
	[
		"win32-x64/apply_patch.exe",
		"9d03789b87348f19ac9049e6760e8a2ae2cc509046f5ee31397e73cc77afa63b",
	],
]);

function firstPrivatePath(text) {
	for (const match of text.matchAll(homePaths)) {
		const prefix = match[1];
		if (prefix === undefined) continue;
		const quote = text[match.index - 1];
		const component = quotedHomeComponents[quote] ?? unquotedHomeComponent;
		component.lastIndex = match.index + prefix.length;
		const home = component.exec(text)?.[0];
		if (home && !allowedHomes.has(home.toLowerCase())) return match.index;
	}
}

async function checkPackedPath(pkg, path, platform) {
	const label = `packages/${pkg.name}/${path}`;
	const bytes = await readFile(join(pkg.directory, path));
	if (platform) {
		const magic = bytes.toString("hex", 0, 4);
		if (!nativeMagic[platform].some((expected) => magic.startsWith(expected)))
			throw new Error(`${label}: invalid ${platform} binary header`);
	}
	const text = isUtf8(bytes) && !bytes.includes(0);
	let offset;
	if (text) {
		const utf8 = bytes.toString("utf8");
		const at = firstPrivatePath(utf8);
		if (at !== undefined)
			throw new Error(
				`${label}:${utf8.slice(0, at).split(/\r\n?|\n/).length}: private absolute home path in packed text`,
			);
	} else {
		offset = firstPrivatePath(bytes.toString("latin1"));
		for (
			let alignment = 0;
			offset === undefined && alignment < 2;
			alignment++
		) {
			const index = firstPrivatePath(bytes.toString("utf16le", alignment));
			if (index !== undefined) offset = 2 * index + alignment;
		}
	}
	const debtPrefix = "src/tools/apply-patch/bin/";
	const sha =
		pkg.name === "pi-codex-conversion" && path.startsWith(debtPrefix)
			? applyPatchPathDebt.get(path.slice(debtPrefix.length))
			: undefined;
	if (sha !== undefined) {
		if (text || createHash("sha256").update(bytes).digest("hex") !== sha)
			throw new Error(
				`${label}: retained binary does not match the pinned path-debt SHA-256`,
			);
	} else if (offset !== undefined) {
		throw new Error(
			`${label} (byte ${offset}): private absolute home path in unpinned packed binary`,
		);
	}
}

export async function checkPacklistsAndPaths({ workspacePackages }) {
	const npm = await resolveNpmCommand([
		"pack",
		"--dry-run",
		"--json",
		"--ignore-scripts",
		"--offline",
		"--workspaces=false",
	]);
	const results = await Promise.allSettled(
		workspacePackages.map(async (pkg) => {
			const label = `packages/${pkg.name}/package.json`;
			if (!Array.isArray(pkg.manifest.files) || !pkg.manifest.files.length)
				throw new Error(`${label}: expected a nonempty files allowlist`);
			if (
				typeof pkg.manifest.license !== "string" ||
				!pkg.manifest.license.trim()
			)
				throw new Error(`${label}: expected a license`);
			const { stdout } = await runIsolated(npm.command, npm.args, {
				cwd: pkg.directory,
			});
			const pack = JSON.parse(stdout);
			if (
				!Array.isArray(pack) ||
				pack.length !== 1 ||
				pack[0].name !== pkg.manifest.name ||
				pack[0].version !== pkg.manifest.version ||
				!Array.isArray(pack[0].files) ||
				!pack[0].files.every(({ path }) => typeof path === "string")
			)
				throw new Error(
					`${label}: npm pack did not report one packlist for this package`,
				);
			const paths = pack[0].files.map(({ path }) => path);
			const required = ["LICENSE"];
			const platformByPath = new Map();
			if (pkg.name === "pi-codex-conversion") {
				for (const {
					platformArch,
					path,
					provenancePath,
				} of bundledCodexToolBinaries) {
					required.push(path);
					if (provenancePath) required.push(provenancePath);
					platformByPath.set(path, platformArch.split("-")[0]);
				}
			}
			const packed = new Set(paths);
			const missing = required.filter((path) => !packed.has(path));
			if (missing.length)
				throw new Error(`${label}: packlist is missing ${missing.join(", ")}`);
			const instructions = paths.filter((path) =>
				/(?:^|\/)AGENTS\.md$/.test(path),
			);
			if (instructions.length)
				throw new Error(
					`${label}: packlist includes ${instructions.join(", ")}`,
				);
			for (const path of paths)
				await checkPackedPath(pkg, path, platformByPath.get(path));
			return paths.length;
		}),
	);
	// Wait for every isolated npm process to clean up before reporting a failure.
	let packedFiles = 0;
	for (const result of results) {
		if (result.status === "rejected") throw result.reason;
		packedFiles += result.value;
	}
	return packedFiles;
}

export async function checkPccOfflineAssets({ rootDir }) {
	const cwd = join(rootDir, "packages/pi-codex-conversion");
	await runIsolated(
		process.execPath,
		["scripts/verify-codex-tool-binaries.mjs"],
		{ cwd, echo: true },
	);
	await runIsolated(
		process.execPath,
		[fileURLToPath(new URL("./pcc-host-assets.mjs", import.meta.url))],
		{ cwd, echo: true },
	);
}

export async function runRepoChecks({ workspacePackages, onTiming }) {
	const rootManifest = await readJson(join(root, "package.json"));
	const gates = [
		["root Pi resources", () => assertEmptyRootResources(rootManifest)],
		[
			"manifest alignment",
			() =>
				checkManifestAlignment({
					rootDir: root,
					rootManifest,
					workspacePackages,
				}),
		],
		[
			"packlists and private paths",
			() => checkPacklistsAndPaths({ workspacePackages }),
		],
		["test source reads", () => checkNoTestSourceReads({ rootDir: root })],
		["PCC offline assets", () => checkPccOfflineAssets({ rootDir: root })],
	];
	for (const [name, check] of gates) {
		const start = performance.now();
		await check();
		onTiming?.(name, performance.now() - start);
	}
}
