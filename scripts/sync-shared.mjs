import { cpSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { sharedSources, sharedTarget } from "./shared-sources.mjs";

// Published workspaces must contain real files, not links outside the package.
const root = dirname(import.meta.dirname);
const cwd = relative(root, process.cwd()).split(sep).join("/");
if (cwd && !sharedSources.has(cwd))
	throw new Error("No shared sources for " + cwd);

for (const [workspace, sources] of sharedSources) {
	if (cwd && workspace !== cwd) continue;
	for (const source of sources.keys()) statSync(join(root, source));
	const target = join(root, workspace, sharedTarget(workspace));
	rmSync(target, { recursive: true, force: true });
	for (const [source, folder] of sources)
		cpSync(join(root, source), join(target, folder), {
			recursive: true,
			force: false,
			errorOnExist: true,
		});
}
