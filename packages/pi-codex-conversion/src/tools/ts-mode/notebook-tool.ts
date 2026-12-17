import type {
	ExtensionAPI,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { StringEnum } from "../string-enum.ts";
import {
	arr,
	compile,
	lit,
	obj,
	opt,
	str,
	union,
	type Static,
} from "@earendil-works/pi-schema";
import { getExperimentalToolSampling } from "../tool-sampling.ts";
import { isNotebookExecutionMode } from "../../adapter/activation/execution-mode.ts";
import type { SharedCodeModeRuntime } from "../execution/runtime.ts";
import { notebookRenderers } from "./notebook-rendering.ts";
import type {
	NotebookControlRequest,
	ProgrammaticCodeModeToolDefinition,
} from "../code-mode/types.ts";

const PIN_FIELDS = {
	action: { ...lit("pin"), type: "string" },
	names: arr(str(), { minItems: 1 }),
	hook: opt(
		union(
			[
				StringEnum(["startup", "tool_result"]),
				{ ...lit(false), type: "boolean" },
			],
			{
				description:
					"Self-contained fn(event); tool_result gets {type,toolName,input,status,result?,error?}; hook tool calls do not retrigger; false removes hook",
			},
		),
	),
};
const NOTEBOOK_ACTION_PARAMETERS = union([
	obj({
		action: StringEnum(["status", "list"]),
		query: opt(str()),
	}),
	obj({
		action: StringEnum(["checkpoint", "restart", "diagnostics", "reset"]),
	}),
	obj({
		action: StringEnum(["save", "load"]),
		name: str(),
	}),
	obj({
		...PIN_FIELDS,
		checkpoint: opt(obj({ snapshot: str(), restore: str() })),
	}),
	obj({
		action: StringEnum(["unpin", "release"]),
		names: arr(str(), { minItems: 1 }),
	}),
	obj({
		action: { ...lit("prune"), type: "string" },
		query: str(),
	}),
]);
const notebookActions = compile(NOTEBOOK_ACTION_PARAMETERS);

const NOTEBOOK_PARAMETERS = obj({
	input: opt(
		str({
			description:
				'JSON action object, e.g. {"action":"status"}. Leave unset to list controls',
		}),
	),
});
const notebookArguments = compile(NOTEBOOK_PARAMETERS);

const NOTEBOOK_DISCOVERY_PARAMETERS = obj({});
const notebookDiscovery = compile(NOTEBOOK_DISCOVERY_PARAMETERS);

const NOTEBOOK_DESCRIPTION = "Manage persistent notebook state";
const NOTEBOOK_USAGE = `Native {"input":"<JSON action object>"}; nested tools.notebook({action,...})
status query?:string→live bindings/active cells
list query?:string→profiles/isolated candidates
checkpoint→durable snapshot; report live-only values
save name:string→durable profile
load name:string→add profile by value; release collisions FIRST. candidate-*→REPLACE live session; live-only values/unsaved changes LOST
pin names:string[] hook?:"startup"|"tool_result"|false checkpoint?:{snapshot:string,restore:string}→durable bindings, release/prune protected; omit hook→keep, false→remove
unpin names:string[]→remove protection/hooks/checkpoint registration; keep live bindings
release names:string[]→remove unpinned bindings
prune query:string→remove unpinned glob matches
restart→last durable checkpoint; live-only values/later changes LOST
diagnostics→state/runtime health
reset→discard session state; project pins/named profiles survive
query: case-insensitive * and ? globs. Lifecycle changes/save/checkpoint→IDLE cells. Inside exec ONLY: status(no query), list, diagnostics. Release/prune rebuild session→reusable names; live-only values LOST
Hooks=fn(event); dependencies MUST be restorable. startup→once/fresh restored session including isolated cells, NOT on pin; NO tools. tool_result→AFTER nested tools settle: {type,toolName,input,status,result?,error?}; hook tools NEVER retrigger
checkpoint registration: ONE binding, NO hook; named durable helpers snapshot(value)→portable current data, restore(data)→rebuilt value; either async. Restorers ALSO for profiles/isolated cells; reconnect can cause external effects. Restore failure→block execution, preserve checkpoint; recovery→unpin reported names
Normal cells share bindings/closures/modules. Snapshots retain supported data/helper definitions, report skipped live-only values. Live errors can leave mutations; external effects including tools/files NEVER roll back. Isolated cells→checkpoint copy→saved candidate; live state unchanged UNTIL explicit candidate load REPLACES live session`;

const PSYCHOSCRIPT_NOTEBOOK_USAGE = `Native {"input":"<JSON action object>"}; nested tools.notebook({action,...})
status query?:string→live bindings (resident/offloaded)/active cells
list query?:string→profiles/isolated candidates
checkpoint→trim cold large bindings to disk + durable snapshot
save name:string→durable profile snapshot
load name:string→REPLACE live session from named profile or candidate-*
pin names:string[]→protect bindings from release/prune (no hooks or custom checkpoint helpers; supported bindings snapshot automatically)
unpin names:string[]→remove release/prune protection; keep live bindings
release names:string[]→clear and unload unpinned bindings
prune query:string→clear and unload unpinned glob matches
restart→restore last durable checkpoint; later unsaved changes LOST
diagnostics→runtime health, resident/offloaded counts, disk blob stats
reset→discard session state; named profiles survive
query: case-insensitive * and ? globs. Lifecycle changes/save/checkpoint→IDLE cells. Inside exec ONLY: status(no query), list, diagnostics.
Normal cells share bindings/closures/classes/TypedArrays; cold large bindings offload to disk and fault back on access. Isolated cells→checkpoint copy→saved candidate; live state unchanged UNTIL explicit candidate load REPLACES live session`;

type NotebookToolParameters = {
	action: string;
	query?: string | undefined;
	name?: string | undefined;
	names?: string[] | undefined;
	hook?: string | false | undefined;
	checkpoint?: { snapshot: string; restore: string } | undefined;
};

export function registerNotebookTool(
	pi: ExtensionAPI,
	runtime: SharedCodeModeRuntime,
): void {
	const constrainedSampling = getExperimentalToolSampling("notebook");
	pi.registerTool({
		name: "notebook",
		defaultActive: false,
		exposure: "model-only",
		executionMode: "sequential",
		label: "Notebook",
		description: NOTEBOOK_DESCRIPTION,
		promptSnippet: NOTEBOOK_DESCRIPTION,
		parameters: NOTEBOOK_PARAMETERS,
		prepareArguments(args) {
			let prepared = args;
			if (typeof prepared === "string") prepared = { input: prepared };
			if (
				prepared &&
				typeof prepared === "object" &&
				!Array.isArray(prepared)
			) {
				if ("input" in prepared && prepared.input === null) {
					// Strict provider schemas encode omitted optional fields as null.
					const { input: _input, ...rest } = prepared;
					prepared = rest;
				} else if ("action" in prepared && !("input" in prepared))
					prepared = { input: JSON.stringify(prepared) };
				else if ("input" in prepared && typeof prepared.input === "object")
					prepared = { ...prepared, input: JSON.stringify(prepared.input) };
			}
			if (!notebookArguments.check(prepared))
				throw new Error("Invalid notebook arguments; call notebook({})");
			return prepared;
		},
		...notebookRenderers,
		...(constrainedSampling ? { constrainedSampling } : {}),
		async execute(
			_id,
			params: Static<typeof NOTEBOOK_PARAMETERS>,
			signal,
			_onUpdate,
			ctx,
		) {
			if (!isNotebookExecutionMode(runtime.executionKind(ctx)))
				throw new Error(
					"Notebook controls require TS Notebook or Psychoscript Notebook",
				);
			let action: unknown;
			if (params.input !== undefined) {
				try {
					action = JSON.parse(params.input);
				} catch (error) {
					throw new Error(
						"notebook input must be a JSON action object; call notebook({}) to list controls",
						{ cause: error },
					);
				}
			}
			if (action === undefined || notebookDiscovery.check(action))
				return {
					content: [
						{
							type: "text",
							text:
								runtime.executionKind(ctx) === "psychoscript-notebook"
									? PSYCHOSCRIPT_NOTEBOOK_USAGE
									: NOTEBOOK_USAGE,
						},
					],
					details: { action: "discovery" },
				};
			const result = await runtime.controlNotebook(
				parseNotebookRequest(action, "notebook({})"),
				{
					cwd: ctx.cwd,
					extensionContext: ctx,
				},
				signal,
			);
			return {
				content: [{ type: "text", text: result.message }],
				details: result.details,
			};
		},
	} satisfies ToolDefinition<typeof NOTEBOOK_PARAMETERS>);
}

export function createNotebookControlProxy(
	runtime: SharedCodeModeRuntime,
): ProgrammaticCodeModeToolDefinition {
	return {
		name: "notebook",
		usage: "tools.notebook()",
		discovery: "empty",
		description: NOTEBOOK_DESCRIPTION,
		deferLoading: true,
		kind: "function",
		inputSchema: union([
			NOTEBOOK_DISCOVERY_PARAMETERS,
			NOTEBOOK_ACTION_PARAMETERS,
		]),
		async invoke(input, context, signal) {
			if (input === undefined || notebookDiscovery.check(input))
				return {
					message:
						runtime.executionKind(context.extensionContext) ===
						"psychoscript-notebook"
							? PSYCHOSCRIPT_NOTEBOOK_USAGE
							: NOTEBOOK_USAGE,
					details: { action: "discovery" },
				};
			const request = parseNotebookRequest(input, "tools.notebook()");
			if (!canExecuteNotebookControlInsideExec(request))
				return {
					message: `Notebook ${request.action} not run. After exec finishes, call notebook with ${JSON.stringify({ input: JSON.stringify(request) })}.`,
					details: { notRun: true, action: request.action, retry: request },
				};
			return runtime.controlNotebook(request, context, signal);
		},
	};
}

function parseNotebookRequest(
	input: unknown,
	discoveryCall: string,
): NotebookControlRequest {
	if (!notebookActions.check(input))
		throw new Error(
			`Invalid notebook action; call ${discoveryCall} to list controls`,
		);
	return normalizeNotebookRequest(input);
}

function canExecuteNotebookControlInsideExec(
	request: NotebookControlRequest,
): boolean {
	return (
		request.action === "list" ||
		request.action === "diagnostics" ||
		(request.action === "status" && request.query === undefined)
	);
}

function normalizeNotebookRequest(
	params: NotebookToolParameters,
): NotebookControlRequest {
	params = {
		action: params.action,
		...(params.query == null ? {} : { query: params.query }),
		...(params.name == null ? {} : { name: params.name }),
		...(params.names == null ? {} : { names: params.names }),
		...(params.hook == null ? {} : { hook: params.hook }),
		...(params.checkpoint === undefined
			? {}
			: { checkpoint: params.checkpoint }),
	};
	if (
		params.checkpoint !== undefined &&
		(params.action !== "pin" ||
			params.names?.length !== 1 ||
			params.hook !== undefined ||
			!params.checkpoint ||
			typeof params.checkpoint.snapshot !== "string" ||
			typeof params.checkpoint.restore !== "string")
	)
		throw new Error(
			"TS checkpoint requires pin, one binding, named snapshot and restore helpers, and no hook",
		);
	if (
		params.hook !== undefined &&
		(params.action !== "pin" ||
			(params.hook !== false &&
				params.hook !== "startup" &&
				params.hook !== "tool_result"))
	) {
		throw new Error(
			"notebook hook requires pin and startup, tool_result, or false",
		);
	}
	if (params.action === "status" || params.action === "list") {
		if (params.name !== undefined || params.names !== undefined)
			throw new Error(`notebook ${params.action} accepts query only`);
		return {
			action: params.action,
			...(params.query === undefined ? {} : { query: params.query }),
		};
	}
	if (params.action === "save" || params.action === "load") {
		if (params.query !== undefined || params.names !== undefined)
			throw new Error(`notebook ${params.action} accepts name only`);
		if (!params.name)
			throw new Error(`notebook ${params.action} requires name`);
		return { action: params.action, name: params.name };
	}
	if (
		params.action === "release" ||
		params.action === "pin" ||
		params.action === "unpin"
	) {
		if (params.query !== undefined || params.name !== undefined)
			throw new Error(`notebook ${params.action} accepts names only`);
		if (!params.names?.length)
			throw new Error(`notebook ${params.action} requires at least one name`);
		return {
			action: params.action,
			names: [...new Set(params.names)],
			...(params.action === "pin" && params.hook !== undefined
				? { hook: params.hook }
				: {}),
			...(params.action === "pin" && params.checkpoint
				? { checkpoint: params.checkpoint }
				: {}),
		};
	}
	if (params.action === "prune") {
		if (params.name !== undefined || params.names !== undefined)
			throw new Error("notebook prune accepts query only");
		if (!params.query) throw new Error("notebook prune requires query");
		return { action: "prune", query: params.query };
	}
	if (
		params.action !== "checkpoint" &&
		params.action !== "restart" &&
		params.action !== "diagnostics" &&
		params.action !== "reset"
	) {
		throw new Error(`Unsupported notebook action: ${params.action}`);
	}
	if (
		params.query !== undefined ||
		params.name !== undefined ||
		params.names !== undefined
	) {
		throw new Error(`notebook ${params.action} accepts only action`);
	}
	return { action: params.action };
}
