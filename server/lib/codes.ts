import { and, desc, eq, isNull } from "drizzle-orm";
import { loginCodes } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { hmac, randomCode, safeEqual } from "./crypto";
import { getSigningKey } from "./signing-key";

/** The design's rules: a 6-digit code, valid 10 minutes, 3 tries, then a new code. */
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 3;
/** Wait this long before sending another code to the same address. */
export const RESEND_COOLDOWN_SEC = 60;

export type CodePurpose = "signin" | "setup" | "test";

async function hashCode(env: AppEnv, db: Db, email: string, purpose: string, code: string) {
	return hmac(await getSigningKey(env, db), `code:${purpose}:${email}:${code}`);
}

export type IssueResult =
	{ ok: true; code: string; id: string } | { ok: false; reason: "cooldown"; retryAfter: number };

/**
 * Seconds until another code can go to `email` (0: now), and whether the last one still works. One
 * that signed someone in doesn't count: they need a new one to sign in again. One that ran out of
 * tries does.
 */
export async function resendWait(
	db: Db,
	email: string,
	purpose: CodePurpose,
): Promise<{ wait: number; usable: boolean }> {
	const latest = await db
		.select({
			createdAt: loginCodes.createdAt,
			consumedAt: loginCodes.consumedAt,
			attempts: loginCodes.attempts,
		})
		.from(loginCodes)
		.where(and(eq(loginCodes.email, email), eq(loginCodes.purpose, purpose)))
		.orderBy(desc(loginCodes.createdAt))
		.get();
	const usable = Boolean(latest && !latest.consumedAt);
	if (!latest || (latest.consumedAt && latest.attempts < CODE_MAX_ATTEMPTS))
		return { wait: 0, usable };
	const elapsed = (Date.now() - latest.createdAt.getTime()) / 1000;
	return { wait: Math.max(0, Math.ceil(RESEND_COOLDOWN_SEC - elapsed)), usable };
}

/** Makes a new code for `email`, replacing any earlier one still waiting. */
export async function issueCode(
	env: AppEnv,
	db: Db,
	opts: { email: string; purpose: CodePurpose; newsOptIn?: boolean; locale?: string },
): Promise<IssueResult> {
	const { wait } = await resendWait(db, opts.email, opts.purpose);
	if (wait) return { ok: false, reason: "cooldown", retryAfter: wait };
	const now = Date.now();

	await db
		.update(loginCodes)
		.set({ consumedAt: new Date(now) })
		.where(
			and(
				eq(loginCodes.email, opts.email),
				eq(loginCodes.purpose, opts.purpose),
				isNull(loginCodes.consumedAt),
			),
		);

	const code = randomCode();
	const id = crypto.randomUUID();
	await db.insert(loginCodes).values({
		id,
		email: opts.email,
		purpose: opts.purpose,
		codeHash: await hashCode(env, db, opts.email, opts.purpose, code),
		newsOptIn: opts.newsOptIn ?? false,
		locale: opts.locale ?? "en",
		createdAt: new Date(now),
		expiresAt: new Date(now + CODE_TTL_MS),
	});
	return { ok: true, code, id };
}

export type VerifyResult =
	| { ok: true; newsOptIn: boolean; locale: string }
	| { ok: false; reason: "mismatch"; triesLeft: number }
	| { ok: false; reason: "expired" | "too_many_tries" };

/** Checks a code. Each wrong guess uses a try; the third wrong one ends the code. */
export async function verifyCode(
	env: AppEnv,
	db: Db,
	opts: { email: string; purpose: CodePurpose; code: string },
): Promise<VerifyResult> {
	const now = Date.now();
	const row = await db
		.select()
		.from(loginCodes)
		.where(
			and(
				eq(loginCodes.email, opts.email),
				eq(loginCodes.purpose, opts.purpose),
				isNull(loginCodes.consumedAt),
			),
		)
		.orderBy(desc(loginCodes.createdAt))
		.get();

	if (!row) return { ok: false, reason: "expired" };
	if (row.expiresAt.getTime() <= now) {
		await db
			.update(loginCodes)
			.set({ consumedAt: new Date(now) })
			.where(eq(loginCodes.id, row.id));
		return { ok: false, reason: "expired" };
	}
	if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, reason: "too_many_tries" };

	const digits = opts.code.replace(/\D/g, "");
	const candidate = await hashCode(env, db, opts.email, opts.purpose, digits);

	if (digits.length === 6 && safeEqual(candidate, row.codeHash)) {
		// Consume atomically, so one code can't start two sessions.
		const used = await db.$client
			.prepare(
				"UPDATE login_codes SET consumed_at = ?1 WHERE id = ?2 AND consumed_at IS NULL RETURNING id",
			)
			.bind(now, row.id)
			.first();
		if (!used) return { ok: false, reason: "expired" };
		return { ok: true, newsOptIn: row.newsOptIn, locale: row.locale };
	}

	const updated = await db.$client
		.prepare(
			`UPDATE login_codes SET attempts = attempts + 1,
			   consumed_at = CASE WHEN attempts + 1 >= ?1 THEN ?2 ELSE consumed_at END
			 WHERE id = ?3 AND consumed_at IS NULL RETURNING attempts`,
		)
		.bind(CODE_MAX_ATTEMPTS, now, row.id)
		.first<{ attempts: number }>();
	const attempts = updated?.attempts ?? CODE_MAX_ATTEMPTS;
	const triesLeft = Math.max(0, CODE_MAX_ATTEMPTS - attempts);
	if (triesLeft === 0) return { ok: false, reason: "too_many_tries" };
	return { ok: false, reason: "mismatch", triesLeft };
}

/** Deletes codes that ended more than a day ago. Run by the hourly cleanup job. */
export async function pruneCodes(db: Db): Promise<void> {
	await db.$client
		.prepare("DELETE FROM login_codes WHERE expires_at <= ?1")
		.bind(Date.now() - 24 * 60 * 60 * 1000)
		.run();
}
