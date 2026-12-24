type Schema = {
	type?: string;
	minimum?: number;
	maximum?: number;
	const?: unknown;
	enum?: unknown[];
	anyOf?: Schema[];
	items?: Schema;
	properties?: Record<string, Schema>;
	required?: string[];
};
export function signature(schema: Schema): string {
	if (
		!schema ||
		typeof schema !== "object" ||
		"$ref" in schema ||
		"allOf" in schema ||
		"oneOf" in schema ||
		"patternProperties" in schema
	)
		return "unknown";
	if (schema.const !== undefined) return JSON.stringify(schema.const);
	if (schema.enum) return schema.enum.map((x) => JSON.stringify(x)).join("|");
	if (schema.anyOf) return schema.anyOf.map(signature).join("|");
	if (schema.type === "array")
		return "Array<" + signature(schema.items ?? {}) + ">";
	if (schema.properties && typeof schema.properties === "object")
		return (
			"{" +
			Object.entries(schema.properties)
				.map(
					([key, value]) =>
						(/^[a-zA-Z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)) +
						(schema.required?.includes(key) ? "" : "?") +
						":" +
						signature(value),
				)
				.join(", ") +
			"}"
		);
	if (schema.type === "integer" || schema.type === "number") {
		const type = schema.type === "integer" ? "int" : "number";
		// Show usable bounds, not JavaScript's own safe integer range.
		const minimum =
			type === "int" && schema.minimum === Number.MIN_SAFE_INTEGER
				? undefined
				: schema.minimum;
		const maximum =
			type === "int" && schema.maximum === Number.MAX_SAFE_INTEGER
				? undefined
				: schema.maximum;
		if (minimum !== undefined && maximum !== undefined)
			return type + "[" + minimum + ".." + maximum + "]";
		if (minimum !== undefined) return type + ">=" + minimum;
		if (maximum !== undefined) return type + "<=" + maximum;
		return type;
	}
	return typeof schema.type === "string" ? schema.type : "unknown";
}
