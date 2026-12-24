import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { NotebookFiles } from "../shared/notebook-session.ts";

type Env = Pick<
	ExecutionEnv,
	"cwd" | "joinPath" | "readTextFile" | "writeFile" | "createDir"
>;

/** The notebook's files in a conversation's folder. */
export function notebookFiles(env: Env, ctx: Context): NotebookFiles {
	return {
		async read(file) {
			const path = await env.joinPath([env.cwd, file], ctx);
			if (!path.ok) throw new Error(path.error.message);
			const text = await env.readTextFile(path.value, ctx);
			if (text.ok) return text.value;
			if (text.error.code === "not_found") return undefined;
			throw new Error("Could not read " + file + ": " + text.error.message);
		},
		async write(file, text) {
			const path = await env.joinPath([env.cwd, file], ctx);
			const folder = await env.joinPath([env.cwd, ".pi"], ctx);
			if (!path.ok) throw new Error(path.error.message);
			if (!folder.ok) throw new Error(folder.error.message);
			const made = await env.createDir(folder.value, { recursive: true }, ctx);
			if (!made.ok) throw new Error(made.error.message);
			const written = await env.writeFile(path.value, text, ctx);
			if (!written.ok)
				throw new Error(
					"Could not write " + file + ": " + written.error.message,
				);
		},
	};
}
