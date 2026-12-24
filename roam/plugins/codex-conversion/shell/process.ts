import { randomUUID } from "node:crypto";
import {
	BACKGROUND_CONTEXT,
	type Context,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type {
	ConversationId,
	ExecutionEnv,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { PccTerminal } from "./terminal.ts";

export type Environment = {
	env: ExecutionEnv;
	harness: OpenHarness;
	owner: ConversationId;
	runtime: WorkerRuntime;
	location: NonNullable<Awaited<ReturnType<OpenHarness["location"]>>>;
};
export type Output = (text: string, dropped?: number) => void;

export async function terminal(
	target: Environment,
	argv: string[],
	cwd: string,
	append: Output,
	context: Context,
) {
	const { harness, env, runtime, location } = target;
	if (!location || location.folder !== env.cwd)
		throw new Error("Conversation location changed");
	const selected = await harness.env(location, context);
	if (selected?.id !== env.id) throw new Error("Conversation machine changed");
	const ref = await runtime.host.get(
		PccTerminal,
		{ machine: location.machine, session: runtime.session, key: randomUUID() },
		context,
	);
	try {
		await ref.start({ cwd, argv }, context);
	} catch (error) {
		ref.release();
		throw error;
	}
	const exited = (async () => {
		try {
			for (;;) {
				const chunk = await ref.read(BACKGROUND_CONTEXT);
				append(chunk.text, chunk.dropped);
				if (chunk.exit !== null) return chunk.exit;
			}
		} finally {
			ref.release();
		}
	})();
	return {
		exited,
		write: (chars: string, ctx: Context) => ref.write({ chars }, ctx),
		stop: async () => {
			await ref.stop({}, BACKGROUND_CONTEXT);
		},
	};
}

export function pipe(
	env: ExecutionEnv,
	argv: string[],
	cwd: string,
	append: Output,
) {
	const abort = new AbortController();
	const exited = env
		.exec(
			argv,
			{
				cwd,
				env: { GIT_OPTIONAL_LOCKS: "0" },
				onOutput: (text) => append(text),
			},
			withAbortSignal(abort.signal, BACKGROUND_CONTEXT),
		)
		.then((result) => {
			if (result.ok) return result.value.exitCode;
			if (abort.signal.aborted && result.error.code === "aborted") return 137;
			throw new Error(result.error.message);
		});
	return {
		exited,
		write: async () => {
			throw new Error(
				"Stdin is closed. Start exec_command with tty:true for input.",
			);
		},
		stop: async () => abort.abort(),
	};
}
