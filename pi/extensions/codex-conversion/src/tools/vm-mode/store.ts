import { BoundedJsonStore } from "../../shared/json-store.ts";

export class VmStore extends BoundedJsonStore {
	private replaced = 0;
	private changed = false;
	/** Moves when values change other than through `set`. */
	get generation(): number {
		return this.replaced;
	}
	get dirty(): boolean {
		return this.changed;
	}
	markClean(): void {
		this.changed = false;
	}
	hydrate(entries: Readonly<Record<string, string>>): void {
		this.restore(entries);
		this.replaced++;
	}
	override set(key: string, json?: string): void {
		const previous = this.get(key);
		super.set(key, json);
		if (previous !== json) this.changed = true;
	}
	override clear(): void {
		super.clear();
		this.changed = false;
		this.replaced++;
	}
}
