/**
 * Share links and booked calls.
 *
 * - A link (/webinar-dec) opens "Before your call" or a course, in a language, and counts visits.
 * - When Calendly or Cal.com reports a booking, the invitee gets a learner record (source "call")
 *   and a personal link (/b/<slug>) that shows their meeting and tracks what they watch.
 */
import { and, eq, sql } from "drizzle-orm";
import { type MeetingInfo, shareLinks } from "../../db/schema";
import { isLocale, type Locale, translate } from "../../locales";
import type { Db } from "../db";
import { type AppEnv, isValidEmail, normalizeEmail, siteOrigin } from "../env";
import { hmacHex, randomBytes, safeEqual } from "../lib/crypto";
import { noticeEmail, sendEmail } from "../lib/email";
import { getSetting } from "../lib/settings";
import { ensureLearner } from "./accounts";
import { track } from "./analytics";
import { getSiteInfo } from "./site";

export type ShareLink = typeof shareLinks.$inferSelect;

/** Paths a link can't take: the site's own pages, and the language prefixes. */
export const RESERVED_SLUGS = new Set([
	"admin",
	"api",
	"files",
	"media",
	"setup",
	"sign-in",
	"my-learning",
	"courses",
	"certificates",
	"verify",
	"before-your-call",
	"b",
	"robots.txt",
	"sitemap.xml",
	"assets",
	"favicon.ico",
	"cdn-cgi",
	"en",
	"es",
	"hi",
	"he",
]);

export function cleanSlug(input: unknown): string | null {
	if (typeof input !== "string") return null;
	const slug = input
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	if (slug.length < 2 || RESERVED_SLUGS.has(slug) || /^[a-z]{2}$/.test(slug)) return null;
	return slug;
}

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
export function randomSlug(length = 10): string {
	let out = "";
	for (const b of randomBytes(length)) out += ALPHABET[b % ALPHABET.length];
	return out;
}

export type LinkStatus = "live" | "email" | "expired" | "off";

export function linkStatus(
	link: Pick<ShareLink, "enabled" | "expiresAt" | "requireEmail">,
	now = Date.now(),
): LinkStatus {
	if (!link.enabled) return "off";
	if (link.expiresAt && link.expiresAt.getTime() <= now) return "expired";
	return link.requireEmail ? "email" : "live";
}

export async function findLink(
	db: Db,
	slug: string,
	kind: "link" | "personal" = "link",
): Promise<ShareLink | undefined> {
	return db
		.select()
		.from(shareLinks)
		.where(and(eq(shareLinks.slug, slug.toLowerCase()), eq(shareLinks.kind, kind)))
		.get();
}

/** Counts a visit (and the first open of a personal link). */
export async function recordVisit(db: Db, link: ShareLink, userId: string | null): Promise<void> {
	const now = new Date();
	await db
		.update(shareLinks)
		.set({
			visits: sql`${shareLinks.visits} + 1`,
			lastVisitAt: now,
			...(link.openedAt ? {} : { openedAt: now }),
		})
		.where(eq(shareLinks.id, link.id));
	await track(db, "link_opened", {
		userId: userId ?? link.userId,
		courseId: link.courseId,
		data: { linkId: link.id, slug: link.slug, kind: link.kind },
	});
}

/** The visitor's language from Accept-Language, among the ones the academy offers. */
export function browserLocale(request: Request, offered: string[], fallback: string): string {
	const header = request.headers.get("accept-language") ?? "";
	for (const part of header.split(",")) {
		const code = part.split(";")[0]?.trim().toLowerCase().split("-")[0];
		if (code && offered.includes(code)) return code;
	}
	return fallback;
}

// --- Booked calls --------------------------------------------------------------------------------

export interface Booking {
	provider: "calendly" | "cal";
	ref: string;
	email: string;
	name: string | null;
	timeZone: string | null;
	locale: string | null;
	meeting: MeetingInfo;
	cancelled: boolean;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const time = (v: unknown) => {
	const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
	return Number.isFinite(t) ? t : null;
};

/**
 * Calendly's invitee.created and invitee.canceled webhooks. The payload is the invitee, with the
 * scheduled event inside it.
 */
export function parseCalendly(body: unknown): Booking | null {
	const b = (body ?? {}) as Record<string, any>;
	const event = String(b.event ?? "");
	if (event !== "invitee.created" && event !== "invitee.canceled") return null;
	const p = (b.payload ?? {}) as Record<string, any>;
	const email = str(p.email);
	if (!email) return null;
	const ev = (p.scheduled_event ?? {}) as Record<string, any>;
	const host = Array.isArray(ev.event_memberships) ? ev.event_memberships[0] : null;
	return {
		provider: "calendly",
		ref: String(p.uri ?? ev.uri ?? email),
		email,
		name: str(p.name),
		timeZone: str(p.timezone),
		locale: null,
		cancelled: event === "invitee.canceled" || p.status === "canceled",
		meeting: {
			title: str(ev.name),
			startsAt: time(ev.start_time),
			endsAt: time(ev.end_time),
			timeZone: str(p.timezone),
			joinUrl: str(ev.location?.join_url) ?? str(ev.location?.location),
			hostName: str(host?.user_name),
			hostEmail: str(host?.user_email),
			cancelUrl: str(p.cancel_url),
			rescheduleUrl: str(p.reschedule_url),
		},
	};
}

/** Cal.com's BOOKING_CREATED, BOOKING_RESCHEDULED and BOOKING_CANCELLED webhooks. */
export function parseCal(body: unknown): Booking | null {
	const b = (body ?? {}) as Record<string, any>;
	const trigger = String(b.triggerEvent ?? "");
	if (!["BOOKING_CREATED", "BOOKING_RESCHEDULED", "BOOKING_CANCELLED"].includes(trigger))
		return null;
	const p = (b.payload ?? {}) as Record<string, any>;
	const attendee = Array.isArray(p.attendees) ? p.attendees[0] : null;
	const email = str(attendee?.email);
	if (!email) return null;
	const uid = str(p.uid) ?? str(p.bookingId != null ? String(p.bookingId) : null) ?? email;
	return {
		provider: "cal",
		ref: uid,
		email,
		name: str(attendee?.name),
		timeZone: str(attendee?.timeZone),
		locale: str(attendee?.language?.locale),
		cancelled: trigger === "BOOKING_CANCELLED",
		meeting: {
			title: str(p.title) ?? str(p.eventTitle),
			startsAt: time(p.startTime),
			endsAt: time(p.endTime),
			timeZone: str(attendee?.timeZone),
			joinUrl: str(p.metadata?.videoCallUrl) ?? str(p.videoCallData?.url) ?? str(p.location),
			hostName: str(p.organizer?.name),
			hostEmail: str(p.organizer?.email),
			cancelUrl: uid ? `https://app.cal.com/booking/${uid}?cancel=true` : null,
			rescheduleUrl: uid ? `https://app.cal.com/reschedule/${uid}` : null,
		},
	};
}

/** Calendly-Webhook-Signature: t=<seconds>,v1=<hex hmac of "t.body"> */
export async function verifyCalendly(
	secret: string,
	header: string | null,
	raw: string,
	now = Date.now(),
): Promise<boolean> {
	if (!secret) return true;
	if (!header) return false;
	const parts = Object.fromEntries(
		header.split(",").map((kv) => kv.trim().split("=") as [string, string]),
	);
	if (!parts.t || !parts.v1) return false;
	if (Math.abs(now / 1000 - Number(parts.t)) > 300) return false;
	return safeEqual(parts.v1, await hmacHex(secret, `${parts.t}.${raw}`));
}

/** X-Cal-Signature-256: hex hmac of the body. */
export async function verifyCal(
	secret: string,
	header: string | null,
	raw: string,
): Promise<boolean> {
	if (!secret) return true;
	if (!header) return false;
	return safeEqual(header.trim().toLowerCase(), await hmacHex(secret, raw));
}

/** Makes (or updates) the invitee's personal link. Returns it, and whether it's new. */
export async function recordBooking(
	env: AppEnv,
	db: Db,
	booking: Booking,
): Promise<{ link: ShareLink | null; created: boolean }> {
	const email = normalizeEmail(booking.email);
	if (!isValidEmail(email)) return { link: null, created: false };
	const existing = await db
		.select()
		.from(shareLinks)
		.where(
			and(
				eq(shareLinks.bookingProvider, booking.provider),
				eq(shareLinks.bookingRef, booking.ref),
			),
		)
		.get();
	if (booking.cancelled) {
		if (existing)
			await db
				.update(shareLinks)
				.set({ cancelledAt: new Date() })
				.where(eq(shareLinks.id, existing.id));
		return { link: existing ?? null, created: false };
	}
	if (existing) {
		await db
			.update(shareLinks)
			.set({
				meeting: booking.meeting,
				meetingAt: booking.meeting.startsAt ? new Date(booking.meeting.startsAt) : null,
				cancelledAt: null,
			})
			.where(eq(shareLinks.id, existing.id));
		return { link: { ...existing, meeting: booking.meeting }, created: false };
	}
	const learner = await ensureLearner(db, email, {
		name: booking.name,
		locale: booking.locale ?? undefined,
		source: "call",
	});
	const [link] = await db
		.insert(shareLinks)
		.values({
			slug: randomSlug(),
			kind: "personal",
			target: "before_call",
			userId: learner.id,
			recipientName: booking.name,
			recipientEmail: email,
			bookingProvider: booking.provider,
			bookingRef: booking.ref,
			meetingAt: booking.meeting.startsAt ? new Date(booking.meeting.startsAt) : null,
			meeting: booking.meeting,
			locale: booking.locale && isLocale(booking.locale) ? booking.locale : null,
		})
		.returning();
	await track(db, "call_booked", {
		userId: learner.id,
		data: { provider: booking.provider, meetingAt: booking.meeting.startsAt },
	});
	const settings = await getSetting(db, "booking");
	if (settings.emailInvitees) {
		await emailPersonalLink(env, db, link, learner.locale).catch((error) =>
			console.error("[booking] email", error),
		);
	}
	return { link, created: true };
}

export function personalUrl(
	env: AppEnv,
	link: Pick<ShareLink, "slug">,
	locale: string | null,
	defaultLocale: string,
): string {
	const prefix = locale && locale !== defaultLocale ? `/${locale}` : "";
	return `${siteOrigin(env)}${prefix}/b/${link.slug}`;
}

async function emailPersonalLink(env: AppEnv, db: Db, link: ShareLink, userLocale: string) {
	const [academy, site] = await Promise.all([getSetting(db, "academy"), getSiteInfo(db)]);
	const offered = site.locales as string[];
	const wanted = isLocale(link.locale)
		? link.locale
		: isLocale(userLocale)
			? userLocale
			: site.defaultLocale;
	const locale: Locale = offered.includes(wanted) ? wanted : site.defaultLocale;
	const url = personalUrl(env, link, locale, site.defaultLocale);
	const vars = { academy: academy.name, name: link.recipientName ?? "" };
	const message = noticeEmail({
		locale,
		academy: academy.name,
		subject: translate(locale, "beforeCall.emailSubject", vars),
		lines: [
			translate(locale, "beforeCall.emailIntro", vars),
			translate(locale, "beforeCall.emailBody", vars),
		],
		button: { label: translate(locale, "beforeCall.emailButton", vars), url },
	});
	await sendEmail(
		env,
		db,
		{
			to: link.recipientEmail!,
			...message,
			replyTo: link.meeting?.hostEmail || academy.contactEmail || undefined,
		},
		`[booking] personal link for ${link.recipientEmail}: ${url}`,
	);
}

/** An .ics file for "Add to calendar". */
export function icsFor(
	link: Pick<ShareLink, "id" | "meeting">,
	title: string,
	description: string,
): string | null {
	const m = link.meeting;
	if (!m?.startsAt) return null;
	const stamp = (t: number) =>
		new Date(t)
			.toISOString()
			.replace(/[-:]/g, "")
			.replace(/\.\d{3}/, "");
	const esc = (s: string) =>
		s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
	const end = m.endsAt ?? m.startsAt + 30 * 60_000;
	return [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//YourGPT Academy//Before your call//EN",
		"BEGIN:VEVENT",
		`UID:${link.id}@yourgpt-academy`,
		`DTSTAMP:${stamp(Date.now())}`,
		`DTSTART:${stamp(m.startsAt)}`,
		`DTEND:${stamp(end)}`,
		`SUMMARY:${esc(m.title ?? title)}`,
		`DESCRIPTION:${esc(description)}`,
		m.joinUrl ? `LOCATION:${esc(m.joinUrl)}` : "",
		"END:VEVENT",
		"END:VCALENDAR",
	]
		.filter(Boolean)
		.join("\r\n");
}
