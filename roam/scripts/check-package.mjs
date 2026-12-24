import { globSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import {
	resolveNpmCommand,
	runIsolated,
} from "../../scripts/lib/workspace.mjs";

// Pi Roam checks the source tree. Check the independent npm package as well.
const npm = await resolveNpmCommand([
	"pack",
	"--ignore-scripts",
	"--dry-run",
	"--json",
	"--offline",
	"--workspaces=false",
]);
const { stdout } = await runIsolated(npm.command, npm.args, {
	cwd: process.cwd(),
});
const [packed] = JSON.parse(stdout);
const plugin = JSON.parse(readFileSync("plugin.json", "utf8"));
if (plugin.version !== packed.version)
	throw new Error("plugin.json and package.json versions differ");
const files = new Set(packed.files.map(({ path }) => path));
const sources = globSync(
	["**/*.{ts,tsx,css}", "shared/**/*.{js,json,md}", "**/LICENSE"],
	{ exclude: ["node_modules/**", "test/**", "tests/**"] },
);
for (const path of [
	"plugin.json",
	"README.md",
	"CHANGELOG.md",
	"CHANGELOG.local.md",
	...sources,
]) {
	if (!files.has(path.split(sep).join("/")))
		throw new Error(packed.id + " missing " + path);
}
console.log(packed.id + ": " + files.size + " files");
