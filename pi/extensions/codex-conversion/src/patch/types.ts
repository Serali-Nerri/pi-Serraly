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

export class DiffError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DiffError";
	}
}
