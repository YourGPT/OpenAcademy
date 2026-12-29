import { eq } from "drizzle-orm";
import { auditLog, users } from "../../db/schema";
import { isLocale } from "../../locales";
import type { Db } from "../db";
import { plainName } from "../lib/names";
import type { Role } from "../lib/permissions";
import type { SessionUser } from "../lib/session";
import { getSiteInfo } from "./site";

export function toSessionUser(row: typeof users.$inferSelect): SessionUser {
	return {
		id: row.id,
		email: row.email,
		name: row.name,
		locale: row.locale,
		newsOptIn: row.newsOptIn,
		role: row.role,
		courseAccess: row.role === "editor" ? (row.courseAccess ?? null) : null,
		invited: !!row.invitedAt,
	};
}

/**
 * Signing in and signing up are the same step: a new email gets a new account. `firstSignIn` is
 * true the first time the email is verified (a learner invited or booked earlier counts too).
 */
export async function findOrCreateUser(
	db: Db,
	email: string,
	opts: {
		newsOptIn: boolean;
		locale: string;
		source?: "website" | "link";
		sourceLinkId?: string | null;
	},
): Promise<typeof users.$inferSelect & { firstSignIn: boolean }> {
	const locale = isLocale(opts.locale) ? opts.locale : "en";
	const now = new Date();
	const existing = await db.select().from(users).where(eq(users.email, email)).get();
	if (existing) {
		const updated = await db
			.update(users)
			.set({
				lastSignInAt: now,
				lastActiveAt: now,
				// Ticking the box opts in; leaving it unticked keeps their earlier choice.
				newsOptIn: existing.newsOptIn || opts.newsOptIn,
				// Invited or booked earlier: the page they first sign in from says their language.
				...(existing.lastSignInAt ? {} : { locale }),
			})
			.where(eq(users.id, existing.id))
			.returning()
			.get();
		return { ...(updated ?? existing), firstSignIn: !existing.lastSignInAt };
	}
	const created = await db
		.insert(users)
		.values({
			email,
			locale,
			newsOptIn: opts.newsOptIn,
			lastSignInAt: now,
			lastActiveAt: now,
			source: opts.source ?? "website",
			sourceLinkId: opts.sourceLinkId ?? null,
		})
		.onConflictDoUpdate({ target: users.email, set: { lastSignInAt: now } })
		.returning()
		.get();
	return { ...created, firstSignIn: true };
}

/**
 * A learner record for someone who hasn't signed in yet: an invitee of a booked call or of an
 * admin's invite. Keeps an existing learner as they are, and marks them as invited.
 */
export async function ensureLearner(
	db: Db,
	email: string,
	opts: {
		name?: string | null;
		locale?: string;
		source: "call" | "invite";
		sourceLinkId?: string | null;
	},
): Promise<typeof users.$inferSelect> {
	const existing = await db.select().from(users).where(eq(users.email, email)).get();
	const invitedAt = new Date();
	const name = plainName(opts.name ?? "") || null;
	if (existing) {
		const missing = {
			...(!existing.name && name ? { name } : {}),
			...(existing.invitedAt ? {} : { invitedAt }),
		};
		if (Object.keys(missing).length)
			await db.update(users).set(missing).where(eq(users.id, existing.id));
		return { ...existing, ...missing };
	}
	const locale =
		opts.locale && isLocale(opts.locale) ? opts.locale : (await getSiteInfo(db)).defaultLocale;
	return (
		db
			.insert(users)
			.values({
				email,
				name,
				locale,
				source: opts.source,
				sourceLinkId: opts.sourceLinkId ?? null,
				invitedAt,
			})
			// They signed up at this very moment.
			.onConflictDoUpdate({ target: users.email, set: { invitedAt } })
			.returning()
			.get()
	);
}

export async function setRole(db: Db, userId: string, role: Role | null, actorId?: string) {
	await db.update(users).set({ role }).where(eq(users.id, userId));
	await audit(db, actorId ?? userId, "team.role", userId, { role });
}

export interface KeyUse {
	id: string;
	name: string;
	via: "api" | "mcp";
	/** Whether this request has already written to the audit log. */
	logged: boolean;
}

/** Requests made with an API key: their database handle, so `audit` can name the key. */
const keyUses = new WeakMap<Db, KeyUse>();

export function markKeyUse(db: Db, use: Omit<KeyUse, "logged">): KeyUse {
	const entry = { ...use, logged: false };
	keyUses.set(db, entry);
	return entry;
}

export async function audit(
	db: Db,
	actorId: string | null,
	action: string,
	target?: string | null,
	data?: Record<string, unknown>,
) {
	const key = keyUses.get(db);
	if (key) key.logged = true;
	await db.insert(auditLog).values({
		actorId,
		action,
		target: target ?? null,
		data: key ? { ...data, apiKey: key.name, via: key.via } : (data ?? null),
		apiKeyId: key?.id ?? null,
	});
}
