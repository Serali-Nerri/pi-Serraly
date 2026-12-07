import {
	sliceByColumn,
	stripTerminalSequences,
	visibleWidth,
} from "@earendil-works/pi-tui";

export interface Instruction {
	text: string;
	sourceRow: number;
	bodyRow: number;
}

export interface BoxSlice<BoxId, SourceId> {
	readonly y: number;
	readonly height: number;
	readonly width: number;
	readonly nestedScroll: boolean;
	readonly children: readonly BoxId[];
	readonly lines: readonly string[];
	readonly lineOffset: number;
	readonly source: SourceId;
}

export type SourceSlice<SourceId> =
	| { kind: "user" }
	| { kind: "other" }
	| {
			kind: "container";
			readonly count: number;
			readonly partAt: (
				index: number,
			) => { readonly source: SourceId; readonly height: number } | undefined;
	  };

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface Placement {
	row: number;
	top: number;
	x: number;
	available: number;
	padding: number;
}

interface HitBounds {
	row: number;
	x: number;
	right: number;
}

export interface StickyTargetKey extends HitBounds {
	tui: object;
	scrollView: object;
	root: object;
	width: number;
	height: number;
	top: number;
	sourceRow: number;
	text: string;
}

export interface InstructionCacheKey {
	tui: object;
	scrollView: object;
	component: object;
	width: number;
	top: number;
	scrollTop: number;
	contentHeight: number;
	childCount: number;
}

export function selectInstructionAbove<BoxId, SourceId>(
	scrollBoxY: number,
	scrollTop: number,
	top: number,
	children: readonly BoxId[],
	readBox: (box: BoxId) => BoxSlice<BoxId, SourceId>,
	readSource: (source: SourceId, width: number) => SourceSlice<SourceId>,
): Instruction | undefined {
	function visitBoxes(boxes: readonly BoxId[]): Instruction | null | undefined {
		for (let index = boxes.length - 1; index >= 0; index--) {
			const result = visitBox(boxes[index]!);
			if (result !== undefined) return result;
		}
		return undefined;
	}

	function visitBox(id: BoxId): Instruction | null | undefined {
		const box = readBox(id);
		if (box.nestedScroll) return undefined;
		const sourceRow = box.y - scrollBoxY + scrollTop;
		if (sourceRow >= top) return undefined;
		if (box.children.length > 0) return visitBoxes(box.children);
		const { lines, lineOffset: offset } = box;
		const limit = Math.min(lines.length, offset + box.height);

		function visitSource(
			id: SourceId,
			start: number,
			end: number,
		): Instruction | null | undefined {
			const row = sourceRow + start - offset;
			if (row >= top || end <= offset || start >= limit) return undefined;
			const source = readSource(id, box.width);
			if (source.kind === "user") {
				for (let index = Math.max(start, offset); index < end; index++) {
					const text = stripTerminalSequences(lines[index] ?? "").trim();
					if (!text) continue;
					const bodyRow = sourceRow + index - offset;
					// A body still in view stops the search without making an older message sticky.
					return bodyRow >= top ? null : { text, sourceRow: row, bodyRow };
				}
			} else if (source.kind === "container") {
				let childEnd = end;
				for (let index = source.count - 1; index >= 0; index--) {
					const part = source.partAt(index);
					if (!part) continue;
					const childStart = childEnd - part.height;
					const result = visitSource(part.source, childStart, childEnd);
					if (result !== undefined) return result;
					childEnd = childStart;
				}
			}
			return undefined;
		}

		return visitSource(box.source, 0, lines.length);
	}

	return visitBoxes(children) ?? undefined;
}

export function stickyPlacement(
	rect: Rect,
	clip: Rect,
	screenWidth: number,
	screenRows: number,
	scrollTop: number,
	indicatorRow: number | undefined,
	hasScrollbar: boolean,
): Placement | undefined {
	if (clip.height < 1) return undefined;
	const row = Math.max(0, clip.y);
	if (indicatorRow === row || row >= screenRows) return undefined;
	const x = Math.max(0, clip.x);
	let right = Math.min(screenWidth, clip.x + clip.width);
	const scrollbarColumn = rect.x + rect.width - 1;
	if (hasScrollbar && scrollbarColumn >= x && scrollbarColumn < right)
		right = scrollbarColumn;
	const available = right - x;
	if (available < 1) return undefined;
	return {
		row,
		top: scrollTop + row - rect.y,
		x,
		available,
		padding: available > 1 ? 1 : 0,
	};
}

export function stickyLine(
	text: string,
	available: number,
	padding: number,
): { text: string; bodyWidth: number } {
	const body = sliceByColumn(text, 0, available - padding, true);
	const line = " ".repeat(padding) + body;
	return {
		text: line + " ".repeat(Math.max(0, available - visibleWidth(line))),
		bodyWidth: visibleWidth(body),
	};
}

export function sameTarget(
	previous: StickyTargetKey | undefined,
	current: StickyTargetKey,
): boolean {
	return (
		!!previous &&
		previous.tui === current.tui &&
		previous.scrollView === current.scrollView &&
		previous.root === current.root &&
		previous.width === current.width &&
		previous.height === current.height &&
		previous.top === current.top &&
		previous.row === current.row &&
		previous.x === current.x &&
		previous.right === current.right &&
		previous.sourceRow === current.sourceRow &&
		previous.text === current.text
	);
}

export function sameCache(
	cache: InstructionCacheKey,
	key: InstructionCacheKey,
): boolean {
	return (
		cache.tui === key.tui &&
		cache.scrollView === key.scrollView &&
		cache.component === key.component &&
		cache.width === key.width &&
		cache.top === key.top &&
		cache.scrollTop === key.scrollTop &&
		cache.contentHeight === key.contentHeight &&
		cache.childCount === key.childCount
	);
}

export function cachedLineStillMatches(
	instruction: Instruction | undefined,
	line: string | undefined,
): boolean {
	return (
		!instruction ||
		(line !== undefined &&
			stripTerminalSequences(line).trim() === instruction.text)
	);
}

export function hitAt(
	hit: HitBounds,
	event: {
		screenX: number;
		screenY: number;
		shift: boolean;
		alt: boolean;
		ctrl: boolean;
	},
): boolean {
	return (
		!event.shift &&
		!event.alt &&
		!event.ctrl &&
		event.screenY === hit.row &&
		event.screenX >= hit.x &&
		event.screenX < hit.right
	);
}
