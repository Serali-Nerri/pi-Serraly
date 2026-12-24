import type { JsonValue } from "@earendil-works/pi-roam/v1";
export function jsonResult(value: Record<string, JsonValue>) {
	return {
		output: [{ type: "text" as const, text: JSON.stringify(value) }],
		structuredOutput: value,
	};
}
