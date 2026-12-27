import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema";

export type Db = ReturnType<typeof getDb>;

export function getDb(d1: D1Database) {
	return drizzle(d1, { schema });
}

/**
 * Runs several reads in one round trip and returns their rows, in order. D1 is in one region, so
 * every separate wait costs a trip there, and a request can have only six connections open.
 */
export async function readTogether<T extends object[][]>(
	db: Db,
	...queries: { [K in keyof T]: [sql: string, ...values: unknown[]] }
): Promise<T> {
	const d1 = db.$client;
	const results = await d1.batch(
		queries.map(([sql, ...values]) => d1.prepare(sql).bind(...values)),
	);
	return results.map((r) => r.results ?? []) as unknown as T;
}

export { schema };
