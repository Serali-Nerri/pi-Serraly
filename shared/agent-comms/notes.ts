export function appendNoteText(
	previous: string | undefined,
	chunk: string,
): string {
	if (!previous) return chunk;
	return !previous.endsWith("\n") && chunk && !chunk.startsWith("\n")
		? `${previous}\n${chunk}`
		: `${previous}${chunk}`;
}

type NoteOrderKey = { path: string; updatedAt: number };

export function compareNotesForBrowse(
	a: NoteOrderKey,
	b: NoteOrderKey,
): number {
	return b.updatedAt - a.updatedAt || a.path.localeCompare(b.path);
}
