import { parseDate } from "../../lib/dates";

/**
 * The part of JSON Schema the operations use. The same schema checks the input of the HTTP API and
 * the MCP tools, and is what openapi.json and tools/list publish.
 */
export interface Field {
	type: "string" | "integer" | "boolean" | "array" | "object";
	description?: string;
	enum?: readonly (string | number)[];
	/** Also takes null, to clear the value. */
	nullable?: boolean;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	/** An ISO 8601 date, which has to exist. */
	date?: boolean;
	minimum?: number;
	maximum?: number;
	default?: number;
	items?: Field;
	minItems?: number;
	maxItems?: number;
	properties?: Record<string, Field>;
	required?: readonly string[];
	/** Takes any keys: the operation checks them itself. */
	open?: boolean;
}

export type Fields = Record<string, Field>;

export function objectField(properties: Fields, required: readonly string[] = []): Field {
	return { type: "object", properties, required };
}

/** Standard JSON Schema: null as a type, and no unknown fields. */
export function toJsonSchema(field: Field): Record<string, unknown> {
	const { nullable, properties, required, items, open, date, ...rest } = field;
	return {
		...rest,
		type: nullable ? [field.type, "null"] : field.type,
		...(items ? { items: toJsonSchema(items) } : {}),
		...(field.type === "object"
			? {
					properties: Object.fromEntries(
						Object.entries(properties ?? {}).map(([k, f]) => [k, toJsonSchema(f)]),
					),
					...(required?.length ? { required } : {}),
					additionalProperties: !!open,
				}
			: {}),
	};
}

/** What's wrong with `value`, in words that name each field. Empty when it's fine. */
export function problems(field: Field, value: unknown, at = ""): string[] {
	const name = at || "The input";
	if (value === null && field.nullable) return [];
	switch (field.type) {
		case "string": {
			if (typeof value !== "string") return [`${name} must be a string.`];
			if (field.enum && !field.enum.includes(value))
				return [`${name} must be one of: ${field.enum.join(", ")}.`];
			if (field.minLength && value.trim().length < field.minLength)
				return [`${name} can't be empty.`];
			if (field.maxLength && value.length > field.maxLength)
				return [`${name} can have ${field.maxLength} characters at most.`];
			if (field.pattern && !new RegExp(field.pattern).test(value))
				return [`${name} isn't valid.`];
			if (field.date && !parseDate(value)) return [`${name} isn't a real date.`];
			return [];
		}
		case "integer":
			if (field.enum && !field.enum.includes(value as number))
				return [`${name} must be one of: ${field.enum.join(", ")}.`];
			return Number.isInteger(value) &&
				Number(value) >= (field.minimum ?? Number.MIN_SAFE_INTEGER) &&
				Number(value) <= (field.maximum ?? Number.MAX_SAFE_INTEGER)
				? []
				: [
						`${name} must be a whole number${field.minimum !== undefined ? ` from ${field.minimum}` : ""}${field.maximum !== undefined ? ` to ${field.maximum}` : ""}.`,
					];
		case "boolean":
			return typeof value === "boolean" ? [] : [`${name} must be true or false.`];
		case "array": {
			if (!Array.isArray(value)) return [`${name} must be a list.`];
			if (value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? 1000))
				return [
					`${name} must have ${field.minItems ?? 0} to ${field.maxItems ?? 1000} items.`,
				];
			return value.flatMap((v, i) => problems(field.items!, v, `${at}[${i}]`)).slice(0, 10);
		}
		case "object": {
			if (!value || typeof value !== "object" || Array.isArray(value))
				return [`${name} must be an object.`];
			if (field.open) return [];
			const own = field.properties ?? {};
			const input = value as Record<string, unknown>;
			const path = (k: string) => (at ? `${at}.${k}` : k);
			return [
				...(field.required ?? [])
					.filter((k) => !Object.hasOwn(input, k))
					.map((k) => `${path(k)} is required.`),
				...Object.entries(input).flatMap(([k, v]) =>
					Object.hasOwn(own, k)
						? problems(own[k], v, path(k))
						: [`${path(k)} isn't a field here.`],
				),
			].slice(0, 10);
		}
	}
}

/** Query strings are text: turns "2" and "true" into what the schema asks for. */
export function fromQuery(
	fields: Fields,
	query: Record<string, string | undefined>,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(query).map(([k, v]) => {
			if (v === undefined) return [k, v];
			const type = Object.hasOwn(fields, k) ? fields[k].type : undefined;
			if (type === "integer" && /^-?\d{1,15}$/.test(v)) return [k, Number(v)];
			if (type === "boolean" && (v === "true" || v === "false")) return [k, v === "true"];
			return [k, v];
		}),
	);
}
