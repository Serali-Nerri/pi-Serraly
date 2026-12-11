export type ActionType = "add" | "delete" | "update";

export interface ParsedPatchAction {
	type: ActionType;
	path: string;
	newFile?: string | undefined;
	lines?: string[] | undefined;
	movePath?: string | undefined;
}

export interface ParserState {
	lines: string[];
	index: number;
}

export interface ExecutePatchResult {
	changedFiles: string[];
	createdFiles: string[];
	deletedFiles: string[];
	movedFiles: string[];
	fuzz: number;
}

export interface ExecutePatchFailure {
	action: ParsedPatchAction;
	message: string;
}

export class DiffError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DiffError";
	}
}

export class ExecutePatchError extends DiffError {
	result: ExecutePatchResult;
	failedAction?: ParsedPatchAction | undefined;
	failures: ExecutePatchFailure[];

	constructor(
		message: string,
		result: ExecutePatchResult,
		failures: ExecutePatchFailure[] = [],
	) {
		super(message);
		this.name = "ExecutePatchError";
		this.result = result;
		this.failures = failures;
		this.failedAction = failures[0]?.action;
	}

	hasPartialSuccess(): boolean {
		return (
			this.result.changedFiles.length > 0 ||
			this.result.createdFiles.length > 0 ||
			this.result.deletedFiles.length > 0 ||
			this.result.movedFiles.length > 0 ||
			this.result.fuzz > 0
		);
	}
}
