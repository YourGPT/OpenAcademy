/**
 * What the operations are made of: their shape, the fields they share, and paging.
 */
import { LOCALES } from "../../../locales";
import type { Db } from "../../db";
import type { AppEnv } from "../../env";
import type { Permission } from "../../lib/permissions";
import type { SessionUser } from "../../lib/session";
import { type Field, type Fields, objectField } from "./schema";

export class OperationError extends Error {
	constructor(
		public status: number,
		public code: string,
		public extra: Record<string, unknown> = {},
	) {
		super(code);
	}
}

/** Refuses the input, with what's wrong in words. Does nothing when nothing is. */
export function refuse(issues: string[]) {
	if (issues.length)
		throw new OperationError(422, "invalid_input", { issues: issues.slice(0, 20) });
}

export interface Pagination {
	page: number;
	perPage: number;
	total: number;
	pages: number;
}

export interface Result {
	data: unknown;
	pagination?: Pagination;
}

export interface OperationContext {
	env: AppEnv;
	db: Db;
	user: SessionUser;
	/** Calls one of the admin's routes as the key's creator. Throws its error. */
	admin(method: string, path: string, body?: unknown): Promise<Record<string, any>>;
}

export interface Operation {
	/** The MCP tool's name, and the operationId. */
	name: string;
	title: string;
	description: string;
	method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	/** Under /api/v1, with {parameters}. */
	path: string;
	/** A read-only key can use "read" operations only. */
	access: "read" | "write";
	/** What the key's creator must be allowed to do. */
	permission: Permission;
	input: Fields;
	/** Besides the {parameters} in the path, which always are. */
	required?: string[];
	/** Deletes something, or takes something away from learners. */
	destructive?: boolean;
	/** Can send email to people. */
	sendsEmail?: boolean;
	/** Calls an hour per key, for the ones that send a lot. */
	hourlyLimit?: number;
	/** Bytes the request may have, for the ones that take a file. */
	maxBody?: number;
	run(ctx: OperationContext, input: Record<string, any>): Promise<Result>;
}

export const pathParams = (op: Operation): string[] =>
	[...op.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

/** Everything the operation takes, wherever HTTP puts it. */
export const inputSchema = (op: Operation): Field =>
	objectField(op.input, [...pathParams(op), ...(op.required ?? [])]);

// --- Fields --------------------------------------------------------------------------------------

/** No dots or slashes, so an ID can't change the path of an admin route. */
export const id = (description: string): Field => ({
	type: "string",
	description,
	pattern: "^[A-Za-z0-9_-]{1,64}$",
});
export const text = (description: string, maxLength: number): Field => ({
	type: "string",
	description,
	maxLength,
});
export const needed = (description: string, maxLength: number): Field => ({
	...text(description, maxLength),
	minLength: 1,
});
export const clearable = (description: string, maxLength: number): Field => ({
	...text(`${description} Null clears it.`, maxLength),
	nullable: true,
});
export const flag = (description: string): Field => ({ type: "boolean", description });
export const choice = (values: readonly string[], description: string): Field => ({
	type: "string",
	enum: values,
	description,
});
export const whole = (description: string, minimum: number, maximum: number): Field => ({
	type: "integer",
	description,
	minimum,
	maximum,
});
export const locale = (description: string) => choice(LOCALES, description);

export const PAGES: Fields = {
	page: { ...whole("Page number, from 1.", 1, 100_000), default: 1 },
	perPage: { ...whole("Rows per page.", 1, 100), default: 25 },
};

export function paging(input: Record<string, any>, total: number): Pagination {
	const perPage = input.perPage ?? 25;
	return {
		page: input.page ?? 1,
		perPage,
		total,
		pages: Math.max(1, Math.ceil(total / perPage)),
	};
}

export function pageOf<T>(
	rows: T[],
	input: Record<string, any>,
): { data: T[]; pagination: Pagination } {
	const p = paging(input, rows.length);
	return { data: rows.slice((p.page - 1) * p.perPage, p.page * p.perPage), pagination: p };
}

export const without = (input: Record<string, any>, ...keys: string[]) =>
	Object.fromEntries(Object.entries(input).filter(([k]) => !keys.includes(k)));

export const iso = (v: number | Date | null | undefined) =>
	v === null || v === undefined ? null : new Date(v).toISOString();

export const answered = (res: Record<string, any>): Result => ({ data: without(res, "ok") });

export const isoDate = (description: string): Field => ({
	type: "string",
	description: `${description} An ISO 8601 date, in UTC unless it has an offset.`,
	date: true,
	pattern: "^\\d{4}-\\d{2}-\\d{2}([T ][0-9:.]+(Z|[+-]\\d{2}:?\\d{2})?)?$",
});

/** Text in each language, such as { "en": "Hello", "es": "Hola" }. */
export const perLocale = (description: string, value: Field): Field => ({
	type: "object",
	description,
	properties: Object.fromEntries(LOCALES.map((l) => [l, value])),
});
