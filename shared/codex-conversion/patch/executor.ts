// Derived from OpenAI Codex. See LICENSE.md.
import { getOrThrow, type PatchEnvironment } from "./environment.ts";

import { checkAbort, PatchFileMutations } from "./file-mutations.ts";
import { pathIdentity, withMutationKeys } from "./mutation-queue.ts";
import { type Action, parsePatch } from "./parser.ts";
import {
	claimPatchSource,
	sourcePathsForDuplicateGuard,
} from "../patch-guard.ts";
import {
	ExecutePatchError,
	type FileChange,
	type PatchOutcome,
	summarize,
} from "./patch-outcome.ts";
import { updateContents } from "./update.ts";

type ResolvedAction = {
	action: Action;
	path: string;
	movePath: string | undefined;
};

async function resolveActions(
	env: PatchEnvironment,
	actions: Action[],
): Promise<ResolvedAction[]> {
	const resolved: ResolvedAction[] = [];
	for (const action of actions) {
		const path = getOrThrow(await env.absolutePath(action.path));
		resolved.push({
			action,
			path,
			movePath:
				action.type === "update" && action.movePath !== undefined
					? getOrThrow(await env.absolutePath(action.movePath))
					: undefined,
		});
	}
	return resolved;
}

async function applyActions(
	env: PatchEnvironment,
	actions: ResolvedAction[],
): Promise<PatchOutcome> {
	const changes: FileChange[] = [];
	const files = new PatchFileMutations(env);
	let current: Action | undefined;
	try {
		if (actions.length === 0) throw new Error("No files were modified.");
		for (const { action, path, movePath } of actions) {
			current = action;
			checkAbort(env.signal);
			if (action.type === "add") {
				const overwrittenContent = await files.optionalRead(path);
				await files.write(path, action.contents, true);
				changes.push({
					path,
					kind: "add",
					content: action.contents,
					overwrittenContent,
				});
			} else if (action.type === "delete") {
				await files.noteSupport(path);
				const read = await files.read(path);
				const content = read.ok ? read.value : null;
				if (content === null) files.markUncertain();
				await files.remove(path, content, "Failed to delete file");
				if (content !== null) changes.push({ path, kind: "delete", content });
			} else {
				await files.noteSupport(path);
				const read = await files.read(path);
				if (!read.ok)
					throw new Error(
						`Failed to read file to update ${path}: ${read.error.message}`,
					);
				const newContent = updateContents(read.value, path, action.chunks);
				if (movePath !== undefined) {
					// An earlier action may have created the destination or one of its aliases.
					const target = await env.canonicalPath(movePath);
					if (!target.ok && target.error.code !== "not_found")
						throw target.error;
					if (target.ok) {
						const source = getOrThrow(await env.canonicalPath(path));
						if (pathIdentity(source) === pathIdentity(target.value))
							throw new Error(
								"Both paths refer to the same file. Omit Move to: to edit in place.",
							);
					}
					const overwrittenMoveContent = await files.optionalRead(movePath);
					await files.write(movePath, newContent, true);
					const writeIndex = changes.length;
					changes.push({
						path: movePath,
						kind: "add",
						content: newContent,
						overwrittenContent: overwrittenMoveContent,
					});
					await files.remove(path, read.value, "Failed to remove original");
					changes[writeIndex] = {
						path,
						kind: "update",
						movePath,
						oldContent: read.value,
						overwrittenMoveContent,
						newContent,
					};
				} else {
					await files.write(path, newContent, false);
					changes.push({
						path,
						kind: "update",
						movePath: null,
						oldContent: read.value,
						overwrittenMoveContent: null,
						newContent,
					});
				}
			}
			checkAbort(env.signal);
		}
		return summarize(env, changes, files.exact);
	} catch (error) {
		if (env.signal?.aborted) files.markUncertain();
		throw new ExecutePatchError(
			error instanceof Error ? error.message : String(error),
			summarize(env, changes, files.exact),
			current,
			{ cause: error },
		);
	}
}

/** Apply ordered file actions through the environment. Never replay interrupted mutations. */
export async function executePatch(
	env: PatchEnvironment,
	input: string,
): Promise<PatchOutcome> {
	checkAbort(env.signal);
	if (input === "")
		throw new Error(
			"apply_patch failed: Usage: apply_patch 'PATCH'\n       echo 'PATCH' | apply_patch",
		);
	const seen = new Set<string>();
	for (const source of sourcePathsForDuplicateGuard(input) ?? []) {
		const path = getOrThrow(await env.absolutePath(source));
		claimPatchSource(seen, path, pathIdentity(path));
	}
	let patch: ReturnType<typeof parsePatch>;
	try {
		patch = parsePatch(input);
	} catch (error) {
		throw new ExecutePatchError(
			error instanceof Error ? error.message : String(error),
			summarize(env, [], true),
			undefined,
			{ cause: error },
		);
	}
	const actions = await resolveActions(env, patch.actions);
	const paths = actions.flatMap((action) =>
		action.movePath === undefined
			? [action.path]
			: [action.path, action.movePath],
	);
	const warnings: string[] = [];
	try {
		const outcome = await withMutationKeys(
			env,
			paths,
			() => applyActions(env, actions),
			warnings,
		);
		if (warnings.length) outcome.serializationWarnings = warnings;
		return outcome;
	} catch (error) {
		if (error instanceof ExecutePatchError && warnings.length)
			error.outcome.serializationWarnings = warnings;
		throw error;
	}
}
