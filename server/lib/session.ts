import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, users } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { hmac, randomToken, safeEqual, sha256Hex } from "./crypto";
import type { Role } from "./permissions";
import { getSigningKey } from "./signing-key";

/** Sessions last 30 days on a device. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 6 * 60 * 60 * 1000;

export interface SessionUser {
	id: string;
	email: string;
	name: string | null;
	locale: string;
	newsOptIn: boolean;
	role: Role | null;
	/** Editors limited to some courses: their course IDs. Null means all courses. */
	courseAccess: string[] | null;
	/** Invited by an admin, or booked a call: may watch when it's "Invited people only". */
	invited: boolean;
}

export interface CurrentSession {
	sessionId: string;
	user: SessionUser;
}

/** `__Host-` cookies need HTTPS; local development on http://localhost uses a plain name. */
export function cookieName(request: Request): string {
	return new URL(request.url).protocol === "https:"
		? "__Host-academy_session"
		: "academy_session";
}

export function readCookie(request: Request, name: string): string | null {
	const header = request.headers.get("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const i = part.indexOf("=");
		if (i === -1) continue;
		if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
	}
	return null;
}

function serializeCookie(request: Request, value: string, maxAgeSec: number): string {
	const secure = new URL(request.url).protocol === "https:";
	return [
		`${cookieName(request)}=${encodeURIComponent(value)}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		secure ? "Secure" : "",
		`Max-Age=${maxAgeSec}`,
	]
		.filter(Boolean)
		.join("; ");
}

export function clearSessionCookie(request: Request): string {
	return serializeCookie(request, "", 0);
}

/** Creates a session row and returns the Set-Cookie header value for it. */
export async function createSession(
	env: AppEnv,
	db: Db,
	request: Request,
	userId: string,
): Promise<string> {
	const token = randomToken();
	const now = Date.now();
	await db.insert(sessions).values({
		id: await sha256Hex(token),
		userId,
		expiresAt: new Date(now + SESSION_TTL_MS),
		lastUsedAt: new Date(now),
		userAgent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
	});
	const signature = await hmac(await getSigningKey(env, db), `session:${token}`);
	return serializeCookie(request, `${token}.${signature}`, SESSION_TTL_MS / 1000);
}

/** Reads and checks the session cookie. Returns null when it's missing, forged, expired or revoked. */
export async function getSession(
	env: AppEnv,
	db: Db,
	request: Request,
	ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<CurrentSession | null> {
	const raw = readCookie(request, cookieName(request));
	if (!raw) return null;
	const dot = raw.lastIndexOf(".");
	if (dot <= 0) return null;
	const token = raw.slice(0, dot);
	const signature = raw.slice(dot + 1);
	const expected = await hmac(await getSigningKey(env, db), `session:${token}`);
	if (!safeEqual(signature, expected)) return null;

	const id = await sha256Hex(token);
	const now = new Date();
	const row = await db
		.select({
			sessionId: sessions.id,
			lastUsedAt: sessions.lastUsedAt,
			id: users.id,
			email: users.email,
			name: users.name,
			locale: users.locale,
			newsOptIn: users.newsOptIn,
			role: users.role,
			courseAccess: users.courseAccess,
			invitedAt: users.invitedAt,
		})
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
		.get();
	if (!row) return null;

	if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
		const touch = db.update(sessions).set({ lastUsedAt: now }).where(eq(sessions.id, id)).run();
		if (ctx) ctx.waitUntil(touch);
		else await touch;
	}

	return {
		sessionId: row.sessionId,
		user: {
			id: row.id,
			email: row.email,
			name: row.name,
			locale: row.locale,
			newsOptIn: row.newsOptIn,
			role: row.role,
			courseAccess: row.role === "editor" ? (row.courseAccess ?? null) : null,
			invited: !!row.invitedAt,
		},
	};
}

export async function revokeSession(db: Db, sessionId: string): Promise<void> {
	await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
}

/** Signs a person out on every device, such as after a role change or account deletion. */
export async function revokeAllSessions(db: Db, userId: string): Promise<void> {
	await db
		.update(sessions)
		.set({ revokedAt: new Date() })
		.where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}
