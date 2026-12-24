import { THREAD_STATUSES } from "./board-rules.ts";

/** The arguments each action takes, as help and errors describe them. */
export type ActionContract = {
	readonly fields: Readonly<Record<string, readonly string[]>>;
	readonly required: Readonly<Record<string, readonly string[]>>;
	readonly choices?: Readonly<Record<string, readonly string[]>>;
	/** Accepted, but left out of help. */
	readonly unlisted?: Readonly<Record<string, readonly string[]>>;
};

export const NOTES_CONTRACT = {
	fields: {
		list: ["agent", "cursor"],
		read: ["path", "agent", "cursor"],
		search: ["query", "agent", "cursor"],
		write: ["path", "content"],
		append: ["path", "content"],
		delete: ["path"],
	},
	required: {
		read: ["path"],
		search: ["query"],
		write: ["path", "content"],
		append: ["path", "content"],
		delete: ["path"],
	},
} as const satisfies ActionContract;

export const BOARD_LIST_KINDS = ["threads", "channels", "agents"] as const;

export const BOARD_CONTRACT = {
	fields: {
		list: ["of", "channel", "query", "cursor"],
		read: ["thread", "full", "cursor"],
		search: ["query", "channel", "author", "full", "cursor"],
		post: ["channel", "text", "notify"],
		reply: ["thread", "text", "notify", "channel"],
		status: ["thread", "status", "text"],
		subscribe: ["channel", "thread"],
		unsubscribe: ["channel", "thread"],
	},
	required: {
		read: ["thread"],
		post: ["channel", "text"],
		reply: ["thread", "text"],
		status: ["thread", "status"],
	},
	choices: { of: BOARD_LIST_KINDS, status: THREAD_STATUSES },
	unlisted: { reply: ["channel"] },
} as const satisfies ActionContract;

export function actionHelp(
	contract: ActionContract,
	action: string,
	exclude: readonly string[] = [],
) {
	const unlisted = contract.unlisted?.[action] ?? [];
	return (contract.fields[action] ?? [])
		.filter((field) => !exclude.includes(field) && !unlisted.includes(field))
		.map((field) => {
			const choices = contract.choices?.[field];
			return (
				(choices ? field + "=" + choices.join("|") : field) +
				(contract.required[action]?.includes(field) ? "" : "?")
			);
		})
		.join(" ");
}

export function allActionHelp(contract: ActionContract) {
	return Object.fromEntries(
		Object.keys(contract.fields).map((action) => [
			action,
			actionHelp(contract, action),
		]),
	);
}

/** Refuse arguments an action would ignore. `undefined`: no arguments, so show help. */
export function requireAction<C extends ActionContract>(
	tool: string,
	contract: C,
	params: Readonly<Record<string, unknown>>,
): (keyof C["fields"] & string) | undefined {
	const given = Object.keys(params).filter((key) => params[key] !== undefined);
	if (!given.length) return undefined;
	const actions = Object.keys(contract.fields);
	const action = params["action"];
	if (action === undefined)
		throw new Error(
			`Missing ${tool} action. Actions: ${actions.join(", ")}; {}→actions+args`,
		);
	if (typeof action !== "string" || !actions.includes(action))
		throw new Error(
			`Unknown ${tool} action ${JSON.stringify(action)}. Actions: ${actions.join(", ")}`,
		);
	const args = `Args: ${actionHelp(contract, action)}`;
	const unexpected = given.find(
		(field) => field !== "action" && !contract.fields[action]!.includes(field),
	);
	if (unexpected !== undefined)
		throw new Error(
			`${action} does not accept ${JSON.stringify(unexpected)}. ${args}`,
		);
	for (const field of contract.required[action] ?? [])
		if (params[field] === undefined)
			throw new Error(`${action} requires ${field}. ${args}`);
	return action;
}
