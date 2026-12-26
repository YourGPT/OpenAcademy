/**
 * API keys for the management API and the MCP server. The full key is shown once, when it's made;
 * D1 keeps its SHA-256 (enough for a key with 256 random bits). A key acts as its creator with the
 * role and course limits they have at that moment, so it can never do more than they can.
 */
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { apiKeys, users } from "../../db/schema";
import type { Db } from "../db";
import { randomToken, sha256Hex } from "../lib/crypto";
import { canManageRole, type Role } from "../lib/permissions";
import type { CurrentSession } from "../lib/session";
import { audit, toSessionUser } from "./accounts";

type ApiKeyRow = typeof apiKeys.$inferSelect;

/** So a leaked key is easy to recognize, for people and for secret scanners. */
const KEY_START = "yga_";
const KEY_PATTERN = /^yga_[A-Za-z0-9_-]{43}$/;
const MAX_ACTIVE_KEYS = 50;
const MAX_KEY_DAYS = 365;
const TOUCH_EVERY_MS = 60_000;

const active = (now: Date) =>
	and(isNull(apiKeys.revokedAt), or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)));

const cleanName = (name: unknown) =>
	String(name ?? "")
		.trim()
		.slice(0, 60);

export async function createKey(
	db: Db,
	actorId: string,
	input: { name?: unknown; access?: unknown; expiresInDays?: unknown },
): Promise<{ ok: true; id: string; token: string } | { ok: false; error: string }> {
	const name = cleanName(input.name);
	if (!name) return { ok: false, error: "name_required" };
	if (input.access !== "read" && input.access !== "write")
		return { ok: false, error: "invalid_access" };
	const days = input.expiresInDays ?? null;
	if (
		days !== null &&
		(!Number.isInteger(days) || Number(days) < 1 || Number(days) > MAX_KEY_DAYS)
	)
		return { ok: false, error: "invalid_expiry" };
	const now = new Date();
	if ((await db.$count(apiKeys, active(now))) >= MAX_ACTIVE_KEYS)
		return { ok: false, error: "too_many_keys" };
	const token = `${KEY_START}${randomToken()}`;
	const id = crypto.randomUUID();
	await db.insert(apiKeys).values({
		id,
		name,
		prefix: token.slice(0, KEY_START.length + 6),
		keyHash: await sha256Hex(token),
		access: input.access,
		createdBy: actorId,
		expiresAt: days === null ? null : new Date(now.getTime() + Number(days) * 86_400_000),
	});
	await audit(db, actorId, "api_key.create", id, {
		text: `made the ${input.access === "read" ? "read-only" : "read and write"} API key “${name}”`,
	});
	return { ok: true, id, token };
}

export type KeyStatus = "active" | "expired" | "revoked" | "no_access";

function keyStatus(key: ApiKeyRow, role: Role | null): KeyStatus {
	if (key.revokedAt) return "revoked";
	if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return "expired";
	return role ? "active" : "no_access";
}

/** Every key, newest first. Never the key itself or its hash. */
export async function listKeys(db: Db) {
	const rows = await db
		.select({ k: apiKeys, name: users.name, email: users.email, role: users.role })
		.from(apiKeys)
		.innerJoin(users, eq(users.id, apiKeys.createdBy))
		.orderBy(desc(apiKeys.createdAt))
		.limit(200)
		.all();
	return rows.map(({ k, name, email, role }) => ({
		id: k.id,
		name: k.name,
		prefix: k.prefix,
		access: k.access,
		status: keyStatus(k, role),
		creator: { id: k.createdBy, name: name || email, role },
		createdAt: k.createdAt.getTime(),
		expiresAt: k.expiresAt?.getTime() ?? null,
		lastUsedAt: k.lastUsedAt?.getTime() ?? null,
	}));
}

/** A key `actor` may change: their own, or one whose creator they can manage, as in Team members. */
async function manageableKey(
	db: Db,
	actor: { id: string; role: Role | null },
	keyId: string,
): Promise<ApiKeyRow | "not_found" | "forbidden"> {
	const row = await db
		.select({ k: apiKeys, role: users.role })
		.from(apiKeys)
		.innerJoin(users, eq(users.id, apiKeys.createdBy))
		.where(eq(apiKeys.id, keyId))
		.get();
	if (!row) return "not_found";
	if (row.k.createdBy !== actor.id && row.role && !canManageRole(actor.role, row.role))
		return "forbidden";
	return row.k;
}

/** Changes the name people see in the list. The key itself stays the same. */
export async function renameKey(
	db: Db,
	actor: { id: string; role: Role | null },
	keyId: string,
	input: unknown,
): Promise<"not_found" | "forbidden" | "name_required" | "key_revoked" | null> {
	const name = cleanName(input);
	if (!name) return "name_required";
	const key = await manageableKey(db, actor, keyId);
	if (typeof key === "string") return key;
	if (key.revokedAt) return "key_revoked";
	if (key.name === name) return null;
	await db.update(apiKeys).set({ name }).where(eq(apiKeys.id, keyId));
	await audit(db, actor.id, "api_key.rename", keyId, {
		text: `renamed the API key “${key.name}” to “${name}”`,
	});
	return null;
}

/** Revokes a key at once. */
export async function revokeKey(
	db: Db,
	actor: { id: string; role: Role | null },
	keyId: string,
): Promise<"not_found" | "forbidden" | null> {
	const key = await manageableKey(db, actor, keyId);
	if (typeof key === "string") return key;
	if (key.revokedAt) return null;
	await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyId));
	await audit(db, actor.id, "api_key.revoke", keyId, {
		text: `revoked the API key “${key.name}”`,
	});
	return null;
}

/** When someone leaves the team. */
export async function revokeKeysOf(db: Db, userId: string): Promise<void> {
	await db
		.update(apiKeys)
		.set({ revokedAt: new Date() })
		.where(and(eq(apiKeys.createdBy, userId), isNull(apiKeys.revokedAt)));
}

export interface KeySession {
	key: Pick<ApiKeyRow, "id" | "name" | "access">;
	session: CurrentSession;
}

/** Checks a key, and reads its creator's current role and courses. */
export async function authenticateKey(
	db: Db,
	token: string,
	ctx: { waitUntil(p: Promise<unknown>): void },
): Promise<
	KeySession | { error: "invalid_key" | "key_expired" | "key_revoked" | "key_no_access" }
> {
	if (!KEY_PATTERN.test(token)) return { error: "invalid_key" };
	const row = await db
		.select({ k: apiKeys, u: users })
		.from(apiKeys)
		.innerJoin(users, eq(users.id, apiKeys.createdBy))
		.where(eq(apiKeys.keyHash, await sha256Hex(token)))
		.get();
	if (!row) return { error: "invalid_key" };
	const status = keyStatus(row.k, row.u.role);
	if (status !== "active") return { error: `key_${status}` };
	const now = new Date();
	if (!row.k.lastUsedAt || now.getTime() - row.k.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
		ctx.waitUntil(
			db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, row.k.id)).run(),
		);
	}
	return {
		key: { id: row.k.id, name: row.k.name, access: row.k.access },
		session: { sessionId: `key:${row.k.id}`, user: toSessionUser(row.u) },
	};
}
