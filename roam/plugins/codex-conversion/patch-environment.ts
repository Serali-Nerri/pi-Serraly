import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { PatchEnvironment } from "./shared/patch/environment.ts";

/** The conversation's machine, for one apply_patch call. */
export function patchEnvironment(
	env: ExecutionEnv,
	context: Context,
): PatchEnvironment {
	return {
		id: env.id,
		cwd: env.cwd,
		signal: context.abortSignal,
		absolutePath: (path) => env.absolutePath(path, context),
		joinPath: (parts) => env.joinPath(parts, context),
		canonicalPath: (path) => env.canonicalPath(path, context),
		fileInfo: (path) => env.fileInfo(path, context),
		readBinaryFile: (path) => env.readBinaryFile(path, context),
		writeFile: (path, contents) => env.writeFile(path, contents, context),
		renameFile: (source, destination) =>
			env.renameFile(source, destination, context),
		createDir: (path) => env.createDir(path, { recursive: true }, context),
		remove: (path) =>
			env.remove(path, { recursive: false, force: false }, context),
	};
}
