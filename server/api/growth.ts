/**
 * Admin growth APIs: Overview, Learners (list, detail, invite, CSV), Audiences (rules, preview,
 * send now, CSV, the events webhook), Share links and the "Before your call" page settings.
 */

import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { audienceSends, audiences, courses, pages, shareLinks } from "../../db/schema";
import { LOCALES } from "../../locales";
import type { Db } from "../db";
import { type AppEnv, isValidEmail, normalizeEmail, siteOrigin } from "../env";
import { queueAudienceSend } from "../jobs";
import { canReachCourse, courseScope } from "../lib/course-access";
import { randomToken } from "../lib/crypto";
import { parseDate } from "../lib/dates";
import { getSetting, type SettingValues, setSetting } from "../lib/settings";
import { audit, ensureLearner } from "../services/accounts";
import { eventCounts, TRACKED_EVENTS } from "../services/analytics";
import {
	DESTINATIONS,
	type Destination,
	members,
	newSigningSecret,
	normalizeRules,
	rulesOf,
	STARTER_AUDIENCES,
	validDestinationUrl,
} from "../services/audiences";
import { listCourses } from "../services/catalog";
import { courseTitle } from "../services/email-events";
import { emailOn, notify, offeredLocale, pageUrl } from "../services/emails";
import {
	currentCourse,
	type LearnerFacts,
	lastActive,
	learnerFacts,
	lessonsInCourses,
} from "../services/learners";
import { cleanSlug, linkStatus } from "../services/share-links";
import { getSiteInfo } from "../services/site";
import { csvLine } from "./certification-admin";
import { apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const growth = new Hono<HonoEnv>();

// --- Learners -------------------------------------------------------------------------------------

export const SOURCE_LABEL = {
	website: "Website",
	call: "Booked a call",
	invite: "Invited",
	link: "Share link",
} as const;

export interface LearnerQuery {
	q?: string;
	source?: string;
	lang?: string;
	page?: number;
	/** Rows per page, LEARNERS_PAGE by default. */
	perPage?: number;
}

export const LEARNERS_PAGE = 25;

type CourseList = ReturnType<typeof listCourses>;

/** The Learners table: filtered, newest activity first, one page. */
export async function learnerList(
	db: Db,
	query: LearnerQuery,
	/** The courses this person is limited to, or null: only their learners, and only that part. */
	scope: string[] | null,
	/** For a page that shows the courses too, so they're read once. */
	courses: CourseList = listCourses(db, "en"),
) {
	const [facts, list] = await Promise.all([learnerFacts(db, { scope }), courses]);
	const titles = new Map(list.map((c) => [c.id, c.title]));
	const q = (query.q ?? "").trim().toLowerCase();
	const filtered = facts
		.filter((f) => !query.source || query.source === "all" || f.source === query.source)
		.filter((f) => !query.lang || f.watchLocale === query.lang)
		.filter((f) => !q || f.email.includes(q) || (f.name ?? "").toLowerCase().includes(q))
		.sort((a, b) => (lastActive(b) ?? b.createdAt) - (lastActive(a) ?? a.createdAt));
	const page = Math.max(1, Math.floor(query.page ?? 1));
	const perPage = query.perPage ?? LEARNERS_PAGE;
	const rows = filtered.slice((page - 1) * perPage, page * perPage).map((f) => {
		const cur = currentCourse(f);
		return {
			id: f.id,
			name: f.name,
			email: f.email,
			source: f.source,
			language: f.watchLocale,
			course: cur ? (titles.get(cur.courseId) ?? "") : null,
			pct: cur?.pct ?? null,
			questions: f.questions,
			lastActive: lastActive(f),
		};
	});
	return {
		rows,
		total: facts.length,
		matching: filtered.length,
		page,
		pages: Math.max(1, Math.ceil(filtered.length / perPage)),
		languages: [...new Set(facts.map((f) => f.watchLocale))].sort(),
	};
}

/** One learner's side panel. Null when there's no such learner in the courses of `scope`. */
export async function learnerDetail(
	env: AppEnv,
	db: Db,
	userId: string,
	scope: string[] | null,
	courses: CourseList = listCourses(db, "en"),
) {
	const [[f], list, site, calls, questions] = await Promise.all([
		learnerFacts(db, { userIds: [userId], scope }),
		courses,
		getSiteInfo(db),
		db
			.select({ meetingAt: shareLinks.meetingAt, focus: shareLinks.focus })
			.from(shareLinks)
			.where(and(eq(shareLinks.userId, userId), isNotNull(shareLinks.focus)))
			.orderBy(desc(shareLinks.createdAt))
			.all(),
		db.$client
			.prepare(
				`SELECT q.question, q.at_sec, l.slug AS lesson_slug, l.position, l.course_id, ch.position AS chapter
			 FROM tutor_questions q LEFT JOIN lessons l ON l.id = q.lesson_id LEFT JOIN chapters ch ON ch.id = q.chapter_id
				 WHERE q.user_id = ?1${scope ? ` AND q.lesson_id IN ${lessonsInCourses("?2")}` : ""} ORDER BY q.created_at DESC LIMIT 8`,
			)
			.bind(userId, ...(scope ? [JSON.stringify(scope)] : []))
			.all<{
				question: string;
				at_sec: number | null;
				lesson_slug: string | null;
				position: number | null;
				course_id: string | null;
				chapter: number | null;
			}>(),
	]);
	if (!f) return null;
	const titles = new Map(list.map((c) => [c.id, c]));
	return {
		id: f.id,
		name: f.name,
		email: f.email,
		source: f.source,
		language: f.watchLocale,
		newsOptIn: f.newsOptIn,
		signedIn: f.signedIn,
		createdAt: f.createdAt,
		lastActive: lastActive(f),
		minutesWatched: f.minutesWatched,
		courses: Object.entries(f.courses)
			.map(([id, c]) => ({
				id,
				title: titles.get(id)?.title ?? "",
				pct: c.pct,
				finished: !!c.finishedAt,
				lastAt: c.lastAt,
			}))
			.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)),
		certificates: f.certificates.map((c) => ({
			id: c.id,
			course: titles.get(c.courseId)?.title ?? "",
		})),
		questions: (questions.results ?? []).map((q) => ({
			question: q.question,
			where: q.course_id
				? [
						titles.get(q.course_id)?.title,
						q.position !== null ? `lesson ${(q.position ?? 0) + 1}` : null,
						q.chapter !== null ? `ch. ${q.chapter + 1}` : null,
					]
						.filter(Boolean)
						.join(" · ")
				: null,
		})),
		booking: f.booking
			? {
					...f.booking,
					url: `${siteOrigin(env)}/b/${f.booking.slug}`,
				}
			: null,
		/**
		 * What they asked the host to focus on, for each booked call. Calls go with one course, so a
		 * limited editor has either all of them or no booking at all.
		 */
		callNotes: (scope && !f.booking ? [] : calls).map(({ meetingAt, focus }) => {
			const f = focus as {
				topics?: string[];
				teamSize?: string;
				note?: string;
				sentAt?: number;
			};
			return {
				meetingAt: meetingAt?.getTime() ?? null,
				topics: f.topics ?? [],
				teamSize: f.teamSize ?? null,
				note: f.note ?? "",
				sentAt: f.sentAt ?? null,
			};
		}),
		defaultLocale: site.defaultLocale,
	};
}

growth.get("/learners", requirePermission("learners.view"), async (c) => {
	const res = await learnerList(
		c.get("db"),
		{
			q: c.req.query("q"),
			source: c.req.query("source"),
			lang: c.req.query("lang"),
			page: Number(c.req.query("page") ?? 1),
		},
		courseScope(c.get("session")!.user),
	);
	return c.json({ ok: true, ...res });
});

growth.get("/learners/:id", requirePermission("learners.view"), async (c) => {
	const detail = await learnerDetail(
		c.env,
		c.get("db"),
		c.req.param("id"),
		courseScope(c.get("session")!.user),
	);
	return detail ? c.json({ ok: true, learner: detail }) : apiError(c, 404, "not_found");
});

function factsCsv(facts: LearnerFacts[], titles: Map<string, string>): string {
	const lines = [
		csvLine([
			"email",
			"name",
			"source",
			"language",
			"can_email",
			"signed_in",
			"signed_up",
			"last_active",
			"minutes_watched",
			"videos_watched",
			"courses",
			"certificates",
			"tutor_questions",
		]),
	];
	for (const f of facts) {
		lines.push(
			csvLine([
				f.email,
				f.name,
				f.source,
				f.watchLocale,
				f.newsOptIn ? "yes" : "no",
				f.lastSignInAt ? "yes" : "no",
				new Date(f.createdAt).toISOString(),
				lastActive(f) ? new Date(lastActive(f)!).toISOString() : "",
				f.minutesWatched,
				f.videosWatched,
				Object.entries(f.courses)
					.map(([id, c]) => `${titles.get(id) ?? id} ${c.pct}%`)
					.join("; "),
				f.certificates.map((x) => x.id).join(" "),
				f.questions,
			]),
		);
	}
	return `\uFEFF${lines.join("\r\n")}\r\n`;
}

const csvResponse = (body: string, name: string) =>
	new Response(body, {
		headers: {
			"content-type": "text/csv; charset=utf-8",
			"content-disposition": `attachment; filename="${name}"`,
			"cache-control": "no-store",
		},
	});

growth.get("/learners.csv", requirePermission("exports.download"), async (c) => {
	const db = c.get("db");
	const scope = courseScope(c.get("session")!.user);
	const [facts, list] = await Promise.all([learnerFacts(db, { scope }), listCourses(db, "en")]);
	await audit(db, c.get("session")!.user.id, "learners.export", null, { rows: facts.length });
	return csvResponse(factsCsv(facts, new Map(list.map((x) => [x.id, x.title]))), "learners.csv");
});

/** Invites people by email: a learner record (source "invite") and a short email with a link. */
growth.post("/learners/invite", requirePermission("learners.view"), async (c) => {
	const db = c.get("db");
	const role = c.get("session")!.user.role;
	if (role === "viewer" || role === "support") return apiError(c, 403, "forbidden");
	const body = (await readJson<{ emails: string; courseId: string }>(c)) ?? {};
	// Whether it exists or not: an editor limited to some courses doesn't learn about the others.
	if (body.courseId && !canReachCourse(c.get("session")!.user, String(body.courseId)))
		return apiError(c, 404, "course_not_found");
	const emails = [
		...new Set(
			String(body.emails ?? "")
				.split(/[\s,;]+/)
				.map((e) => normalizeEmail(e))
				.filter(Boolean),
		),
	];
	const bad = emails.filter((e) => !isValidEmail(e));
	const good = emails.filter((e) => isValidEmail(e)).slice(0, 100);
	if (!good.length) return apiError(c, 422, "no_emails", { bad });
	const [academy, site] = await Promise.all([getSetting(db, "academy"), getSiteInfo(db)]);
	const course =
		typeof body.courseId === "string" && body.courseId
			? await db.select().from(courses).where(eq(courses.id, body.courseId)).get()
			: undefined;
	const on = await emailOn(db, "learner-invite");
	const batch = crypto.randomUUID();
	let sent = 0;
	for (const email of good) {
		const learner = await ensureLearner(db, email, { source: "invite" });
		const locale = offeredLocale(site, learner.locale);
		const status = await notify(
			c.env,
			db,
			{
				kind: "learner-invite",
				key: `learner-invite:${batch}:${learner.id}`,
				to: email,
				userId: learner.id,
				locale,
				replyTo: academy.contactEmail,
				vars: {
					course: course ? await courseTitle(db, course.id, locale) : "",
					link: pageUrl(
						siteOrigin(c.env, c.req.raw),
						site,
						locale,
						course ? `/courses/${course.slug}` : "/",
					),
				},
			},
			{ now: true },
		);
		if (status === "sent") sent++;
	}
	await audit(db, c.get("session")!.user.id, "learners.invite", course?.id ?? null, {
		count: good.length,
	});
	return c.json({ ok: true, invited: good.length, emailed: sent, emailOff: !on, bad });
});

// --- Audiences -----------------------------------------------------------------------------------

export async function audienceList(db: Db) {
	const [facts, [rows, lastSends], counts, eventsWebhook] = await Promise.all([
		learnerFacts(db),
		db.batch([
			db.select().from(audiences).orderBy(audiences.createdAt),
			// The latest send of each audience.
			db
				.select()
				.from(audienceSends)
				.where(
					sql`${audienceSends.id} IN (SELECT (SELECT s.id FROM audience_sends s
						WHERE s.audience_id = a.id ORDER BY s.created_at DESC LIMIT 1) FROM audiences a)`,
				),
		]),
		eventCounts(db, Date.now() - 30 * 86_400_000),
		getSetting(db, "events.webhook"),
	]);
	const out = [];
	for (const a of rows) {
		const { people, emailable } = await members(db, a, facts);
		const last = lastSends.find((s) => s.audienceId === a.id);
		out.push({
			id: a.id,
			name: a.name,
			description: a.description,
			rules: rulesOf(a),
			destination: a.destination as Destination,
			destinationUrl: a.destinationUrl,
			signingSecret: a.signingSecret,
			enabled: a.enabled,
			people: people.length,
			emailable: emailable.length,
			lastSentAt: a.lastSentAt?.getTime() ?? null,
			lastStatus: a.lastStatus,
			lastSend: last
				? {
						status: last.status,
						count: last.count,
						added: last.added,
						removed: last.removed,
						attempts: last.attempts,
						httpStatus: last.httpStatus,
						error: last.error,
						at: last.createdAt.getTime(),
					}
				: null,
		});
	}
	return {
		audiences: out,
		learners: facts.length,
		optedIn: facts.filter((f) => f.newsOptIn).length,
		events: Object.entries(TRACKED_EVENTS).map(([type, when]) => ({
			type,
			when,
			count: counts[type] ?? 0,
		})),
		eventsWebhook,
	};
}

growth.get("/audiences", requirePermission("audiences.manage"), async (c) =>
	c.json({ ok: true, ...(await audienceList(c.get("db"))) }),
);

function audienceInput(body: Record<string, unknown>) {
	const name = String(body.name ?? "")
		.trim()
		.slice(0, 80);
	const destination = DESTINATIONS.includes(body.destination as Destination)
		? (body.destination as Destination)
		: "csv";
	const url = destination === "csv" ? null : validDestinationUrl(body.destinationUrl);
	return {
		name,
		description:
			String(body.description ?? "")
				.trim()
				.slice(0, 200) || null,
		rules: { match: "all", rules: normalizeRules(body.rules) },
		destination,
		destinationUrl: url,
		enabled: body.enabled !== false,
		badUrl: destination !== "csv" && !!body.destinationUrl && !url,
	};
}

growth.post("/audiences", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const input = audienceInput(body);
	if (!input.name) return apiError(c, 422, "name_required");
	if (input.badUrl) return apiError(c, 422, "bad_url");
	const { badUrl: _, ...values } = input;
	const [row] = await db
		.insert(audiences)
		.values({
			...values,
			signingSecret: newSigningSecret(),
			createdBy: c.get("session")!.user.id,
		})
		.returning();
	await audit(db, c.get("session")!.user.id, "audience.create", row.id, { name: row.name });
	return c.json({ ok: true, id: row.id });
});

/** Adds the starter audiences from the design, as examples to edit. */
growth.post("/audiences/starters", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const existing = new Set(
		(await db.select({ name: audiences.name }).from(audiences).all()).map((a) => a.name),
	);
	let added = 0;
	for (const s of STARTER_AUDIENCES) {
		if (existing.has(s.name)) continue;
		await db.insert(audiences).values({
			name: s.name,
			description: s.description,
			rules: { match: "all", rules: s.rules },
			destination: "csv",
			signingSecret: newSigningSecret(),
			createdBy: c.get("session")!.user.id,
		});
		added++;
	}
	return c.json({ ok: true, added });
});

growth.put("/audiences/:id", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const row = await db
		.select()
		.from(audiences)
		.where(eq(audiences.id, c.req.param("id")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const input = audienceInput({ ...row, rules: rulesOf(row), ...body });
	if (!input.name) return apiError(c, 422, "name_required");
	if (input.badUrl) return apiError(c, 422, "bad_url");
	const { badUrl: _, ...values } = input;
	await db
		.update(audiences)
		.set({ ...values, updatedAt: new Date() })
		.where(eq(audiences.id, row.id));
	await audit(db, c.get("session")!.user.id, "audience.update", row.id, {
		destination: values.destination,
	});
	return c.json({ ok: true });
});

growth.delete("/audiences/:id", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	await db.delete(audiences).where(eq(audiences.id, c.req.param("id")));
	await audit(db, c.get("session")!.user.id, "audience.delete", c.req.param("id"));
	return c.json({ ok: true });
});

/** People who match these rules, before saving. */
growth.post("/audiences/preview", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<{ rules: unknown }>(c)) ?? {};
	const { people, emailable } = await members(db, {
		rules: { rules: normalizeRules(body.rules) },
	});
	return c.json({
		ok: true,
		people: people.length,
		emailable: emailable.length,
		sample: people.slice(0, 5).map((p) => ({ email: p.email, name: p.name })),
	});
});

/** Sends now through the queue, the same way the hourly job does. */
growth.post("/audiences/:id/send", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const row = await db
		.select()
		.from(audiences)
		.where(eq(audiences.id, c.req.param("id")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	if (row.destination === "csv" || !validDestinationUrl(row.destinationUrl))
		return apiError(c, 422, "not_connected");
	const runId = await queueAudienceSend(c.env, db, row.id);
	await audit(db, c.get("session")!.user.id, "audience.send", row.id);
	return c.json({ ok: true, runId });
});

growth.post("/audiences/:id/secret", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const secret = newSigningSecret();
	await db
		.update(audiences)
		.set({ signingSecret: secret })
		.where(eq(audiences.id, c.req.param("id")));
	return c.json({ ok: true, secret });
});

growth.get("/audiences/:id/people.csv", requirePermission("exports.download"), async (c) => {
	const db = c.get("db");
	const row = await db
		.select()
		.from(audiences)
		.where(eq(audiences.id, c.req.param("id")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	const [{ people }, list] = await Promise.all([members(db, row), listCourses(db, "en")]);
	await audit(db, c.get("session")!.user.id, "audience.export", row.id, { rows: people.length });
	const name = `${
		row.name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "") || "audience"
	}.csv`;
	return csvResponse(factsCsv(people, new Map(list.map((x) => [x.id, x.title]))), name);
});

/** Where learner events go: a webhook URL, with a signing secret made here. */
growth.put("/events-webhook", requirePermission("audiences.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<{ url: string; enabled: boolean }>(c)) ?? {};
	const current = await getSetting(db, "events.webhook");
	const url = body.url ? validDestinationUrl(body.url) : "";
	if (body.url && !url) return apiError(c, 422, "bad_url");
	const next: SettingValues["events.webhook"] = {
		url: url ?? "",
		enabled: !!body.enabled && !!url,
		secret: current.secret || newSigningSecret(),
		// Start from now, so turning it on doesn't send 90 days of history.
		cursor: current.url === url && current.cursor ? current.cursor : Date.now(),
	};
	await setSetting(db, "events.webhook", next, c.get("session")!.user.id);
	return c.json({ ok: true, eventsWebhook: next });
});

// --- Share links ------------------------------------------------------------------------------------

export async function shareLinkList(
	env: AppEnv,
	db: Db,
	courses: CourseList = listCourses(db, "en"),
) {
	const [rows, list] = await Promise.all([
		db
			.select()
			.from(shareLinks)
			.where(eq(shareLinks.kind, "link"))
			.orderBy(shareLinks.createdAt)
			.all(),
		courses,
	]);
	const titles = new Map(list.map((x) => [x.id, x.title]));
	return rows.map((l) => ({
		id: l.id,
		name: l.name ?? l.slug,
		slug: l.slug,
		target: l.target,
		courseId: l.courseId,
		opens:
			l.target === "course"
				? (titles.get(l.courseId ?? "") ?? "A course")
				: "Before your call",
		locale: l.locale,
		requireEmail: l.requireEmail,
		showTutor: l.showTutor,
		expiresAt: l.expiresAt?.getTime() ?? null,
		enabled: l.enabled,
		visits: l.visits,
		status: linkStatus(l),
		url: `${siteOrigin(env)}/${l.slug}`,
	}));
}

/** What `linkInput` would leave out. A language the link already has may have been turned off since. */
function linkProblem(body: Record<string, unknown>, locales: string[], current?: string | null) {
	if (body.expiresAt && !parseDate(body.expiresAt)) return "invalid_date";
	const { locale } = body;
	if (locale && locale !== current && !locales.includes(String(locale))) return "bad_locale";
	return null;
}

function linkInput(body: Record<string, unknown>, locales: string[]) {
	const target = body.target === "course" ? "course" : "before_call";
	return {
		name:
			String(body.name ?? "")
				.trim()
				.slice(0, 80) || null,
		target: target as "course" | "before_call",
		courseId: target === "course" && typeof body.courseId === "string" ? body.courseId : null,
		locale:
			typeof body.locale === "string" && locales.includes(body.locale) ? body.locale : null,
		requireEmail: body.requireEmail === true,
		showTutor: body.showTutor !== false,
		expiresAt: body.expiresAt ? parseDate(body.expiresAt) : null,
		enabled: body.enabled !== false,
	};
}

growth.get("/share-links", requirePermission("share.manage"), async (c) =>
	c.json({ ok: true, links: await shareLinkList(c.env, c.get("db")) }),
);

growth.post("/share-links", requirePermission("share.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const site = await getSiteInfo(db);
	const slug = cleanSlug(body.slug ?? body.name);
	if (!slug) return apiError(c, 422, "bad_slug");
	const problem = linkProblem(body, site.locales as string[]);
	if (problem) return apiError(c, 422, problem);
	const values = linkInput(body, site.locales as string[]);
	if (values.target === "course" && !values.courseId) return apiError(c, 422, "course_required");
	const clash = await db
		.select({ id: shareLinks.id })
		.from(shareLinks)
		.where(eq(shareLinks.slug, slug))
		.get();
	if (clash || (await pageAt(db, slug))) return apiError(c, 409, "slug_taken");
	const [row] = await db
		.insert(shareLinks)
		.values({ ...values, slug, kind: "link", createdBy: c.get("session")!.user.id })
		.returning();
	await audit(db, c.get("session")!.user.id, "share_link.create", row.id, { slug });
	return c.json({ ok: true, id: row.id, slug });
});

/** A page from the page builder already at this address. */
async function pageAt(db: Db, slug: string) {
	return db.select({ id: pages.id }).from(pages).where(eq(pages.slug, slug)).get();
}

growth.put("/share-links/:id", requirePermission("share.manage"), async (c) => {
	const db = c.get("db");
	const row = await db
		.select()
		.from(shareLinks)
		.where(and(eq(shareLinks.id, c.req.param("id")), eq(shareLinks.kind, "link")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const site = await getSiteInfo(db);
	const problem = linkProblem(body, site.locales as string[], row.locale);
	if (problem) return apiError(c, 422, problem);
	const values = linkInput(
		{ ...row, expiresAt: row.expiresAt?.getTime() ?? null, ...body },
		site.locales as string[],
	);
	if (values.target === "course" && !values.courseId) return apiError(c, 422, "course_required");
	let slug = row.slug;
	if (body.slug !== undefined && body.slug !== row.slug) {
		const next = cleanSlug(body.slug);
		if (!next) return apiError(c, 422, "bad_slug");
		const clash = await db
			.select({ id: shareLinks.id })
			.from(shareLinks)
			.where(eq(shareLinks.slug, next))
			.get();
		if ((clash && clash.id !== row.id) || (await pageAt(db, next)))
			return apiError(c, 409, "slug_taken");
		slug = next;
	}
	await db
		.update(shareLinks)
		.set({ ...values, slug })
		.where(eq(shareLinks.id, row.id));
	await audit(db, c.get("session")!.user.id, "share_link.update", row.id, {
		slug,
		enabled: values.enabled,
	});
	return c.json({ ok: true });
});

growth.delete("/share-links/:id", requirePermission("share.manage"), async (c) => {
	const db = c.get("db");
	const row = await db
		.select()
		.from(shareLinks)
		.where(and(eq(shareLinks.id, c.req.param("id")), eq(shareLinks.kind, "link")))
		.get();
	if (!row) return apiError(c, 404, "not_found");
	if (row.slug === "before-your-call") return apiError(c, 409, "pre_call_link");
	await db.delete(shareLinks).where(eq(shareLinks.id, row.id));
	return c.json({ ok: true });
});

/** The "Before your call" page: the primer course, the text, topics and agenda. */
growth.put("/before-call", requirePermission("share.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const cur = await getSetting(db, "beforeCall");
	const texts = (v: unknown, max: number) =>
		Object.fromEntries(
			Object.entries(v && typeof v === "object" ? (v as Record<string, unknown>) : {})
				.filter(
					([k, t]) =>
						(LOCALES as string[]).includes(k) && typeof t === "string" && t.trim(),
				)
				.map(([k, t]) => [k, String(t).trim().slice(0, max)]),
		);
	const course =
		typeof body.courseId === "string" && body.courseId
			? await db
					.select({ id: courses.id })
					.from(courses)
					.where(eq(courses.id, body.courseId))
					.get()
			: null;
	const next: SettingValues["beforeCall"] = {
		courseId: body.courseId === undefined ? cur.courseId : (course?.id ?? null),
		headline: body.headline === undefined ? cur.headline : texts(body.headline, 140),
		intro: body.intro === undefined ? cur.intro : texts(body.intro, 400),
		topics:
			body.topics === undefined
				? cur.topics
				: (Array.isArray(body.topics) ? body.topics : [])
						.map((t) => String(t).trim().slice(0, 40))
						.filter(Boolean)
						.slice(0, 12),
		agenda:
			body.agenda === undefined
				? cur.agenda
				: (Array.isArray(body.agenda) ? body.agenda : [])
						.map((a: Record<string, unknown>) => ({
							time: String(a?.time ?? "").slice(0, 12),
							title: String(a?.title ?? "")
								.trim()
								.slice(0, 80),
							detail: String(a?.detail ?? "")
								.trim()
								.slice(0, 200),
						}))
						.filter((a) => a.title)
						.slice(0, 8),
		hostName:
			body.hostName === undefined ? cur.hostName : String(body.hostName).trim().slice(0, 80),
		hostRole:
			body.hostRole === undefined ? cur.hostRole : String(body.hostRole).trim().slice(0, 80),
	};
	await setSetting(db, "beforeCall", next, c.get("session")!.user.id);
	return c.json({ ok: true, beforeCall: next });
});

/** Booking tools: the webhook URLs, the signing secrets and whether invitees get an email. */
export async function bookingSettings(env: AppEnv, db: Db) {
	const conf = await getSetting(db, "booking");
	const base = conf.token ? `${siteOrigin(env)}/api/hooks/booking` : null;
	return {
		...conf,
		calendlyUrl: base ? `${base}/calendly/${conf.token}` : null,
		calUrl: base ? `${base}/cal/${conf.token}` : null,
	};
}

growth.put("/booking", requirePermission("share.manage"), async (c) => {
	const db = c.get("db");
	const body = (await readJson<Record<string, unknown>>(c)) ?? {};
	const cur = await getSetting(db, "booking");
	const next: SettingValues["booking"] = {
		token: cur.token ?? randomToken().slice(0, 24),
		calendlySigningKey:
			body.calendlySigningKey === undefined
				? cur.calendlySigningKey
				: String(body.calendlySigningKey).trim().slice(0, 200),
		calSecret:
			body.calSecret === undefined
				? cur.calSecret
				: String(body.calSecret).trim().slice(0, 200),
		emailInvitees:
			body.emailInvitees === undefined ? cur.emailInvitees : body.emailInvitees === true,
	};
	await setSetting(db, "booking", next, c.get("session")!.user.id);
	await audit(db, c.get("session")!.user.id, "booking.update", null, {
		calendly: !!next.calendlySigningKey,
		cal: !!next.calSecret,
	});
	return c.json({ ok: true, booking: await bookingSettings(c.env, db) });
});
