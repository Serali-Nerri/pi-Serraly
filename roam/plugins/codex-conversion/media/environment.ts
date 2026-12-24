import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { MediaEnvironment } from "../shared/media/ffmpeg.ts";

function unwrap<T>(
	result: { ok: true; value: T } | { ok: false; error: { message: string } },
) {
	if (!result.ok) throw new Error(result.error.message);
	return result.value;
}

/** The conversation's machine, for one view_media call. */
export function mediaEnvironment(
	env: ExecutionEnv,
	context: Context,
): MediaEnvironment {
	return {
		async run(argv) {
			let stdout = "",
				stderr = "";
			const result = await env.exec(
				argv,
				{
					timeout: 60,
					onOutput: (text, _ctx, info) => {
						if (info.stream === "stdout")
							stdout += text.slice(0, Math.max(0, 1048576 - stdout.length));
						else stderr += text.slice(0, Math.max(0, 400 - stderr.length));
					},
				},
				context,
			);
			if (result.ok) return { exitCode: result.value.exitCode, stdout, stderr };
			context.abortSignal?.throwIfAborted();
			// The machine reports a missing program as a failed start.
			if (/\bENOENT\b|not found/i.test(result.error.message)) return undefined;
			throw new Error(`Cannot run ${argv[0]}: ${result.error.message}`);
		},
		async withTempDir(use) {
			const dir = unwrap(await env.createTempDir("pcc-media-", context));
			try {
				return await use(dir);
			} finally {
				unwrap(
					await env.remove(
						dir,
						{ recursive: true, force: true },
						BACKGROUND_CONTEXT,
					),
				);
			}
		},
		join: async (...parts) => unwrap(await env.joinPath(parts, context)),
		listDir: async (path) =>
			unwrap(await env.listDir(path, context)).map(({ name }) => name),
		readFile: async (path) => unwrap(await env.readBinaryFile(path, context)),
	};
}
