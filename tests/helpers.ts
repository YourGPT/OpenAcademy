import { exports } from "cloudflare:workers";

export const ORIGIN = "http://academy.test";

/** Calls the Worker like a browser on the academy's own site would. */
export async function call(
	path: string,
	init: {
		method?: string;
		body?: unknown;
		cookie?: string;
		origin?: string | null;
		headers?: Record<string, string>;
	} = {},
): Promise<Response> {
	const headers = new Headers(init.headers);
	if (init.body !== undefined) headers.set("content-type", "application/json");
	if (init.cookie) headers.set("cookie", init.cookie);
	const method = init.method ?? (init.body === undefined ? "GET" : "POST");
	if (method !== "GET" && init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
	return exports.default.fetch(
		new Request(`${ORIGIN}/api${path}`, {
			method,
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		}),
	);
}

export async function json<T = Record<string, any>>(res: Response): Promise<T> {
	return (await res.json()) as T;
}

/** The session cookie from a Set-Cookie header, ready for a Cookie header. */
export function sessionCookie(res: Response): string {
	const header = res.headers.get("set-cookie") ?? "";
	const match = /(academy_session=[^;]+)/.exec(header);
	if (!match) throw new Error(`No session cookie in: ${header}`);
	return match[1];
}

/** In development and tests, the API keeps the last code sent to each address. */
export async function lastCode(email: string): Promise<string> {
	const res = await call(`/dev/last-code?email=${encodeURIComponent(email)}`);
	const data = await json<{ code: string }>(res);
	if (!data.code) throw new Error(`No code for ${email}`);
	return data.code;
}

/** Signs `email` in through the real code flow and returns the session cookie. */
export async function signIn(email: string, opts: { newsOptIn?: boolean } = {}): Promise<string> {
	const sent = await call("/auth/code", { body: { email, newsOptIn: opts.newsOptIn ?? false } });
	if (sent.status !== 200)
		throw new Error(`Code request failed: ${sent.status} ${await sent.text()}`);
	const code = await lastCode(email);
	const verified = await call("/auth/verify", { body: { email, code } });
	if (verified.status !== 200) throw new Error(`Verify failed: ${verified.status}`);
	return sessionCookie(verified);
}
