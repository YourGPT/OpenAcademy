/**
 * Settings › Emails (mounted at /api/admin), and the unsubscribe link (at /api/email).
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { users } from "../../db/schema";
import { isLocale } from "../../locales";
import { maskEmail, sendEmail } from "../lib/email";
import {
	cleanBrand,
	cleanEmailDoc,
	emailDef,
	emailProblems,
	INACTIVE_DAYS,
	isEmailKind,
	longFooters,
	sampleVars,
} from "../lib/email-model";
import { hit } from "../lib/rate-limit";
import { setSetting } from "../lib/settings";
import { audit } from "../services/accounts";
import { withCurrentAddresses } from "../services/asset-addresses";
import { composeEmail, saveEmail, switchEmail, unsubscribeUser } from "../services/emails";
import { getSiteInfo } from "../services/site";
import { type ApiContext, apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const emailsAdmin = new Hono<HonoEnv>();

/** The look every email shares, and when the inactivity reminder goes out. */
emailsAdmin.put("/emails/settings", requirePermission("emails.edit"), async (c) => {
	const body = await readJson<{ brand: unknown; inactiveDays: number }>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const actor = c.get("session")!.user.id;
	const long = longFooters((body.brand as { footer?: unknown } | null | undefined)?.footer);
	if (long.length) return apiError(c, 422, "footer_too_long", { locales: long });
	if (body.inactiveDays !== undefined) {
		const days = Number(body.inactiveDays);
		if (!Number.isInteger(days) || days < INACTIVE_DAYS.min || days > INACTIVE_DAYS.max)
			return apiError(c, 422, "invalid_days");
		await setSetting(db, "emails.options", { inactiveDays: days }, actor);
	}
	if (body.brand !== undefined)
		await setSetting(db, "emails.brand", cleanBrand(body.brand), actor);
	await audit(db, actor, "emails.settings", null, { text: "changed the look of emails" });
	return c.json({ ok: true });
});

emailsAdmin.put("/emails/:kind/switch", requirePermission("emails.edit"), async (c) => {
	const kind = c.req.param("kind");
	if (!isEmailKind(kind)) return apiError(c, 404, "not_found");
	const body = await readJson<{ enabled: boolean }>(c);
	if (typeof body?.enabled !== "boolean") return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const actor = c.get("session")!.user.id;
	if (!(await switchEmail(db, kind, body.enabled, actor))) return apiError(c, 409, "always_on");
	await audit(db, actor, "emails.switch", kind, {
		text: `turned ${body.enabled ? "on" : "off"} the “${emailDef(kind).name}” email`,
	});
	return c.json({ ok: true });
});

emailsAdmin.put("/emails/:kind/template", requirePermission("emails.edit"), async (c) => {
	const kind = c.req.param("kind");
	if (!isEmailKind(kind)) return apiError(c, 404, "not_found");
	const body = await readJson<{ doc: unknown }>(c);
	if (!body?.doc) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const doc = await withCurrentAddresses(db, cleanEmailDoc(body.doc));
	const problems = emailProblems(kind, doc, (await getSiteInfo(db)).defaultLocale);
	if (problems.length) return apiError(c, 422, "template_problems", { problems });
	const actor = c.get("session")!.user.id;
	await saveEmail(db, kind, doc, actor);
	await audit(db, actor, "emails.template", kind, {
		text: `edited the “${emailDef(kind).name}” email`,
	});
	return c.json({ ok: true, doc });
});

/** "Reset to default". */
emailsAdmin.delete("/emails/:kind/template", requirePermission("emails.edit"), async (c) => {
	const kind = c.req.param("kind");
	if (!isEmailKind(kind)) return apiError(c, 404, "not_found");
	const db = c.get("db");
	const actor = c.get("session")!.user.id;
	await saveEmail(db, kind, null, actor);
	await audit(db, actor, "emails.reset", kind, {
		text: `reset the “${emailDef(kind).name}” email to the default`,
	});
	return c.json({ ok: true });
});

/** Sends what's in the editor, with sample values, to the person editing and nobody else. */
emailsAdmin.post("/emails/:kind/test", requirePermission("emails.edit"), async (c) => {
	const kind = c.req.param("kind");
	if (!isEmailKind(kind)) return apiError(c, 404, "not_found");
	const body = await readJson<{ doc: unknown; locale: string }>(c);
	const db = c.get("db");
	const user = c.get("session")!.user;
	const limit = await hit(db, `email-test:${user.id}`, 20, 3600);
	if (!limit.ok) return apiError(c, 429, "rate_limited", { retryAfter: limit.retryAfter });
	const site = await getSiteInfo(db);
	const doc = body?.doc ? cleanEmailDoc(body.doc) : undefined;
	const problems = doc ? emailProblems(kind, doc, site.defaultLocale) : [];
	if (problems.length) return apiError(c, 422, "template_problems", { problems });
	const vars = sampleVars(kind, site.academyName);
	const message = await composeEmail(c.env, db, kind, {
		doc,
		site,
		vars,
		locale: isLocale(body?.locale) ? body!.locale! : site.defaultLocale,
		// A sample link: a test mustn't unsubscribe anyone.
		unsubscribeUrl: emailDef(kind).optional
			? "https://academy.example.com/unsubscribe"
			: undefined,
	});
	const result = await sendEmail(
		c.env,
		db,
		{ to: user.email, ...message, subject: `[Test] ${message.subject}` },
		`[email] No sender could send the test of "${kind}" to ${maskEmail(user.email)}.`,
	);
	return c.json({ ok: true, via: result.via, errors: result.errors, to: user.email });
});

export const emails = new Hono<HonoEnv>();

/** The signature in the link says whose choice it is, so no sign-in is needed. */
async function setNews(c: ApiContext, newsOptIn: boolean) {
	const db = c.get("db");
	const user = await unsubscribeUser(c.env, db, c.req.query("u"), c.req.query("s"));
	if (!user) return apiError(c, 403, "invalid_link");
	await db.update(users).set({ newsOptIn }).where(eq(users.id, user.id));
	return c.json({ ok: true });
}
emails.post("/unsubscribe", (c) => setNews(c, false));
emails.post("/resubscribe", (c) => setNews(c, true));
