import {
	existsSync,
	readdirSync,
	realpathSync,
	watch,
	type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, matchesGlob, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CONFIG_DIR_NAME,
	getAgentDir,
	getPackageDir,
	loadSkillsFromDir,
	parseArgs,
	SettingsManager,
	type ExtensionContext,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import { isWithin } from "./shared/skill-files.js";

interface Source {
	root: string;
	scope: "project" | "user";
	agents: boolean;
	filters: readonly string[];
}

function standardCli() {
	const entry = process.argv[1];
	if (!entry || !existsSync(entry)) return false;
	const executable = realpathSync(entry);
	const pkg = getPackageDir();
	return (
		executable === join(pkg, "dist", "bundle", "cli.js") ||
		(executable === process.execPath &&
			executable === join(pkg, process.platform === "win32" ? "pi.exe" : "pi"))
	);
}

function sourcesFor(ctx: ExtensionContext) {
	const agentDir = getAgentDir();
	const projectTrusted = ctx.isProjectTrusted();
	const settings = SettingsManager.create(ctx.cwd, agentDir, {
		projectTrusted,
	});
	if (settings.drainErrors().length) return [];
	const sources: Source[] = [];
	const userAgents = join(homedir(), ".agents", "skills");
	if (projectTrusted) {
		const filters = settings.getProjectSettings().skills ?? [];
		sources.push({
			root: join(ctx.cwd, CONFIG_DIR_NAME, "skills"),
			scope: "project",
			agents: false,
			filters,
		});
		for (let dir = ctx.cwd; ; dir = dirname(dir)) {
			const root = join(dir, ".agents", "skills");
			if (root !== userAgents)
				sources.push({ root, scope: "project", agents: true, filters });
			if (existsSync(join(dir, ".git")) || dir === dirname(dir)) break;
		}
	}
	const filters = settings.getGlobalSettings().skills ?? [];
	sources.push(
		{ root: join(agentDir, "skills"), scope: "user", agents: false, filters },
		{ root: userAgents, scope: "user", agents: true, filters },
	);
	return sources;
}

// Pi applies auto-source overrides relative to the owning .pi or .agents directory.
function enabled(skill: Skill, { root, agents, filters }: Source) {
	const declared = basename(skill.filePath) === "SKILL.md";
	if (agents && !declared && skill.baseDir === root) return false;
	const candidates = declared
		? [skill.filePath, skill.baseDir]
		: [skill.filePath];
	const paths = candidates.flatMap((path) => [
		path,
		relative(dirname(root), path),
	]);
	let excluded = false;
	let included = false;
	for (const entry of filters) {
		if (!/^[!+-]/.test(entry)) continue;
		let pattern = entry.slice(1);
		if (pattern.startsWith("~/")) pattern = join(homedir(), pattern.slice(2));
		if (pattern.startsWith("file://")) pattern = fileURLToPath(pattern);
		if (entry.startsWith("!")) {
			if (
				paths.some(
					(path) =>
						matchesGlob(path, pattern) || matchesGlob(basename(path), pattern),
				)
			)
				excluded = true;
		} else if (
			paths.includes(pattern.replace(/^\.\//, "").replaceAll("/", sep))
		) {
			if (entry.startsWith("-")) return false;
			included = true;
		}
	}
	return included || !excluded;
}

export interface SourceUpdate {
	readonly skills: Skill[];
	covers(path: string): boolean;
}

function loadSource(source: Source): SourceUpdate {
	const { root, scope, agents } = source;
	const { skills } = loadSkillsFromDir({ dir: root, source: scope });
	const deferred: string[] = [];

	// Pi's directory loader accepts loose Markdown only in the directory passed to it.
	// .agents accepts it below the root instead, stopping at each SKILL.md package.
	function visit(dir: string) {
		const entries = readdirSync(dir, { withFileTypes: true });
		const hasIgnoreFile = entries.some((entry) =>
			[".gitignore", ".ignore", ".fdignore"].includes(entry.name),
		);
		if (!hasIgnoreFile && entries.some((entry) => entry.name === "SKILL.md"))
			return;
		if (dir !== root && entries.some((entry) => entry.name.endsWith(".md"))) {
			const loaded = loadSkillsFromDir({ dir, source: scope });
			for (const skill of loaded.skills) {
				if (skill.baseDir !== dir) continue;
				if (basename(skill.filePath) === "SKILL.md") return;
				skills.push(skill);
			}
		}
		// A new loader below here would lose Pi's inherited ignore rules.
		for (const entry of entries) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const path = join(dir, entry.name);
			if (entry.isDirectory() && !hasIgnoreFile) visit(path);
			else if (entry.isDirectory() || entry.isSymbolicLink())
				deferred.push(path);
		}
	}
	if (agents && existsSync(root)) visit(root);
	return {
		skills: skills.filter((skill) => enabled(skill, source)),
		covers(path) {
			if (!isWithin(root, path)) return false;
			if (basename(path) === "SKILL.md") return true;
			const parent = dirname(path);
			return !deferred.some((dir) => isWithin(dir, parent));
		},
	};
}

/** Watch only automatic sources. Configured packages and explicit paths stay with Pi until /reload. */
export function watchSkillSources(
	ctx: ExtensionContext,
	update: (sources: SourceUpdate[]) => void,
) {
	if (
		ctx.mode !== "tui" ||
		!standardCli() ||
		parseArgs(process.argv.slice(2)).noSkills
	)
		return;
	const sources = sourcesFor(ctx);
	const watchers = new Map<Source, FSWatcher>();
	const dirty = new Set<Source>();
	const changed = new Map<Source, SourceUpdate>();
	let timer: NodeJS.Timeout | undefined;

	function flush() {
		clearTimeout(timer);
		if (!dirty.size) return;
		for (const source of dirty) {
			observe(source);
			try {
				changed.set(source, loadSource(source));
			} catch {
				// Keep the last successful result. Manual /reload remains available.
			}
		}
		dirty.clear();
		update(sources.flatMap((source) => changed.get(source) ?? []));
	}

	function observe(source: Source) {
		watchers.get(source)?.close();
		watchers.delete(source);
		// For a missing root watch just the next path component, never a recursive home or repository.
		let dir = source.root;
		while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
		const next = relative(dir, source.root).split(sep)[0];
		try {
			const watcher = watch(
				dir,
				{ recursive: !next, persistent: false },
				(_, name) => {
					if (next && name && name !== next) return;
					dirty.add(source);
					clearTimeout(timer);
					timer = setTimeout(flush, 150);
					timer.unref();
				},
			);
			watcher.on("error", () => watcher.close());
			watchers.set(source, watcher);
		} catch {
			// Some filesystems do not support notifications.
		}
	}

	for (const source of sources) observe(source);
	if (!watchers.size) return;
	return {
		flush,
		close() {
			clearTimeout(timer);
			for (const watcher of watchers.values()) watcher.close();
			watchers.clear();
			dirty.clear();
		},
	};
}
