const encoder = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

/** Plain Base64 of a file of a few megabytes, in steps: one call can't take that many arguments. */
export function toBase64(buf: ArrayBuffer): string {
	const bytes = new Uint8Array(buf);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

/** Bytes from plain Base64. Throws when the text isn't Base64. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomBytes(n: number): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(n));
}

/** A URL-safe random token with 256 bits of entropy. */
export function randomToken(): string {
	return toBase64Url(randomBytes(32));
}

/** A uniformly random 6-digit code, such as "048213". */
export function randomCode(): string {
	const limit = 4_294_000_000; // largest multiple of 1,000,000 below 2^32
	const buf = new Uint32Array(1);
	for (;;) {
		crypto.getRandomValues(buf);
		if (buf[0] < limit) return String(buf[0] % 1_000_000).padStart(6, "0");
	}
}

export async function sha256Hex(input: string): Promise<string> {
	return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(input)));
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
	let key = keyCache.get(secret);
	if (!key) {
		key = crypto.subtle.importKey(
			"raw",
			encoder.encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		keyCache.set(secret, key);
	}
	return key;
}

export async function hmac(secret: string, message: string): Promise<string> {
	const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(message));
	return toBase64Url(sig);
}

/** HMAC-SHA256 as lowercase hex, the format webhook signatures use. */
export async function hmacHex(secret: string, message: string): Promise<string> {
	const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(message));
	return toHex(sig);
}

/** Compares two strings in time that doesn't depend on where they differ. */
export function safeEqual(a: string, b: string): boolean {
	const ab = encoder.encode(a);
	const bb = encoder.encode(b);
	if (ab.length !== bb.length) return false;
	let diff = 0;
	for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
	return diff === 0;
}
