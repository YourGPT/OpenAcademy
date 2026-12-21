import type { Db } from "../db";
import type { AppEnv } from "../env";
import { randomToken } from "./crypto";
import { setSettingIfAbsent } from "./settings";

let cachedFallback: string | null = null;

/**
 * The key that signs session cookies and hashes sign-in codes: SESSION_SECRET when it's set.
 * If a deploy couldn't set it, a random key is made once and kept in D1, so sign-in still works.
 */
export async function getSigningKey(env: AppEnv, db: Db): Promise<string> {
	if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 16) return env.SESSION_SECRET;
	if (cachedFallback) return cachedFallback;
	const stored = await setSettingIfAbsent(db, "auth.fallbackSecret", randomToken());
	cachedFallback = stored ?? randomToken();
	return cachedFallback;
}

export function signingKeySource(env: AppEnv): "secret" | "database" {
	return env.SESSION_SECRET && env.SESSION_SECRET.length >= 16 ? "secret" : "database";
}
