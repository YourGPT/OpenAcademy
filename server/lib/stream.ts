/**
 * Cloudflare Stream through its REST API, with STREAM_API_TOKEN. Lessons stay in R2; Stream gets
 * a copy (it fetches a signed link to the MP4) and serves adaptive HLS. Every Stream video needs a
 * signed token to play: the Worker signs them with a Stream signing key (RS256), so playback
 * follows the same rules as the R2 links.
 *
 * https://developers.cloudflare.com/stream/uploading-videos/upload-via-link/
 * https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/
 */
import type { AppEnv } from "../env";

const API = "https://api.cloudflare.com/client/v4";
/** Stream refuses tokens that expire more than 24 hours after they're signed. */
const MAX_TOKEN_SECONDS = 24 * 3600;

export class StreamError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

interface Envelope<T> {
	success: boolean;
	errors?: { code?: number; message?: string }[];
	result: T;
}

async function call<T>(env: AppEnv, path: string, init: RequestInit = {}): Promise<T> {
	if (!env.STREAM_API_TOKEN) throw new StreamError("STREAM_API_TOKEN isn't set.", 0);
	const res = await fetch(`${API}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${env.STREAM_API_TOKEN}`,
			...(init.body ? { "content-type": "application/json" } : {}),
		},
	});
	const text = await res.text().catch(() => "");
	// A successful DELETE can answer with an empty body.
	if (res.ok && !text.trim()) return null as T;
	let body: Envelope<T> | null = null;
	try {
		body = JSON.parse(text) as Envelope<T>;
	} catch {
		body = null;
	}
	if (!res.ok || !body?.success) {
		const message = body?.errors?.[0]?.message ?? `Stream answered ${res.status}.`;
		throw new StreamError(message, res.status);
	}
	return body.result;
}

/** The account to use: R2_ACCOUNT_ID when set, else the only account the token can reach. */
export async function findAccountId(env: AppEnv): Promise<string> {
	if (env.R2_ACCOUNT_ID) return env.R2_ACCOUNT_ID;
	const accounts = await call<{ id: string }[]>(env, "/accounts?per_page=5");
	if (accounts.length === 1) return accounts[0].id;
	throw new StreamError(
		accounts.length
			? "The token reaches more than one account. Set R2_ACCOUNT_ID to choose one."
			: "The token can't see any account.",
		0,
	);
}

/** Lists one video: proves the token can use Stream on this account. */
export async function canUseStream(env: AppEnv, accountId: string): Promise<void> {
	await call<unknown[]>(env, `/accounts/${accountId}/stream?limit=1`);
}

/** A new signing key for playback tokens. The JWK is base64-encoded JSON, shown only once. */
export async function createSigningKey(
	env: AppEnv,
	accountId: string,
): Promise<{ id: string; jwk: string }> {
	const key = await call<{ id: string; jwk: string }>(env, `/accounts/${accountId}/stream/keys`, {
		method: "POST",
	});
	return { id: key.id, jwk: key.jwk };
}

/**
 * Asks Stream to fetch the video at `url` (a signed link to the R2 copy). Returns its UID, which
 * the caller saves at once: a retry then follows this copy instead of making another.
 */
export async function startCopy(
	env: AppEnv,
	accountId: string,
	url: string,
	name: string,
): Promise<string> {
	const video = await call<{ uid: string }>(env, `/accounts/${accountId}/stream/copy`, {
		method: "POST",
		body: JSON.stringify({ url, meta: { name }, requireSignedURLs: true }),
	});
	return video.uid;
}

/** Makes sure a video only plays with a signed token, whatever the copy call kept. Repeatable. */
export async function requireSignedUrls(
	env: AppEnv,
	accountId: string,
	uid: string,
): Promise<void> {
	await call(env, `/accounts/${accountId}/stream/${uid}`, {
		method: "POST",
		body: JSON.stringify({ requireSignedURLs: true }),
	});
}

export interface StreamVideoState {
	ready: boolean;
	/** queued, downloading, inprogress, ready, error… */
	state: string;
	error: string | null;
	/** https://customer-<code>.cloudflarestream.com/<uid>/manifest/video.m3u8 */
	hls: string | null;
}

export async function videoState(
	env: AppEnv,
	accountId: string,
	uid: string,
): Promise<StreamVideoState> {
	const v = await call<{
		readyToStream?: boolean;
		status?: { state?: string; errorReasonText?: string; errorReasonCode?: string };
		playback?: { hls?: string };
	}>(env, `/accounts/${accountId}/stream/${uid}`);
	const state = v.status?.state ?? "unknown";
	return {
		ready: Boolean(v.readyToStream),
		state,
		error:
			state === "error"
				? v.status?.errorReasonText ||
					v.status?.errorReasonCode ||
					"Stream couldn't encode it."
				: null,
		hls: v.playback?.hls ?? null,
	};
}

/** Deletes a Stream video. One that's already gone counts as deleted. */
export async function deleteVideo(env: AppEnv, accountId: string, uid: string): Promise<void> {
	try {
		await call(env, `/accounts/${accountId}/stream/${uid}`, { method: "DELETE" });
	} catch (error) {
		if (error instanceof StreamError && error.status === 404) return;
		throw error;
	}
}

/** customer-<code>.cloudflarestream.com from a playback URL. */
export function customerHostOf(hls: string | null): string | null {
	if (!hls) return null;
	try {
		const host = new URL(hls).host;
		return host.endsWith(".cloudflarestream.com") ? host : null;
	} catch {
		return null;
	}
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
const encodeJson = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A signed token for one video, valid `ttlSeconds` (24 hours at most). */
export async function signPlaybackToken(
	key: { keyId: string; jwk: string },
	uid: string,
	ttlSeconds: number,
	now = Date.now(),
): Promise<string> {
	const jwk = JSON.parse(atob(key.jwk)) as JsonWebKey;
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		jwk,
		{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
		false,
		["sign"],
	);
	const issued = Math.floor(now / 1000);
	const header = encodeJson({ alg: "RS256", kid: key.keyId });
	const payload = encodeJson({
		sub: uid,
		kid: key.keyId,
		exp: issued + Math.min(Math.max(60, ttlSeconds), MAX_TOKEN_SECONDS),
	});
	const signature = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		privateKey,
		new TextEncoder().encode(`${header}.${payload}`),
	);
	return `${header}.${payload}.${base64url(signature)}`;
}

/** The HLS manifest for a signed token: the token takes the video UID's place. */
export function hlsManifestUrl(customerHost: string, token: string): string {
	return `https://${customerHost}/${token}/manifest/video.m3u8`;
}
