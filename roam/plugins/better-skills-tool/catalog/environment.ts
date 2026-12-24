// ExecutionEnv-backed filesystem helpers for howaboua.skills. No host filesystem escape.

import type { SkillEntry, SkillFiles } from "../shared/skill-files.ts";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";

type UnwrapErr<T> = T extends { readonly ok: false; readonly error: infer E }
	? E
	: never;
type ListDirResult = Awaited<ReturnType<ExecutionEnv["listDir"]>>;
type FileError = UnwrapErr<ListDirResult>;
type EnvResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: FileError };

/** Thin wrapper scoping all file operations to a single `ExecutionEnv` and cancellation `Context`. */
export class EnvironmentSkills implements SkillFiles {
	readonly env: ExecutionEnv;
	readonly context: Context;

	constructor(env: ExecutionEnv, context: Context) {
		this.env = env;
		this.context = context;
	}

	check(): void {
		this.context.abortSignal?.throwIfAborted();
	}

	#unwrap<T>(result: EnvResult<T>): T {
		this.check();
		if (!result.ok) throw result.error;
		return result.value;
	}

	async absolute(path: string): Promise<string> {
		this.check();
		return this.#unwrap(await this.env.absolutePath(path, this.context));
	}

	async join(...parts: string[]): Promise<string> {
		this.check();
		return this.#unwrap(await this.env.joinPath(parts, this.context));
	}

	async text(path: string): Promise<string> {
		this.check();
		return this.#unwrap(await this.env.readTextFile(path, this.context));
	}

	async canonical(path: string): Promise<string> {
		this.check();
		return this.#unwrap(await this.env.canonicalPath(path, this.context));
	}

	async body(path: string) {
		const text = (await this.text(path))
			.replace(/^\uFEFF/, "")
			.replace(/\r\n?/g, "\n");
		const end = text.startsWith("---") ? text.indexOf("\n---", 3) : -1;
		return end === -1 ? text : text.slice(end + 4).trim();
	}

	async entries(path: string): Promise<SkillEntry[]> {
		this.check();
		return this.#unwrap(await this.env.listDir(path, this.context));
	}

	async kind(
		entry: SkillEntry,
		path: string,
	): Promise<"file" | "directory" | undefined> {
		if (entry.kind !== "symlink") return entry.kind;
		const canonical = await this.optionalCanonical(path);
		if (!canonical) return undefined;
		const result = await this.env.fileInfo(canonical, this.context);
		this.check();
		if (!result.ok) {
			if (
				result.error.code === "not_found" ||
				result.error.code === "not_directory"
			)
				return undefined;
			throw result.error;
		}
		return result.value.kind === "symlink" ? undefined : result.value.kind;
	}

	async optionalCanonical(path: string): Promise<string | undefined> {
		this.check();
		const result = await this.env.canonicalPath(path, this.context);
		this.check();
		if (result.ok) return result.value;
		if (
			result.error.code === "not_found" ||
			result.error.code === "not_directory"
		)
			return undefined;
		throw result.error;
	}
}
