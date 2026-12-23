/**
 * Who is watching when nobody is signed in.
 *
 * - A personal pre-call link (/b/<slug>) sets a signed "guest" cookie with the invitee's learner
 *   id, so their progress and questions count toward their booking without signing in. Signing
 *   in later with the same email keeps all of it.
 * - A share link sets a "ref" cookie, so a learner who signs up afterwards is counted as coming
 *   from that link.
 */

import type { Db } from "../db";
import type { AppEnv } from "../env";
import { hmac, safeEqual } from "./crypto";
import { readCookie } from "./session";
import { getSigningKey } from "./signing-key";

const GUEST = "academy_guest";
const REF = "academy_ref";
const GUEST_DAYS = 60;
const REF_DAYS = 30;

function cookie(request: Request, name: string, value: string, maxAgeSec: number): string {
	const secure = new URL(request.url).protocol === "https:";
	return [
		`${name}=${encodeURIComponent(value)}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		secure ? "Secure" : "",
		`Max-Age=${maxAgeSec}`,
	]
		.filter(Boolean)
		.join("; ");
}

export async function guestCookie(
	env: AppEnv,
	db: Db,
	request: Request,
	userId: string,
): Promise<string> {
	const sig = await hmac(await getSigningKey(env, db), `guest:${userId}`);
	return cookie(request, GUEST, `${userId}.${sig}`, GUEST_DAYS * 86_400);
}

/** The learner id from a valid guest cookie, or null. */
export async function guestUserId(env: AppEnv, db: Db, request: Request): Promise<string | null> {
	const raw = readCookie(request, GUEST);
	if (!raw) return null;
	const dot = raw.lastIndexOf(".");
	if (dot < 1) return null;
	const userId = raw.slice(0, dot);
	const expected = await hmac(await getSigningKey(env, db), `guest:${userId}`);
	return safeEqual(raw.slice(dot + 1), expected) ? userId : null;
}

export function refCookie(request: Request, linkId: string): string {
	return cookie(request, REF, linkId, REF_DAYS * 86_400);
}

export function refLinkId(request: Request): string | null {
	const raw = readCookie(request, REF);
	return raw && /^[\w-]{1,64}$/.test(raw) ? raw : null;
}
