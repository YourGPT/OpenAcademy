import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { users } from "../db/schema";
import { getDb } from "../server/db";
import type { Role } from "../server/lib/permissions";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);

export async function member(role: Role, email: string, courseAccess: string[] | null = null) {
	const cookie = await signIn(email);
	await db.update(users).set({ role, courseAccess }).where(eq(users.email, email));
	const user = (await db.select().from(users).where(eq(users.email, email)).get())!;
	return { cookie, id: user.id };
}

export async function newKey(cookie: string, access: "read" | "write", name = `${access} key`) {
	const res = await call("/admin/api-keys", {
		cookie,
		body: { name, access, expiresInDays: 30 },
	});
	expect(res.status).toBe(200);
	return json<{ id: string; token: string }>(res);
}

/** A script's request: a key, and no cookie or Origin. */
export async function request(
	token: string | null,
	path: string,
	init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
	const auth = token ? { authorization: `Bearer ${token}` } : undefined;
	const res = await call(path, { ...init, origin: null, headers: { ...auth, ...init.headers } });
	const text = await res.text();
	return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
}
