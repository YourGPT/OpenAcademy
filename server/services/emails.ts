/**
 * Sends the academy's emails. An event writes one row to email_sends (its unique key means a
 * repeated event adds nothing), and a queue message per row sends it, so one that fails is retried
 * alone and never blocks the rest. Sign-in codes go straight out and aren't stored.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { emailSends, emailTemplates, users } from "../../db/schema";
import { isLocale, type Locale, localeDir } from "../../locales";
import type { Db } from "../db";
import { type AppEnv, isValidEmail, siteOrigin } from "../env";
import { hmac, safeEqual } from "../lib/crypto";
import {
	emailSenders,
	maskEmail,
	type OutgoingEmail,
	type SendResult,
	sendEmail,
} from "../lib/email";
import { defaultEmail, EMAIL_TEXTS } from "../lib/email-defaults";
import {
	cleanBrand,
	EMAILS,
	type EmailDoc,
	type EmailKind,
	emailDef,
	isEmailKind,
} from "../lib/email-model";
import { type RenderedEmail, renderEmail } from "../lib/email-render";
import { getSetting, getSettings, setSetting } from "../lib/settings";
import { getSigningKey } from "../lib/signing-key";
import { getSiteInfo, type SiteInfo } from "./site";

export type EmailSend = typeof emailSends.$inferSelect;

/** The first try and the queue's three retries (max_retries in wrangler.jsonc). */
const MAX_ATTEMPTS = 4;
const HOUR = 3600_000;

// --- Switches ------------------------------------------------------------------------------------

/** These emails had a switch before Settings › Emails. Both places change the same setting. */
const NOTIFICATION_KEYS = {
	"upload-ready": "upload",
	"upload-missing": "missing",
	"weekly-summary": "weekly",
} as const;

export async function emailSwitches(db: Db): Promise<Record<EmailKind, boolean>> {
	const [rows, stored] = await Promise.all([
		db
			.select({ kind: emailTemplates.kind, enabled: emailTemplates.enabled })
			.from(emailTemplates)
			.all(),
		getSettings(db, ["notifications", "booking"]),
	]);
	const saved = new Map(rows.map((r) => [r.kind, r.enabled]));
	const out = {} as Record<EmailKind, boolean>;
	for (const def of EMAILS as readonly ReturnType<typeof emailDef>[]) {
		const kind = def.id as EmailKind;
		if (def.locked) out[kind] = true;
		else if (kind === "call-booked") out[kind] = stored.booking.emailInvitees;
		else if (kind in NOTIFICATION_KEYS)
			out[kind] =
				stored.notifications[NOTIFICATION_KEYS[kind as keyof typeof NOTIFICATION_KEYS]];
		else out[kind] = saved.get(kind) ?? !def.offByDefault;
	}
	return out;
}

export async function emailOn(db: Db, kind: EmailKind): Promise<boolean> {
	return emailDef(kind).locked ? true : (await emailSwitches(db))[kind];
}

/** False when the email can't be switched off. */
export async function switchEmail(
	db: Db,
	kind: EmailKind,
	enabled: boolean,
	actorId: string,
): Promise<boolean> {
	if (emailDef(kind).locked) return false;
	if (kind === "call-booked") {
		const booking = await getSetting(db, "booking");
		await setSetting(db, "booking", { ...booking, emailInvitees: enabled }, actorId);
	} else if (kind in NOTIFICATION_KEYS) {
		const key = NOTIFICATION_KEYS[kind as keyof typeof NOTIFICATION_KEYS];
		const all = await getSetting(db, "notifications");
		await setSetting(db, "notifications", { ...all, [key]: enabled }, actorId);
	} else {
		await db
			.insert(emailTemplates)
			.values({ kind, enabled, updatedBy: actorId })
			.onConflictDoUpdate({
				target: emailTemplates.kind,
				set: { enabled, updatedBy: actorId, updatedAt: new Date() },
			});
	}
	return true;
}

// --- Templates -----------------------------------------------------------------------------------

export async function savedEmail(db: Db, kind: EmailKind): Promise<EmailDoc | null> {
	const row = await db
		.select({ doc: emailTemplates.doc })
		.from(emailTemplates)
		.where(eq(emailTemplates.kind, kind))
		.get();
	return row?.doc ?? null;
}

/** Saves a template, or goes back to the built-in one with null. Keeps the switch. */
export async function saveEmail(db: Db, kind: EmailKind, doc: EmailDoc | null, actorId: string) {
	await db
		.insert(emailTemplates)
		.values({ kind, doc, updatedBy: actorId })
		.onConflictDoUpdate({
			target: emailTemplates.kind,
			set: { doc, updatedBy: actorId, updatedAt: new Date() },
		});
}

/** The language to write in: the person's own when the academy offers it, else its default. */
export function offeredLocale(
	site: Pick<SiteInfo, "locales" | "defaultLocale">,
	...wanted: (string | null | undefined)[]
): Locale {
	for (const l of wanted) if (isLocale(l) && (site.locales as string[]).includes(l)) return l;
	return site.defaultLocale;
}

/** A page's full address, in a language. */
export function pageUrl(
	origin: string,
	site: Pick<SiteInfo, "defaultLocale">,
	locale: string,
	path: string,
): string {
	return `${origin}${locale === site.defaultLocale ? "" : `/${locale}`}${path}`;
}

/** The logo for email, or null: email apps don't show SVG, so the name stands in for one. */
export function emailLogo(site: Pick<SiteInfo, "logoUrl">): string | null {
	return site.logoUrl && !/\.svg$/i.test(site.logoUrl) ? site.logoUrl : null;
}

/** Fills in a template. If an edited one can't be drawn, the built-in one goes out instead. */
export async function composeEmail(
	env: AppEnv,
	db: Db,
	kind: EmailKind,
	opts: {
		locale: string;
		vars: Record<string, string>;
		/** An unsaved template, for a test send. */
		doc?: EmailDoc;
		site?: SiteInfo;
		unsubscribeUrl?: string;
	},
): Promise<RenderedEmail> {
	const [site, brand, saved] = await Promise.all([
		opts.site ?? getSiteInfo(db),
		getSetting(db, "emails.brand"),
		opts.doc ?? savedEmail(db, kind),
	]);
	const locale: Locale = isLocale(opts.locale) ? opts.locale : site.defaultLocale;
	const shared = EMAIL_TEXTS[locale].shared;
	const draw = (doc: EmailDoc) =>
		renderEmail(doc, {
			locale,
			dir: localeDir(locale),
			defaultLocale: site.defaultLocale,
			vars: { ...opts.vars, academy: site.academyName },
			brand: cleanBrand(brand),
			origin: siteOrigin(env),
			logo: emailLogo(site),
			unsubscribe: opts.unsubscribeUrl
				? {
						reason: shared.unsubscribeReason,
						label: shared.unsubscribe,
						url: opts.unsubscribeUrl,
					}
				: undefined,
		});
	try {
		return draw(saved ?? defaultEmail(kind));
	} catch (error) {
		console.error(
			`[email] the edited "${kind}" template failed, so the built-in one is used`,
			error,
		);
		return draw(defaultEmail(kind));
	}
}

/** A sign-in or test code: sent at once and never stored. */
export async function sendCode(
	env: AppEnv,
	db: Db,
	opts: { kind: "sign-in-code" | "test-code"; to: string; locale: string; code: string },
	logLine: string,
): Promise<SendResult> {
	const code = `${opts.code.slice(0, 3)} ${opts.code.slice(3)}`;
	const message = await composeEmail(env, db, opts.kind, { locale: opts.locale, vars: { code } });
	return sendEmail(env, db, { to: opts.to, ...message }, logLine);
}

// --- Unsubscribe ---------------------------------------------------------------------------------

async function unsubscribeSignature(env: AppEnv, db: Db, userId: string): Promise<string> {
	return (await hmac(await getSigningKey(env, db), `unsubscribe:${userId}`)).slice(0, 32);
}

/** Whose link this is, or null. The link works without signing in and doesn't expire. */
export async function unsubscribeUser(env: AppEnv, db: Db, id: unknown, sig: unknown) {
	if (typeof id !== "string" || typeof sig !== "string" || !id || id.length > 64) return null;
	if (!safeEqual(sig, await unsubscribeSignature(env, db, id))) return null;
	return (await db.select().from(users).where(eq(users.id, id)).get()) ?? null;
}

async function unsubscribeLinks(
	env: AppEnv,
	db: Db,
	site: SiteInfo,
	userId: string,
	locale: string,
) {
	const origin = siteOrigin(env);
	const query = `?u=${encodeURIComponent(userId)}&s=${await unsubscribeSignature(env, db, userId)}`;
	return {
		page: pageUrl(origin, site, locale, `/unsubscribe${query}`),
		// The email app's own "Unsubscribe" button (RFC 8058). Email Sending refuses the whole
		// message when this address isn't https.
		headers: origin.startsWith("https://")
			? {
					"List-Unsubscribe": `<${origin}/api/email/unsubscribe${query}>`,
					"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
				}
			: undefined,
	};
}

// --- The outbox ----------------------------------------------------------------------------------

export interface EmailEvent {
	kind: EmailKind;
	/** Names the event, such as "welcome:<user>". The same key never sends twice. */
	key: string;
	to: string;
	userId?: string | null;
	locale: string;
	vars: Record<string, string | number | null | undefined>;
	replyTo?: string | null;
}

/** "waiting": the sender's daily limit is reached, so the hourly job sends it later. */
type Delivered = EmailSend["status"] | "waiting";
export type DeliveryStatus = Delivered | "off" | "duplicate";

function rowOf(e: EmailEvent) {
	return {
		id: crypto.randomUUID(),
		kind: e.kind,
		dedupeKey: e.key,
		userId: e.userId ?? null,
		email: e.to,
		replyTo: e.replyTo && isValidEmail(e.replyTo) ? e.replyTo : null,
		locale: e.locale,
		vars: Object.fromEntries(
			Object.entries(e.vars).map(([k, value]) => [k, value == null ? "" : String(value)]),
		),
	};
}

const message = (emailId: string) => ({
	kind: "email-send" as const,
	runId: crypto.randomUUID(),
	queuedAt: Date.now(),
	emailId,
});

/**
 * Queues emails, at most one per key. If the queue can't take them, their rows wait for the hourly
 * job. Returns how many were new.
 */
export async function queueEmails(env: AppEnv, db: Db, events: EmailEvent[]): Promise<number> {
	const good = events.filter((e) => isValidEmail(e.to));
	let added = 0;
	for (let i = 0; i < good.length; i += 50) {
		const inserts = good
			.slice(i, i + 50)
			.map((e) =>
				db
					.insert(emailSends)
					.values(rowOf(e))
					.onConflictDoNothing({ target: emailSends.dedupeKey })
					.returning({ id: emailSends.id }),
			);
		const results = await db.batch(inserts as [(typeof inserts)[0], ...typeof inserts]);
		const ids = results.flat().map((r) => r.id);
		added += ids.length;
		if (ids.length)
			await env.JOBS.sendBatch(ids.map((id) => ({ body: message(id) }))).catch((error) =>
				console.error("[email] queue", error),
			);
	}
	return added;
}

/**
 * Sends an event's email if it's switched on: through the queue, or with `now` in this request (for
 * invites, where the admin waits for the result). Never throws, so an email problem can't break
 * what caused it.
 */
export async function notify(
	env: AppEnv,
	db: Db,
	event: EmailEvent,
	opts: { now?: boolean } = {},
): Promise<DeliveryStatus> {
	try {
		if (!(await emailOn(db, event.kind))) return "off";
		if (!opts.now) return (await queueEmails(env, db, [event])) ? "queued" : "duplicate";
		if (!isValidEmail(event.to)) return "failed";
		const [row] = await db
			.insert(emailSends)
			.values(rowOf(event))
			.onConflictDoNothing({ target: emailSends.dedupeKey })
			.returning({ id: emailSends.id });
		if (!row) return "duplicate";
		const status = await deliver(env, db, row.id);
		if (status === "queued")
			await env.JOBS.send(message(row.id), { delaySeconds: 60 }).catch((error) =>
				console.error("[email] queue", error),
			);
		return status ?? "duplicate";
	} catch (error) {
		console.error(`[email] ${event.kind}`, error);
		return "failed";
	}
}

/** Refusals that another try won't change. */
const PERMANENT = /E_RECIPIENT_SUPPRESSED|E_VALIDATION_ERROR|E_CONTENT_TOO_LARGE/;
/** Email Sending's limits. They say nothing about the email, so such a try doesn't count. */
const DAILY_LIMIT = /E_DAILY_LIMIT_EXCEEDED/;
const RATE_LIMIT = /E_RATE_LIMIT_EXCEEDED/;

/**
 * Sends one row. Only one caller can claim it, so two queue messages for a row send one email.
 * Returns the row's new status ("queued" means try again, "waiting" that the hourly job will), or
 * null when it was already handled.
 */
export async function deliver(env: AppEnv, db: Db, id: string): Promise<Delivered | null> {
	const queued = await db.select().from(emailSends).where(eq(emailSends.id, id)).get();
	if (queued?.status !== "queued") return null;
	const [row] = await db
		.update(emailSends)
		.set({ status: "sending", attempts: queued.attempts + 1 })
		.where(
			and(
				eq(emailSends.id, id),
				eq(emailSends.status, "queued"),
				eq(emailSends.attempts, queued.attempts),
			),
		)
		.returning();
	if (!row) return null;
	const finish = async (status: EmailSend["status"], error: string | null = null) => {
		await db
			.update(emailSends)
			.set({ status, error, ...(status === "queued" ? {} : { vars: null }) })
			.where(eq(emailSends.id, id));
		return status;
	};

	// Everything before the send can safely run again.
	let outgoing: OutgoingEmail;
	const vars = row.vars ?? {};
	try {
		if (!isEmailKind(row.kind)) return await finish("skipped", "This email no longer exists.");
		if (!(await emailOn(db, row.kind))) return await finish("skipped", "Switched off.");
		const site = await getSiteInfo(db);
		let links: Awaited<ReturnType<typeof unsubscribeLinks>> | undefined;
		if (emailDef(row.kind).optional) {
			const user = row.userId
				? await db.select().from(users).where(eq(users.id, row.userId)).get()
				: null;
			if (!user?.newsOptIn)
				return await finish("skipped", "The learner doesn't get course news.");
			links = await unsubscribeLinks(env, db, site, user.id, row.locale);
		}
		outgoing = {
			to: row.email,
			replyTo: row.replyTo ?? undefined,
			headers: links?.headers,
			...(await composeEmail(env, db, row.kind, {
				locale: row.locale,
				vars,
				site,
				unsubscribeUrl: links?.page,
			})),
		};
	} catch (error) {
		console.error(`[email] ${row.kind}`, error);
		return finish(
			row.attempts >= MAX_ATTEMPTS ? "failed" : "queued",
			String(error).slice(0, 500),
		);
	}

	const result = await sendEmail(
		env,
		db,
		outgoing,
		`[email] No sender could send "${row.kind}" to ${maskEmail(row.email)}${vars.link ? `: ${vars.link}` : "."}`,
	);
	if (result.via !== "log") return finish("sent");
	if (emailSenders(env).length === 1) return finish("logged");
	const reasons = result.errors.join(" · ");
	const limited = DAILY_LIMIT.test(reasons);
	const error = limited
		? "The daily email limit is reached. This one is sent when the limit allows more."
		: reasons.slice(0, 500);
	if (limited || RATE_LIMIT.test(reasons)) {
		await db
			.update(emailSends)
			.set({ status: "queued", attempts: row.attempts - 1, error })
			.where(eq(emailSends.id, id));
		return limited ? "waiting" : "queued";
	}
	const stop = row.attempts >= MAX_ATTEMPTS || PERMANENT.test(error);
	return finish(stop ? "failed" : "queued", error);
}

/** Emails the hourly job queues at a time, and how many a queue takes in one call. */
const SWEEP_LIMIT = 1000;
const SEND_BATCH = 100;

/**
 * Hourly: queues rows that wait for the daily limit or whose message was lost, and closes ones a
 * crash left half sent. Those aren't tried again, since the email may have gone out. Addresses go
 * after 90 days; the row stays, so its event still can't send again.
 */
export async function sweepEmails(env: AppEnv, db: Db, now = Date.now()): Promise<string> {
	await db.$client
		.prepare(
			"UPDATE email_sends SET status = 'failed', vars = NULL, error = 'Stopped while sending. Not sent again, in case it went out.' WHERE status = 'sending' AND updated_at < ?1",
		)
		.bind(now - HOUR)
		.run();
	await db.$client
		.prepare(
			"UPDATE email_sends SET email = '', reply_to = NULL, vars = NULL WHERE created_at < ?1 AND email != ''",
		)
		.bind(now - 90 * 24 * HOUR)
		.run();
	const waiting = await db.$client
		.prepare(
			"SELECT id FROM email_sends WHERE status = 'queued' AND updated_at < ?1 AND email != '' ORDER BY updated_at LIMIT ?2",
		)
		// Less than an hour, so one tried just after the last run isn't left for the next.
		.bind(now - 50 * 60_000, SWEEP_LIMIT)
		.all<{ id: string }>();
	const ids = waiting.results.map((r) => r.id);
	if (!ids.length) return "No emails were waiting.";
	for (let i = 0; i < ids.length; i += SEND_BATCH)
		await env.JOBS.sendBatch(ids.slice(i, i + SEND_BATCH).map((id) => ({ body: message(id) })));
	return `Queued ${ids.length} waiting emails again.`;
}

/** Which emails have an edited template, for the list. */
export async function editedEmails(db: Db): Promise<Set<string>> {
	const rows = await db
		.select({ kind: emailTemplates.kind })
		.from(emailTemplates)
		.where(isNotNull(emailTemplates.doc))
		.all();
	return new Set(rows.map((r) => r.kind));
}
