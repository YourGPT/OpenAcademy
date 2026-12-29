/**
 * Email-code sign-in. POST /api/auth/code sends a 6-digit code; POST /api/auth/verify checks it
 * and starts a session. The same flow confirms the first admin during setup (purpose "setup").
 */

import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { users } from "../../db/schema";
import { isLocale } from "../../locales";
import { isValidEmail, normalizeEmail } from "../env";
import {
	CODE_TTL_MS,
	type CodePurpose,
	issueCode,
	RESEND_COOLDOWN_SEC,
	resendWait,
	verifyCode,
} from "../lib/codes";
import { maskEmail } from "../lib/email";
import { blockedFor, hit, ipKey, unhit } from "../lib/rate-limit";
import { clearSessionCookie, createSession, revokeSession } from "../lib/session";
import { getSetting, isSetupComplete, setSetting } from "../lib/settings";
import { verifyTurnstile } from "../lib/turnstile";
import { refLinkId } from "../lib/visitor";
import { audit, findOrCreateUser, setRole, toSessionUser } from "../services/accounts";
import { track } from "../services/analytics";
import { welcomeLearner } from "../services/email-events";
import { sendCode } from "../services/emails";
import { acceptInvite } from "../services/team";
import { apiError, type HonoEnv, readJson, requireUser } from "./types";

/**
 * Per IP: codes an hour. Per email: codes an hour, and codes no sender could deliver (more, so an
 * admin who's still setting up email isn't locked out). Per IP: verify tries per 10 min.
 */
export const LIMITS = {
	codesPerIpPerHour: 20,
	codesPerEmailPerHour: 6,
	undeliveredPerEmailPerHour: 20,
	verifiesPerIpPer10Min: 30,
};

export const auth = new Hono<HonoEnv>();

auth.post("/code", async (c) => {
	const body = await readJson<{
		email: string;
		newsOptIn: boolean;
		locale: string;
		purpose: CodePurpose;
		turnstileToken: string;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const purpose: CodePurpose = body.purpose === "setup" ? "setup" : "signin";
	// Setup codes always go to ADMIN_EMAIL, whatever the browser sends.
	const email = normalizeEmail(
		purpose === "setup" ? c.env.ADMIN_EMAIL : String(body.email ?? ""),
	);
	if (!isValidEmail(email)) return apiError(c, 400, "invalid_email");
	const locale = isLocale(body.locale) ? body.locale : "en";
	const db = c.get("db");

	if (purpose === "setup" && (await isSetupComplete(db)))
		return apiError(c, 409, "setup_complete");

	if (!(await verifyTurnstile(c.env, body.turnstileToken, c.req.raw))) {
		return apiError(c, 400, "bot_check_failed");
	}

	const ipLimit = `code:ip:${await ipKey(c.req.raw)}`;
	const emailLimit = `code:email:${email}`;
	const undelivered = `code:undelivered:${email}`;
	const [blocked, { wait, usable }] = await Promise.all([
		blockedFor(db, [
			[ipLimit, LIMITS.codesPerIpPerHour],
			[emailLimit, LIMITS.codesPerEmailPerHour],
			[undelivered, LIMITS.undeliveredPerEmailPerHour],
		]),
		resendWait(db, email, purpose),
	]);
	if (blocked) return apiError(c, 429, "rate_limited", { retryAfter: blocked });
	if (wait) {
		const { via } = await getSetting(db, "email.status");
		return apiError(c, 429, "cooldown", { retryAfter: wait, sent: via !== "log", usable });
	}
	// Only a request that gets a code counts. These still decide when several arrive at once.
	for (const [key, max] of [
		[ipLimit, LIMITS.codesPerIpPerHour],
		[emailLimit, LIMITS.codesPerEmailPerHour],
	] as const) {
		const count = await hit(db, key, max, 3600);
		if (!count.ok) return apiError(c, 429, "rate_limited", { retryAfter: count.retryAfter });
	}

	const issued = await issueCode(c.env, db, {
		email,
		purpose,
		newsOptIn: body.newsOptIn === true,
		locale,
	});
	if (!issued.ok) return apiError(c, 429, "cooldown", { retryAfter: issued.retryAfter });

	const result = await sendCode(
		c.env,
		db,
		{ kind: "sign-in-code", to: email, locale, code: issued.code },
		`[academy] No email sender could send this, so here is the ${purpose === "setup" ? "setup" : "sign-in"} code for ${maskEmail(email)}: ${issued.code}`,
	);
	if (result.errors.length)
		console.warn(`[academy] Email problems: ${result.errors.join(" | ")}`);
	const sent = result.via !== "log";
	if (!sent) {
		await unhit(db, emailLimit);
		await hit(db, undelivered, LIMITS.undeliveredPerEmailPerHour, 3600);
	}

	if (import.meta.env.DEV) {
		// Local development only: lets the end-to-end tests read the code. Not in production builds.
		console.log(`[academy dev] Code for ${email}: ${issued.code}`);
		await c.env.KV.put(`dev:code:${email}`, issued.code, { expirationTtl: 600 });
	}

	return c.json({
		ok: true,
		/** False when no sender could deliver it: the code is only in the Worker's logs. */
		sent,
		resendAfter: RESEND_COOLDOWN_SEC,
		expiresIn: CODE_TTL_MS / 1000,
		from: c.env.EMAIL_FROM,
	});
});

auth.post("/verify", async (c) => {
	const body = await readJson<{ email: string; code: string; purpose: CodePurpose }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const purpose: CodePurpose = body.purpose === "setup" ? "setup" : "signin";
	const email = normalizeEmail(
		purpose === "setup" ? c.env.ADMIN_EMAIL : String(body.email ?? ""),
	);
	const code = String(body.code ?? "");
	if (!isValidEmail(email)) return apiError(c, 400, "invalid_email");
	const db = c.get("db");

	const ip = await ipKey(c.req.raw);
	const limit = await hit(db, `verify:ip:${ip}`, LIMITS.verifiesPerIpPer10Min, 600);
	if (!limit.ok) return apiError(c, 429, "rate_limited", { retryAfter: limit.retryAfter });

	if (purpose === "setup" && (await isSetupComplete(db)))
		return apiError(c, 409, "setup_complete");

	const result = await verifyCode(c.env, db, { email, purpose, code });
	if (!result.ok) {
		if (result.reason === "mismatch")
			return apiError(c, 400, "mismatch", { triesLeft: result.triesLeft });
		return apiError(c, 400, result.reason);
	}

	const ref = refLinkId(c.req.raw);
	let user = await findOrCreateUser(db, email, {
		newsOptIn: result.newsOptIn,
		locale: result.locale,
		source: ref ? "link" : "website",
		sourceLinkId: ref,
	});
	// Someone invited to the team gets their role on sign-in.
	if (purpose === "signin" && !user.role) {
		const joined = await acceptInvite(db, user);
		if (joined) user = { ...joined, firstSignIn: user.firstSignIn };
	}
	if (user.firstSignIn && !user.role && purpose !== "setup") {
		await track(db, "signed_up", {
			userId: user.id,
			locale: user.locale,
			data: { source: user.source },
		});
		await welcomeLearner(c.env, db, user);
	}
	if (purpose === "setup" && user.role !== "owner") {
		await setRole(db, user.id, "owner");
		await setSetting(
			db,
			"academy",
			{ ...(await getSetting(db, "academy")), contactEmail: email },
			user.id,
		);
		const fresh = await db.select().from(users).where(eq(users.id, user.id)).get();
		if (fresh) user = { ...fresh, firstSignIn: user.firstSignIn };
		await audit(db, user.id, "setup.owner_confirmed", user.id);
	}

	const cookie = await createSession(c.env, db, c.req.raw, user.id);
	c.header("Set-Cookie", cookie, { append: true });
	return c.json({ ok: true, user: toSessionUser(user) });
});

auth.post("/accept-invite", requireUser, async (c) => {
	const body = await readJson<{ inviteId: string }>(c);
	const id = body?.inviteId;
	if (typeof id !== "string" || !id || id.length > 64) return apiError(c, 400, "invalid_invite");
	const joined = await acceptInvite(c.get("db"), c.get("session")!.user, id);
	if (!joined) return apiError(c, 409, "invite_unavailable");
	return c.json({ ok: true });
});

auth.post("/sign-out", async (c) => {
	const session = c.get("session");
	if (session) await revokeSession(c.get("db"), session.sessionId);
	c.header("Set-Cookie", clearSessionCookie(c.req.raw), { append: true });
	return c.json({ ok: true });
});
