import { BoundedJsonStore } from "../shared/json-store.ts";

// Durable writes acknowledge only the revision they persisted.
export class PsychoscriptStore extends BoundedJsonStore {
	private dirtyValue = false;

	get dirty(): boolean {
		return this.dirtyValue;
	}

	private version = 0;

	get revision() {
		return this.version;
	}

	markClean(revision: number): void {
		if (revision !== this.version) return;
		this.dirtyValue = false;
	}

	hydrate(entries: Readonly<Record<string, string>>): void {
		this.restore(entries);
		this.dirtyValue = false;
	}
	override set(key: string, json?: string): void {
		const previous = this.get(key);
		super.set(key, json);
		if (previous !== json) {
			this.version++;
			this.dirtyValue = true;
		}
	}
	override clear(): void {
		this.version++;
		super.clear();
		this.dirtyValue = true;
	}
}
