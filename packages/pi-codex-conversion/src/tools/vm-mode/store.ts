import { VM_STORE_TOTAL_MAX, VM_STORE_VALUE_MAX } from "./limits.ts";

/** Host-owned JSON, separate from guest bindings and retained across in-session restarts. */
export class VmStore {
	private readonly values = new Map<string, string>();
	private totalBytes = 0;
	private clearGeneration = 0;

	get generation(): number {
		return this.clearGeneration;
	}

	snapshot(): Record<string, string> {
		return Object.fromEntries(this.values);
	}

	get(key: string): string | undefined {
		return this.values.get(key);
	}

	set(key: string, json?: string): void {
		if (json !== undefined && json.length > VM_STORE_VALUE_MAX)
			throw new Error("Stored value is too large; store less data");
		const previous = this.values.get(key);
		const previousSize =
			previous === undefined ? 0 : key.length + previous.length;
		const nextSize = json === undefined ? 0 : key.length + json.length;
		const nextTotal = this.totalBytes - previousSize + nextSize;
		if (nextTotal > VM_STORE_TOTAL_MAX)
			throw new Error("Store is full; delete keys with store(key, undefined)");
		this.totalBytes = nextTotal;
		if (json === undefined) this.values.delete(key);
		else this.values.set(key, json);
	}

	clear(): void {
		this.values.clear();
		this.totalBytes = 0;
		this.clearGeneration++;
	}

	describeRetainedKeys(): string {
		if (!this.values.size) return "No stored values.";
		const shown: string[] = [];
		for (const key of this.values.keys()) {
			if (shown.length === 8) break;
			if (key.length <= 80) shown.push(JSON.stringify(key));
		}
		const omitted = this.values.size - shown.length;
		if (omitted) shown.push(`${omitted} more`);
		return `Stored keys kept: ${shown.join(", ")}. Use load("key").`;
	}
}
