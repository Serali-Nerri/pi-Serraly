import {
	type AnyKind,
	type plugin,
	type ThingId,
	ThingsList,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";

type SavedValue = ReturnType<ReturnType<typeof plugin>["thingValue"]>;
type ServerContext = Parameters<SavedValue["start"]>[2];
type Live = { readonly value: unknown };

/**
 * What new settings start from. "Override here" should change nothing until you
 * change something, so copy the settings in effect at the place. `first` stands
 * where none are, and for any field the maker may not read.
 */
export async function inheritedSettings<T extends object>(
	Kind: AnyKind,
	{ thing, workspace }: { thing: ThingId; workspace: WorkspaceId },
	first: T,
	ctx: ServerContext,
): Promise<T> {
	const things = await ctx
		.get(ThingsList, { workspace, kind: Kind.name, from: "" })
		.catch(() => undefined);
	if (!things) return first;
	const listed = await things.list.watch(ctx);
	const nearest = listed.value.rows.findLast(
		(row) => !row.hidden && row.thing !== thing,
	);
	await listed.stop();
	if (!nearest) return first;
	const held = (await ctx
		.get(Kind.contract, { workspace, thing: nearest.thing })
		.catch(() => undefined)) as Readonly<Record<string, Live>> | undefined;
	if (!held) return first;
	return Object.fromEntries(
		Object.entries(first).map(([field, value]) => [
			field,
			held[field]?.value ?? value,
		]),
	) as T;
}
