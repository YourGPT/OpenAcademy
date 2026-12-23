/**
 * Public endpoints for "Before your call": booking webhooks from Calendly and Cal.com, the form
 * for the host, the cancel button and "Add to calendar". Personal links are found by their slug.
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { shareLinks } from "../../db/schema";
import { isLocale, translate } from "../../locales";
import { noticeEmail, sendEmail } from "../lib/email";
import { hit, ipKey } from "../lib/rate-limit";
import { getSetting } from "../lib/settings";
import { track } from "../services/analytics";
import {
	findLink,
	icsFor,
	parseCal,
	parseCalendly,
	recordBooking,
	verifyCal,
	verifyCalendly,
} from "../services/share-links";
import { apiError, type HonoEnv, readJson } from "./types";

export const beforeCall = new Hono<HonoEnv>();

/**
 * Booking webhooks. Calendly: invitee.created and invitee.canceled, signed with the webhook's
 * signing key. Cal.com: BOOKING_CREATED, BOOKING_RESCHEDULED and BOOKING_CANCELLED, signed with
 * its secret. The URL carries a random token as well.
 */
beforeCall.post("/hooks/booking/:provider/:token", async (c) => {
	const db = c.get("db");
	const provider = c.req.param("provider");
	if (provider !== "calendly" && provider !== "cal") return apiError(c, 404, "not_found");
	const conf = await getSetting(db, "booking");
	if (!conf.token || c.req.param("token") !== conf.token) return apiError(c, 404, "not_found");
	const raw = await c.req.text();
	if (raw.length > 200_000) return apiError(c, 422, "too_large");
	const verified =
		provider === "calendly"
			? await verifyCalendly(
					conf.calendlySigningKey,
					c.req.header("calendly-webhook-signature") ?? null,
					raw,
				)
			: await verifyCal(conf.calSecret, c.req.header("x-cal-signature-256") ?? null, raw);
	if (!verified) return apiError(c, 401, "bad_signature");
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return apiError(c, 422, "bad_json");
	}
	const booking = provider === "calendly" ? parseCalendly(body) : parseCal(body);
	// Pings and events we don't use are fine: answer 200 so the tool doesn't retry them.
	if (!booking) return c.json({ ok: true, ignored: true });
	const { link, created } = await recordBooking(c.env, db, booking);
	return c.json({ ok: true, created, slug: link?.slug ?? null });
});

async function personal(c: { get: (k: "db") => import("../db").Db }, slug: unknown) {
	if (typeof slug !== "string" || !/^[a-z0-9]{6,20}$/.test(slug)) return null;
	return findLink(c.get("db"), slug, "personal");
}

/** "Tell your host what to focus on": saved on the booking and emailed to the host. */
beforeCall.post("/before-call/focus", async (c) => {
	const db = c.get("db");
	const limit = await hit(db, `focus:ip:${await ipKey(c.req.raw)}`, 10, 3600);
	if (!limit.ok) return apiError(c, 429, "rate_limited", { retryAfter: limit.retryAfter });
	const body =
		(await readJson<{
			slug: string;
			topics: string[];
			teamSize: string;
			note: string;
			locale: string;
		}>(c)) ?? {};
	const link = await personal(c, body.slug);
	if (!link) return apiError(c, 404, "not_found");
	const conf = await getSetting(db, "beforeCall");
	const topics = (Array.isArray(body.topics) ? body.topics : [])
		.map(String)
		.filter((t) => conf.topics.includes(t));
	const teamSize = ["1-10", "11-50", "51-200", "200+"].includes(String(body.teamSize))
		? String(body.teamSize)
		: null;
	const note = String(body.note ?? "")
		.trim()
		.slice(0, 1500);
	const focus = { topics, teamSize, note, sentAt: Date.now() };
	await db.update(shareLinks).set({ focus }).where(eq(shareLinks.id, link.id));
	await track(db, "focus_sent", { userId: link.userId, data: { linkId: link.id } });
	const academy = await getSetting(db, "academy");
	const to = link.meeting?.hostEmail || academy.contactEmail;
	if (to) {
		const when = link.meeting?.startsAt ? new Date(link.meeting.startsAt).toUTCString() : "";
		const lines = [
			`${link.recipientName ?? link.recipientEmail} (${link.recipientEmail}) filled in "Before your call"${when ? ` for the call on ${when}` : ""}.`,
			topics.length ? `Topics: ${topics.join(", ")}` : "Topics: none picked",
			teamSize ? `Team size: ${teamSize}` : "",
			note ? `Note: ${note}` : "",
		].filter(Boolean);
		const message = noticeEmail({
			locale: "en",
			academy: academy.name,
			subject: `Before your call: ${link.recipientName ?? link.recipientEmail}`,
			lines,
		});
		await sendEmail(
			c.env,
			db,
			{ to, ...message, replyTo: link.recipientEmail ?? undefined },
			`[before-call] focus from ${link.recipientEmail} for ${to}`,
		).catch((error) => console.error("[before-call] focus email", error));
	}
	return c.json({ ok: true });
});

/** "Got what you needed? Cancel the call": noted, then the booking tool's own cancel page. */
beforeCall.post("/before-call/cancel", async (c) => {
	const db = c.get("db");
	const body = (await readJson<{ slug: string }>(c)) ?? {};
	const link = await personal(c, body.slug);
	if (!link) return apiError(c, 404, "not_found");
	if (!link.cancelClickedAt) {
		await db
			.update(shareLinks)
			.set({ cancelClickedAt: new Date() })
			.where(eq(shareLinks.id, link.id));
		await track(db, "call_cancel_clicked", { userId: link.userId, data: { linkId: link.id } });
	}
	return c.json({ ok: true, url: link.meeting?.cancelUrl ?? null });
});

beforeCall.get("/before-call/:slug/calendar.ics", async (c) => {
	const link = await personal(c, c.req.param("slug"));
	if (!link) return apiError(c, 404, "not_found");
	const academy = await getSetting(c.get("db"), "academy");
	const wanted = c.req.query("locale");
	const locale = isLocale(wanted) ? wanted : "en";
	const ics = icsFor(link, academy.name, translate(locale, "beforeCall.headline"));
	if (!ics) return apiError(c, 404, "no_meeting");
	return new Response(ics, {
		headers: {
			"content-type": "text/calendar; charset=utf-8",
			"content-disposition": 'attachment; filename="call.ics"',
			"cache-control": "no-store",
		},
	});
});
