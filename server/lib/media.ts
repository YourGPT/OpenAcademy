/**
 * Videos, audio, captions and images are served from R2 by the Worker, with range requests for
 * seeking. Pages hand out signed links (valid a few hours), so a Link only or Hidden course's
 * files can't be fetched without the page that shows them.
 */
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { hmac, safeEqual } from "./crypto";
import { contentTypeFor } from "./folder";
import { getSigningKey } from "./signing-key";

const HOUR = 3600;

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/**
 * A signed /media link to an R2 object. Expiry is rounded to the hour so the same link repeats
 * within an hour and browsers can cache the video's ranges.
 */
export async function signMediaUrl(
	env: AppEnv,
	db: Db,
	key: string,
	ttlHours = 6,
): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const exp = Math.ceil(now / HOUR) * HOUR + ttlHours * HOUR;
	const sig = (await hmac(await getSigningKey(env, db), `media:${key}:${exp}`)).slice(0, 32);
	return `/media/${encodeKey(key)}?e=${exp}&s=${sig}`;
}

export async function verifyMediaSignature(
	env: AppEnv,
	db: Db,
	key: string,
	exp: string | null,
	sig: string | null,
): Promise<boolean> {
	if (!exp || !sig) return false;
	const expires = Number(exp);
	if (!Number.isFinite(expires) || expires < Date.now() / 1000) return false;
	const expected = (await hmac(await getSigningKey(env, db), `media:${key}:${expires}`)).slice(
		0,
		32,
	);
	return safeEqual(sig, expected);
}

/** Serves an R2 object, honouring Range and If-None-Match. */
export async function serveObject(
	bucket: R2Bucket,
	key: string,
	request: Request,
	cacheControl: string | ((object: R2Object) => string) = "private, max-age=3600",
): Promise<Response> {
	const range = request.headers.get("range");
	const object = await bucket.get(key, {
		range: range ? request.headers : undefined,
		onlyIf: request.headers.get("if-none-match") ? request.headers : undefined,
	});
	if (!object) return new Response("Not found", { status: 404 });
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	if (!headers.has("content-type")) headers.set("content-type", contentTypeFor(key));
	headers.set("etag", object.httpEtag);
	headers.set("accept-ranges", "bytes");
	headers.set(
		"cache-control",
		typeof cacheControl === "string" ? cacheControl : cacheControl(object),
	);
	if (!("body" in object) || !object.body) {
		// The If-None-Match precondition matched.
		return new Response(null, { status: 304, headers });
	}
	if (range && object.range) {
		const r = object.range as { offset?: number; length?: number; suffix?: number };
		const offset = r.suffix !== undefined ? object.size - r.suffix : (r.offset ?? 0);
		const length = r.suffix !== undefined ? r.suffix : (r.length ?? object.size - offset);
		headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
		headers.set("content-length", String(length));
		return new Response(object.body, { status: 206, headers });
	}
	headers.set("content-length", String(object.size));
	return new Response(object.body, { headers });
}
