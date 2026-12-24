import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	audienceMembers,
	courses,
	courseTranslations,
	lessons,
	shareLinks,
	users,
} from "../db/schema";
import { getDb } from "../server/db";
import { type JobMessage, queue } from "../server/jobs";
import { hmacHex as hmac } from "../server/lib/crypto";
import { setSetting } from "../server/lib/settings";
import { overview } from "../server/services/analytics";
import { matches, normalizeRules } from "../server/services/audiences";
import { learnerFacts } from "../server/services/learners";
import { cleanSlug, parseCal, parseCalendly } from "../server/services/share-links";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);

async function runJob(body: Partial<JobMessage>) {
	const batch = createMessageBatch("yourgpt-academy-jobs", [
		{
			id: crypto.randomUUID(),
			timestamp: new Date(),
			attempts: 1,
			body: { runId: crypto.randomUUID(), queuedAt: Date.now(), ...body },
		},
	]);
	const ctx = createExecutionContext();
	await queue(batch, env);
	return getQueueResult(batch, ctx);
}

const eventTypes = async (email: string) =>
	(
		await env.DB.prepare(
			"SELECT e.type FROM events e JOIN users u ON u.id = e.user_id WHERE u.email = ?1 ORDER BY e.created_at, e.rowid",
		)
			.bind(email)
			.all<{ type: string }>()
	).results.map((r) => r.type);

describe("rules and parsing", () => {
	it("keeps only well-formed audience rules", () => {
		const rules = normalizeRules([
			{ type: "progress", min: 90, max: 10 },
			{ type: "lastWatched", op: "more", days: "7" },
			{ type: "language", value: "<script>" },
			{ type: "nope" },
			{ type: "canEmail" },
		]);
		expect(rules).toEqual([
			{ type: "progress", courseId: null, min: 90, max: 90 },
			{ type: "lastWatched", op: "more", days: 7 },
			{ type: "canEmail" },
		]);
	});

	it("rejects link slugs that clash with the site's pages", () => {
		expect(cleanSlug("Webinar Dec!")).toBe("webinar-dec");
		for (const bad of ["admin", "courses", "verify", "es", "b", "x", "before-your-call"])
			expect(cleanSlug(bad)).toBeNull();
	});

	it("reads Calendly and Cal.com bookings", () => {
		const cal = parseCal({
			triggerEvent: "BOOKING_CREATED",
			payload: {
				uid: "abc123",
				title: "Walkthrough",
				startTime: "2027-01-05T10:00:00Z",
				endTime: "2027-01-05T10:30:00Z",
				attendees: [
					{
						email: "Lucia@Example.com",
						name: "Lucía",
						timeZone: "Europe/Madrid",
						language: { locale: "es" },
					},
				],
				organizer: { name: "Meera", email: "meera@example.com" },
				metadata: { videoCallUrl: "https://meet.example.com/x" },
			},
		});
		expect(cal).toMatchObject({
			provider: "cal",
			ref: "abc123",
			email: "Lucia@Example.com",
			locale: "es",
			cancelled: false,
		});
		expect(cal?.meeting).toMatchObject({
			title: "Walkthrough",
			hostName: "Meera",
			joinUrl: "https://meet.example.com/x",
			startsAt: Date.parse("2027-01-05T10:00:00Z"),
		});
		const calendly = parseCalendly({
			event: "invitee.canceled",
			payload: {
				uri: "https://api.calendly.com/invitees/1",
				email: "a@b.test",
				name: "A",
				status: "canceled",
				scheduled_event: { name: "Demo", start_time: "2027-01-05T10:00:00Z" },
			},
		});
		expect(calendly).toMatchObject({
			provider: "calendly",
			cancelled: true,
			ref: "https://api.calendly.com/invitees/1",
		});
		expect(parseCal({ triggerEvent: "PING" })).toBeNull();
	});
});

describe("growth", () => {
	let admin: string;
	let opted: string;
	let quiet: string;
	let courseId = "";
	const lessonIds: string[] = [];

	beforeAll(async () => {
		admin = await signIn("growth-admin@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'admin' WHERE email = 'growth-admin@academy.test'",
		).run();
		opted = await signIn("opted@academy.test", { newsOptIn: true });
		quiet = await signIn("quiet@academy.test");
		const [course] = await db
			.insert(courses)
			.values({ slug: "growth-course", visibility: "public", originalLocale: "en" })
			.returning();
		courseId = course.id;
		await db
			.insert(courseTranslations)
			.values({ courseId, locale: "en", title: "Growth course" });
		const rows = await db
			.insert(lessons)
			.values(
				[1, 2].map((n) => ({
					courseId,
					slug: `g-${n}`,
					position: n,
					status: "published" as const,
					durationSec: 100,
					originalLocale: "en",
				})),
			)
			.returning();
		lessonIds.push(...rows.map((r) => r.id));
	});

	afterEach(() => vi.restoreAllMocks());

	it("records sign-up and watching events", async () => {
		expect(await eventTypes("opted@academy.test")).toEqual(["signed_up"]);
		const watch = (cookie: string, lessonId: string, positionSec: number, watchedSec: number) =>
			call("/progress", {
				cookie,
				body: { lessonId, positionSec, watchedSec, locale: "es" },
			});
		await watch(opted, lessonIds[0], 30, 30);
		await watch(opted, lessonIds[0], 60, 30);
		await watch(opted, lessonIds[0], 100, 40);
		await watch(opted, lessonIds[1], 100, 100);
		expect(await eventTypes("opted@academy.test")).toEqual([
			"signed_up",
			"video_started",
			"course_started",
			"video_halfway",
			"video_completed",
			"video_started",
			"video_halfway",
			"video_completed",
			"course_completed",
		]);
		await watch(quiet, lessonIds[0], 40, 40);
		const facts = await learnerFacts(db);
		const o = facts.find((f) => f.email === "opted@academy.test")!;
		expect(o).toMatchObject({
			videosWatched: 2,
			watchLocale: "es",
			newsOptIn: true,
			source: "website",
		});
		expect(o.courses[courseId]).toMatchObject({ done: 2, total: 2, pct: 100 });
		const q = facts.find((f) => f.email === "quiet@academy.test")!;
		expect(q.courses[courseId].pct).toBe(0);
		expect(q.lastActiveAt).toBeGreaterThan(Date.now() - 60_000);
	});

	it("matches people by their rules", async () => {
		const facts = await learnerFacts(db);
		const emails = (rules: unknown[]) =>
			matches(facts, normalizeRules(rules))
				.map((f) => f.email)
				.sort();
		expect(emails([{ type: "finished", courseId }])).toEqual(["opted@academy.test"]);
		expect(emails([{ type: "progress", courseId, min: 0, max: 50 }])).toEqual([
			"quiet@academy.test",
		]);
		expect(emails([{ type: "canEmail" }, { type: "language", value: "es" }])).toEqual([
			"opted@academy.test",
		]);
		expect(
			emails([
				{ type: "exam", passed: false },
				{ type: "videos", op: "atLeast", n: 1 },
			]),
		).toEqual(["opted@academy.test"]);
		const preview = await json(
			await call("/admin/audiences/preview", {
				cookie: admin,
				body: { rules: [{ type: "signedUp", op: "less", days: 1 }] },
			}),
		);
		expect(preview).toMatchObject({ people: 2, emailable: 1 });
		expect(
			(await call("/admin/audiences/preview", { cookie: opted, body: { rules: [] } })).status,
		).toBe(403);
	});

	it("sends an audience through the queue, signed, and retries when the webhook fails", async () => {
		const created = await json(
			await call("/admin/audiences", {
				cookie: admin,
				body: {
					name: "Started the course",
					rules: [{ type: "progress", courseId, min: 0, max: 100 }],
					destination: "n8n",
					destinationUrl: "http://localhost:5678/webhook/academy",
				},
			}),
		);
		expect(
			(
				await call("/admin/audiences", {
					cookie: admin,
					body: { name: "Bad", destination: "webhook", destinationUrl: "ftp://x" },
				})
			).status,
		).toBe(422);
		const list = await json(await call("/admin/audiences", { cookie: admin }));
		const audience = list.audiences.find((a: { id: string }) => a.id === created.id);
		expect(audience).toMatchObject({ people: 2, emailable: 1, destination: "n8n" });
		expect(audience.signingSecret).toMatch(/^whsec_/);

		const sent: { url: string; body: string; headers: Headers }[] = [];
		let fail = true;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			sent.push({
				url: String(input),
				body: String(init?.body),
				headers: new Headers(init?.headers),
			});
			return new Response(fail ? "nope" : "ok", { status: fail ? 500 : 200 });
		});

		// The hourly job queues one message per connected audience.
		const hourly = await runJob({ kind: "audience-sends" });
		expect(hourly.retryMessages).toEqual([]);
		const queuedRun = await env.DB.prepare(
			"SELECT detail FROM job_runs WHERE kind = 'audience-sends' ORDER BY started_at DESC",
		).first<{ detail: string }>();
		expect(queuedRun?.detail).toBe("Queued 1 audience send.");

		const first = await runJob({ kind: "audience-send", audienceId: created.id });
		expect(first.retryMessages).toHaveLength(1);
		const failedSend = await env.DB.prepare(
			"SELECT status, http_status FROM audience_sends WHERE audience_id = ?1",
		)
			.bind(created.id)
			.first();
		expect(failedSend).toMatchObject({ status: "failed", http_status: 500 });

		fail = false;
		const second = await runJob({ kind: "audience-send", audienceId: created.id });
		expect(second.retryMessages).toEqual([]);
		const last = sent[sent.length - 1];
		expect(last.url).toBe("http://localhost:5678/webhook/academy");
		const payload = JSON.parse(last.body);
		expect(payload).toMatchObject({
			event: "audience.sync",
			total: 2,
			count: 1,
			added: ["opted@academy.test"],
			removed: [],
		});
		expect(payload.people).toHaveLength(1);
		expect(payload.people[0]).toMatchObject({
			email: "opted@academy.test",
			language: "es",
			courses: [{ title: "Growth course", progress: 100, finished: true }],
		});
		expect(last.headers.get("x-academy-signature")).toBe(
			`sha256=${await hmac(audience.signingSecret, last.body)}`,
		);
		const membersNow = await db
			.select()
			.from(audienceMembers)
			.where(eq(audienceMembers.audienceId, created.id))
			.all();
		expect(membersNow).toHaveLength(1);

		// Opting out leaves the list on the next send.
		await db
			.update(users)
			.set({ newsOptIn: false })
			.where(eq(users.email, "opted@academy.test"));
		await runJob({ kind: "audience-send", audienceId: created.id });
		expect(JSON.parse(sent[sent.length - 1].body)).toMatchObject({
			count: 0,
			removed: ["opted@academy.test"],
		});
		await db
			.update(users)
			.set({ newsOptIn: true })
			.where(eq(users.email, "opted@academy.test"));

		const csv = await call(`/admin/audiences/${created.id}/people.csv`, { cookie: admin });
		expect(await csv.text()).toContain("quiet@academy.test");
	});

	it("makes a personal pre-call link from a signed Cal.com booking", async () => {
		await setSetting(db, "beforeCall", {
			courseId,
			headline: {},
			intro: {},
			topics: ["Pricing", "Integrations"],
			agenda: [],
			hostName: "",
			hostRole: "",
		});
		const saved = await json(
			await call("/admin/booking", {
				method: "PUT",
				cookie: admin,
				body: { calSecret: "cal-secret", calendlySigningKey: "cal-key" },
			}),
		);
		const url = new URL(saved.booking.calUrl);
		const body = JSON.stringify({
			triggerEvent: "BOOKING_CREATED",
			payload: {
				uid: "bk-1",
				title: "Walkthrough",
				startTime: new Date(Date.now() + 86_400_000).toISOString(),
				endTime: new Date(Date.now() + 86_400_000 + 1_800_000).toISOString(),
				attendees: [
					{
						email: "lucia@example.com",
						name: "Lucía Romero",
						timeZone: "Europe/Madrid",
						language: { locale: "es" },
					},
				],
				organizer: { name: "Meera Iyer", email: "meera@example.com" },
			},
		});
		const post = (signature: string | null, payload = body) =>
			call(url.pathname.replace(/^\/api/, ""), {
				body: JSON.parse(payload),
				origin: null,
			}).then(async () => {
				const headers = new Headers({ "content-type": "application/json" });
				if (signature) headers.set("x-cal-signature-256", signature);
				return (await import("cloudflare:workers")).exports.default.fetch(
					new Request(`http://academy.test${url.pathname}`, {
						method: "POST",
						headers,
						body: payload,
					}),
				);
			});
		expect((await post("0".repeat(64))).status).toBe(401);
		const ok = await post(await hmac("cal-secret", body));
		expect(ok.status).toBe(200);
		const res = await json(ok);
		expect(res.created).toBe(true);
		const link = (await db
			.select()
			.from(shareLinks)
			.where(eq(shareLinks.slug, res.slug))
			.get())!;
		expect(link).toMatchObject({
			kind: "personal",
			recipientEmail: "lucia@example.com",
			locale: "es",
			bookingProvider: "cal",
		});
		const learner = (await db
			.select()
			.from(users)
			.where(eq(users.email, "lucia@example.com"))
			.get())!;
		expect(learner).toMatchObject({ source: "call", name: "Lucía Romero", lastSignInAt: null });
		// The same booking again updates it, and doesn't make a second link.
		expect((await json(await post(await hmac("cal-secret", body)))).created).toBe(false);

		const focus = await call("/before-call/focus", {
			body: {
				slug: link.slug,
				topics: ["Pricing", "Hacking"],
				teamSize: "11-50",
				note: "WhatsApp please",
			},
		});
		expect(focus.status).toBe(200);
		const cancel = await json(await call("/before-call/cancel", { body: { slug: link.slug } }));
		expect(cancel.url).toBe("https://app.cal.com/booking/bk-1?cancel=true");
		const after = (await db.select().from(shareLinks).where(eq(shareLinks.id, link.id)).get())!;
		expect(after.focus).toMatchObject({
			topics: ["Pricing"],
			teamSize: "11-50",
			note: "WhatsApp please",
		});
		expect(after.cancelClickedAt).not.toBeNull();
		const ics = await call(`/before-call/${link.slug}/calendar.ics`);
		expect(await ics.text()).toContain("SUMMARY:Walkthrough");

		const cancelled = JSON.stringify({
			triggerEvent: "BOOKING_CANCELLED",
			payload: { uid: "bk-1", attendees: [{ email: "lucia@example.com" }] },
		});
		await post(await hmac("cal-secret", cancelled), cancelled);
		expect(
			(await db.select().from(shareLinks).where(eq(shareLinks.id, link.id)).get())!
				.cancelledAt,
		).not.toBeNull();

		const detail = await json(await call(`/admin/learners/${learner.id}`, { cookie: admin }));
		expect(detail.learner).toMatchObject({ source: "call", signedIn: false });
		expect(detail.learner.booking.slug).toBe(link.slug);
		// The note is here even when its email is switched off.
		expect(detail.learner.callNotes).toMatchObject([
			{ topics: ["Pricing"], teamSize: "11-50", note: "WhatsApp please" },
		]);
		const list = await json(await call("/admin/learners?source=call", { cookie: admin }));
		expect(list.rows.map((r: { email: string }) => r.email)).toEqual(["lucia@example.com"]);

		const o = await overview(db, 30);
		expect(o.calls).toMatchObject({ bookings: 1, cancelled: 1 });
		expect(o.learners.total).toBeGreaterThanOrEqual(3);
		expect(o.videos.value).toBe(2);
		expect(o.completion).toBe(50);
	});

	it("checks Calendly's signature with its timestamp", async () => {
		const conf = await json(
			await call("/admin/booking", { method: "PUT", cookie: admin, body: {} }),
		);
		const path = new URL(conf.booking.calendlyUrl).pathname;
		const body = JSON.stringify({
			event: "invitee.created",
			payload: {
				uri: "inv-1",
				email: "sam@example.com",
				name: "Sam",
				scheduled_event: { name: "Demo", start_time: "2027-02-01T09:00:00Z" },
			},
		});
		const t = Math.floor(Date.now() / 1000);
		const send = async (sig: string) =>
			(await import("cloudflare:workers")).exports.default.fetch(
				new Request(`http://academy.test${path}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"calendly-webhook-signature": sig,
					},
					body,
				}),
			);
		expect((await send(`t=${t},v1=deadbeef`)).status).toBe(401);
		expect(
			(await send(`t=${t - 1000},v1=${await hmac("cal-key", `${t - 1000}.${body}`)}`)).status,
		).toBe(401);
		const ok = await send(`t=${t},v1=${await hmac("cal-key", `${t}.${body}`)}`);
		expect((await json(ok)).created).toBe(true);
		const wrongToken = await (await import("cloudflare:workers")).exports.default.fetch(
			new Request("http://academy.test/api/hooks/booking/calendly/nope", {
				method: "POST",
				body,
			}),
		);
		expect(wrongToken.status).toBe(404);
	});

	it("manages share links", async () => {
		const made = await call("/admin/share-links", {
			cookie: admin,
			body: {
				name: "Webinar follow-up",
				target: "course",
				courseId,
				locale: "es",
				requireEmail: true,
			},
		});
		expect(made.status).toBe(200);
		expect((await json(made)).slug).toBe("webinar-follow-up");
		expect(
			(
				await call("/admin/share-links", {
					cookie: admin,
					body: { name: "Webinar follow-up", target: "course", courseId },
				})
			).status,
		).toBe(409);
		expect(
			(await call("/admin/share-links", { cookie: admin, body: { slug: "admin" } })).status,
		).toBe(422);
		const links = await json(await call("/admin/share-links", { cookie: admin }));
		expect(
			links.links.map((l: { slug: string; status: string }) => [l.slug, l.status]),
		).toEqual([
			["before-your-call", "live"],
			["webinar-follow-up", "email"],
		]);
		const pre = links.links[0];
		expect(
			(await call(`/admin/share-links/${pre.id}`, { method: "DELETE", cookie: admin }))
				.status,
		).toBe(409);
	});

	it("invites learners and exports them", async () => {
		const res = await json(
			await call("/admin/learners/invite", {
				cookie: admin,
				body: { emails: "new1@example.com, bad-email, new2@example.com", courseId },
			}),
		);
		expect(res).toMatchObject({ invited: 2, bad: ["bad-email"] });
		const invited = await db
			.select()
			.from(users)
			.where(eq(users.email, "new1@example.com"))
			.get();
		expect(invited?.source).toBe("invite");
		const csv = await (await call("/admin/learners.csv", { cookie: admin })).text();
		expect(csv).toContain("new2@example.com");
		expect(csv.split("\n")[0]).toContain("email,name,source,language,can_email");
	});

	it("forwards tracked events to the events webhook", async () => {
		const set = await json(
			await call("/admin/events-webhook", {
				method: "PUT",
				cookie: admin,
				body: { url: "http://localhost:5678/webhook/events", enabled: true },
			}),
		);
		expect(set.eventsWebhook.secret).toMatch(/^whsec_/);
		const sent: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			sent.push(String(init?.body));
			return new Response("ok");
		});
		await call("/progress", {
			cookie: quiet,
			body: { lessonId: lessonIds[1], positionSec: 100, watchedSec: 100, locale: "en" },
		});
		await runJob({ kind: "events-forward" });
		const payload = JSON.parse(sent[0]);
		expect(payload.event).toBe("events");
		// Only tracked events go out (video_started and video_halfway stay in reports).
		expect(payload.events.map((e: { type: string }) => e.type)).toEqual(["video_completed"]);
		expect(payload.events[0]).toMatchObject({
			email: "quiet@academy.test",
			canEmail: false,
			course: "growth-course",
		});
		await runJob({ kind: "events-forward" });
		expect(sent).toHaveLength(1);
	});
});
