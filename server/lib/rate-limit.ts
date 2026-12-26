import type { Db } from "../db";

export interface RateLimitResult {
	ok: boolean;
	count: number;
	limit: number;
	/** Seconds until the window resets. */
	retryAfter: number;
}

/**
 * Counts one hit against `key` in a fixed window and says whether it's within `limit`.
 * Atomic in D1: one upsert that resets the window when it has passed.
 */
export async function hit(
	db: Db,
	key: string,
	limit: number,
	windowSec: number,
): Promise<RateLimitResult> {
	const now = Date.now();
	const resetAt = now + windowSec * 1000;
	const row = await db.$client
		.prepare(
			`INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2)
			 ON CONFLICT(key) DO UPDATE SET
			   count = CASE WHEN rate_limits.reset_at <= ?3 THEN 1 ELSE rate_limits.count + 1 END,
			   reset_at = CASE WHEN rate_limits.reset_at <= ?3 THEN ?2 ELSE rate_limits.reset_at END
			 RETURNING count, reset_at`,
		)
		.bind(key, resetAt, now)
		.first<{ count: number; reset_at: number }>();
	const count = row?.count ?? 1;
	const retryAfter = Math.max(1, Math.ceil(((row?.reset_at ?? resetAt) - now) / 1000));
	return { ok: count <= limit, count, limit, retryAfter };
}

/**
 * Seconds until none of these limits block, or 0 when none do now. Counts nothing, so a request
 * that's refused anyway doesn't use up a limit.
 */
export async function blockedFor(db: Db, limits: [key: string, limit: number][]): Promise<number> {
	const now = Date.now();
	const rows = await db.$client
		.prepare(
			`SELECT key, count, reset_at FROM rate_limits
			 WHERE reset_at > ? AND key IN (${limits.map(() => "?").join(", ")})`,
		)
		.bind(now, ...limits.map(([key]) => key))
		.all<{ key: string; count: number; reset_at: number }>();
	const max = new Map(limits);
	return Math.max(
		0,
		...(rows.results ?? [])
			.filter((r) => r.count >= (max.get(r.key) ?? Number.POSITIVE_INFINITY))
			.map((r) => Math.ceil((r.reset_at - now) / 1000)),
	);
}

/** Takes one hit back. */
export async function unhit(db: Db, key: string): Promise<void> {
	await db.$client
		.prepare("UPDATE rate_limits SET count = count - 1 WHERE key = ?1 AND count > 0")
		.bind(key)
		.run();
}

/** Deletes windows that have ended. Run by the hourly cleanup job. */
export async function pruneRateLimits(db: Db): Promise<void> {
	await db.$client.prepare("DELETE FROM rate_limits WHERE reset_at <= ?1").bind(Date.now()).run();
}

/** A short, non-reversible label for an IP address, so raw IPs aren't stored. */
export async function ipKey(request: Request): Promise<string> {
	const ip =
		request.headers.get("cf-connecting-ip") ??
		request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
		"local";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ip:${ip}`));
	return Array.from(new Uint8Array(digest).slice(0, 12), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}
