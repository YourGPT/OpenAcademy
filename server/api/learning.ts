/**
 * Learner APIs: watch progress (for resume), tutor questions and handoffs, and the account's
 * data export and deletion. Plus the admin's Course tutor settings.
 */

import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import {
	certificates,
	chapters,
	courses,
	lessons,
	lessonTranslations,
	progress,
	sessions,
	tutorQuestions,
	users,
} from "../../db/schema";
import { isLocale } from "../../locales";
import { isValidEmail, normalizeEmail } from "../env";
import { inChunks } from "../lib/chunks";
import { sha256Hex } from "../lib/crypto";
import { maskEmail } from "../lib/email";
import { hit, ipKey } from "../lib/rate-limit";
import { clearSessionCookie } from "../lib/session";
import { getSetting, setSetting } from "../lib/settings";
import { parseWidgetId } from "../lib/tutor";
import { guestUserId } from "../lib/visitor";
import { formatClock } from "../lib/vtt";
import { watchGate } from "../services/access";
import { deleteAccount } from "../services/account-deletion";
import { audit } from "../services/accounts";
import { touchActive, track } from "../services/analytics";
import { getCourse, listCourses } from "../services/catalog";
import { courseCompleted, teamLocale } from "../services/email-events";
import { emailOn, emailStatus, notify } from "../services/emails";
import { courseWatch } from "../services/exams";
import { getSiteInfo } from "../services/site";
import { allCourses, lessonBody } from "./course-scope";
import { apiError, type HonoEnv, readJson, requirePermission, requireUser } from "./types";

export const learning = new Hono<HonoEnv>();

// --- Search -----------------------------------------------------------------------------------

/** Public courses and their published lessons, for ⌘K search. */
learning.get("/catalog", async (c) => {
	const locale = isLocale(c.req.query("locale")) ? c.req.query("locale")! : "en";
	const db = c.get("db");
	const list = await listCourses(db, locale, { publicOnly: true });
	const items: {
		type: "course" | "lesson";
		title: string;
		subtitle: string;
		course: string;
		lesson?: string;
	}[] = [];
	for (const summary of list) {
		items.push({
			type: "course",
			title: summary.title,
			subtitle: summary.summary ?? "",
			course: summary.slug,
		});
		const detail = await getCourse(db, { id: summary.id }, locale);
		for (const l of detail?.lessons ?? []) {
			if (l.status !== "published") continue;
			items.push({
				type: "lesson",
				title: l.title,
				subtitle: summary.title,
				course: summary.slug,
				lesson: l.slug,
			});
		}
	}
	c.header("cache-control", "public, max-age=60");
	return c.json({ ok: true, items });
});

// --- Progress ---------------------------------------------------------------------------------

/** A lesson counts as watched at 90%. */
export const COMPLETE_AT = 0.9;

/** The signed-in learner, or the invitee of a personal pre-call link. */
async function viewerId(c: Parameters<typeof requireUser>[0]): Promise<string | null> {
	const session = c.get("session");
	if (session) return session.user.id;
	return guestUserId(c.env, c.get("db"), c.req.raw);
}

learning.post("/progress", async (c) => {
	const userId = await viewerId(c);
	if (!userId) return apiError(c, 401, "sign_in_required");
	const user = c.get("session")?.user;
	if (user && (await watchGate(c.get("db"), user))) return apiError(c, 403, "not_invited");
	const body = await readJson<{
		lessonId: string;
		positionSec: number;
		watchedSec: number;
		durationSec: number;
		locale: string;
	}>(c);
	const lessonId = String(body?.lessonId ?? "");
	const position = Math.max(0, Number(body?.positionSec) || 0);
	const watchedDelta = Math.min(120, Math.max(0, Number(body?.watchedSec) || 0));
	const db = c.get("db");
	const lesson = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
	if (!lesson) return apiError(c, 404, "not_found");
	const duration = lesson.durationSec ?? (Number(body?.durationSec) || 0);
	const locale = isLocale(body?.locale) ? body!.locale! : null;
	const prev = await db
		.select()
		.from(progress)
		.where(and(eq(progress.userId, userId), eq(progress.lessonId, lessonId)))
		.get();
	const watched = Math.min(
		duration || Number.POSITIVE_INFINITY,
		(prev?.watchedSec ?? 0) + watchedDelta,
	);
	// Watched means 90% of the video actually played. Reaching the end by seeking doesn't count:
	// the player only adds time while it plays forward, so a seek adds nothing to watchedSec.
	const complete =
		prev?.completedAt ??
		(duration > 0 && watched >= duration * COMPLETE_AT ? new Date() : null);
	await db
		.insert(progress)
		.values({
			userId,
			lessonId,
			positionSec: position,
			watchedSec: watched,
			locale,
			completedAt: complete,
		})
		.onConflictDoUpdate({
			target: [progress.userId, progress.lessonId],
			set: {
				positionSec: position,
				watchedSec: watched,
				locale,
				completedAt: complete,
				updatedAt: new Date(),
			},
		});
	const ev = { userId, courseId: lesson.courseId, lessonId, locale };
	if (!prev) {
		await track(db, "video_started", ev);
		const earlier = await db
			.select({ id: progress.lessonId })
			.from(progress)
			.innerJoin(lessons, eq(lessons.id, progress.lessonId))
			.where(and(eq(progress.userId, userId), eq(lessons.courseId, lesson.courseId)))
			.all();
		if (earlier.length <= 1) await track(db, "course_started", ev);
	}
	const halfway = duration > 0 ? duration / 2 : Number.POSITIVE_INFINITY;
	if (
		(prev?.watchedSec ?? 0) < halfway &&
		(watched >= halfway || (complete && !prev?.completedAt))
	) {
		await track(db, "video_halfway", ev);
	}
	if (complete && !prev?.completedAt) {
		await track(db, "video_completed", ev);
		const watch = await courseWatch(db, lesson.courseId, userId);
		if (watch.total > 0 && watch.watched >= watch.total) {
			await track(db, "course_completed", ev);
			await courseCompleted(c.env, db, userId, lesson.courseId);
		}
	}
	await touchActive(db, userId);
	return c.json({ ok: true, completed: Boolean(complete) });
});

// --- Tutor ------------------------------------------------------------------------------------

/** Records a question asked from the lesson page, for the admin's question lists. */
learning.post("/tutor/questions", async (c) => {
	const body = await readJson<{
		lessonId: string;
		chapterId: string | null;
		atSec: number;
		locale: string;
		question: string;
	}>(c);
	const question = String(body?.question ?? "")
		.trim()
		.slice(0, 1000);
	if (!question) return apiError(c, 400, "question_required");
	const db = c.get("db");
	const limit = await hit(db, `tutor:ip:${await ipKey(c.req.raw)}`, 60, 3600);
	if (!limit.ok) return apiError(c, 429, "rate_limited", { retryAfter: limit.retryAfter });
	const lesson = body?.lessonId
		? await db
				.select({ id: lessons.id })
				.from(lessons)
				.where(eq(lessons.id, String(body.lessonId)))
				.get()
		: null;
	const chapter =
		lesson && body?.chapterId
			? await db
					.select({ id: chapters.id })
					.from(chapters)
					.where(
						and(
							eq(chapters.id, String(body.chapterId)),
							eq(chapters.lessonId, lesson.id),
						),
					)
					.get()
			: null;
	const askerId = await viewerId(c);
	await db.insert(tutorQuestions).values({
		userId: askerId,
		lessonId: lesson?.id ?? null,
		chapterId: chapter?.id ?? null,
		locale: isLocale(body?.locale) ? body!.locale! : null,
		atSec: Number.isFinite(Number(body?.atSec)) ? Number(body!.atSec) : null,
		question,
	});
	await track(db, "tutor_question", {
		userId: askerId,
		lessonId: lesson?.id ?? null,
		locale: isLocale(body?.locale) ? body!.locale! : null,
		data: { question: question.slice(0, 300) },
	});
	if (askerId) await touchActive(db, askerId);
	return c.json({ ok: true });
});

/** "Talk to a person": emails the team the question, with the lesson, chapter and time. */
learning.post("/tutor/handoff", requireUser, async (c) => {
	const body = await readJson<{
		lessonId: string;
		chapterId: string | null;
		atSec: number;
		locale: string;
		question: string;
	}>(c);
	const question = String(body?.question ?? "")
		.trim()
		.slice(0, 2000);
	if (!question) return apiError(c, 400, "question_required");
	const db = c.get("db");
	const user = c.get("session")!.user;
	const limit = await hit(db, `handoff:user:${user.id}`, 5, 3600);
	if (!limit.ok) return apiError(c, 429, "rate_limited", { retryAfter: limit.retryAfter });
	const [tutor, academy] = await Promise.all([
		getSetting(db, "tutor"),
		getSetting(db, "academy"),
	]);
	const to = tutor.handoffEmail || academy.contactEmail;
	// Switched off, the question still shows as handed off in the admin.
	const emailed = await emailOn(db, "tutor-handoff");
	if (!to && emailed) return apiError(c, 409, "no_handoff_address");
	const lesson = body?.lessonId
		? await db
				.select()
				.from(lessons)
				.where(eq(lessons.id, String(body.lessonId)))
				.get()
		: null;
	const title = lesson
		? (
				await db
					.select({ title: lessonTranslations.title })
					.from(lessonTranslations)
					.where(
						and(
							eq(lessonTranslations.lessonId, lesson.id),
							eq(lessonTranslations.locale, lesson.originalLocale),
						),
					)
					.get()
			)?.title
		: null;
	const at = Number.isFinite(Number(body?.atSec)) ? formatClock(Number(body!.atSec)) : null;
	const site = await getSiteInfo(db);
	// The same question within the hour is the same request, such as a retry.
	const asking = await sha256Hex(`${user.id}:${lesson?.id ?? ""}:${question}`);
	const key = `tutor-handoff:${asking.slice(0, 24)}:${Math.floor(Date.now() / 3600_000)}`;
	let status = await notify(
		c.env,
		db,
		{
			kind: "tutor-handoff",
			key,
			to,
			replyTo: user.email,
			locale: await teamLocale(db, site, to),
			vars: {
				learner: user.email,
				question,
				video: lesson ? `${title ?? lesson.slug}${at ? ` (${at})` : ""}` : "",
			},
		},
		{ now: true },
	);
	if (status === "duplicate") status = (await emailStatus(db, key)) ?? status;
	// Usually the learner asked the tutor first: mark that question as handed off rather than
	// counting it twice.
	const asked = await db
		.select({ id: tutorQuestions.id })
		.from(tutorQuestions)
		.where(
			and(
				eq(tutorQuestions.userId, user.id),
				eq(tutorQuestions.question, question),
				eq(tutorQuestions.handedOff, false),
				gt(tutorQuestions.createdAt, new Date(Date.now() - 6 * 3600_000)),
				lesson ? eq(tutorQuestions.lessonId, lesson.id) : isNull(tutorQuestions.lessonId),
			),
		)
		.orderBy(desc(tutorQuestions.createdAt))
		.get();
	if (asked) {
		await db
			.update(tutorQuestions)
			.set({ handedOff: true })
			.where(eq(tutorQuestions.id, asked.id));
	} else {
		const chapter =
			lesson && body?.chapterId
				? await db
						.select({ id: chapters.id })
						.from(chapters)
						.where(
							and(
								eq(chapters.id, String(body.chapterId)),
								eq(chapters.lessonId, lesson.id),
							),
						)
						.get()
				: null;
		await db.insert(tutorQuestions).values({
			userId: user.id,
			lessonId: lesson?.id ?? null,
			chapterId: chapter?.id ?? null,
			locale: isLocale(body?.locale) ? body!.locale! : null,
			question,
			atSec: Number.isFinite(Number(body?.atSec)) ? Number(body!.atSec) : null,
			handedOff: true,
		});
	}
	return c.json({ ok: true, delivered: status === "sent" });
});

// The chatbot is academy-wide: editors limited to some courses can't change it.
learning.put("/admin/tutor", requirePermission("tutor.edit"), allCourses, async (c) => {
	const body = await readJson<{
		widgetCode: string | null;
		projectUid: string | null;
		handoffEmail: string;
		syncCaptions: boolean;
		sendContext: boolean;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const tutor = await getSetting(db, "tutor");
	if (body.widgetCode !== undefined) {
		const code = String(body.widgetCode ?? "").slice(0, 5000);
		if (code.trim()) {
			const id = parseWidgetId(code);
			if (!id) return apiError(c, 422, "widget_id_not_found");
			tutor.widgetId = id;
			tutor.widgetCode = code;
		} else {
			tutor.widgetId = null;
			tutor.widgetCode = null;
		}
	}
	if (body.projectUid !== undefined)
		tutor.projectUid =
			String(body.projectUid ?? "")
				.trim()
				.slice(0, 100) || null;
	if (body.handoffEmail !== undefined) {
		const email = normalizeEmail(String(body.handoffEmail ?? ""));
		if (email && !isValidEmail(email)) return apiError(c, 400, "invalid_email");
		tutor.handoffEmail = email;
	}
	if (typeof body.syncCaptions === "boolean") tutor.syncCaptions = body.syncCaptions;
	if (typeof body.sendContext === "boolean") tutor.sendContext = body.sendContext;
	await setSetting(db, "tutor", tutor, c.get("session")!.user.id);
	return c.json({ ok: true, widgetId: tutor.widgetId });
});

/** Suggested questions under a video, per language. */
learning.put("/admin/tutor/questions", requirePermission("tutor.edit"), lessonBody, async (c) => {
	const body = await readJson<{ lessonId: string; locale: string; questions: string[] }>(c);
	if (!isLocale(body?.locale)) return apiError(c, 400, "invalid_locale");
	const questions = (Array.isArray(body?.questions) ? body!.questions! : [])
		.map((q) =>
			String(q ?? "")
				.trim()
				.slice(0, 200),
		)
		.filter(Boolean)
		.slice(0, 5);
	const db = c.get("db");
	const lessonId = String(body?.lessonId ?? "");
	const lesson = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.id, lessonId))
		.get();
	if (!lesson) return apiError(c, 404, "not_found");
	await db
		.insert(lessonTranslations)
		.values({ lessonId, locale: body!.locale!, title: "", questions })
		.onConflictDoUpdate({
			target: [lessonTranslations.lessonId, lessonTranslations.locale],
			set: { questions },
		});
	return c.json({ ok: true });
});

/** Re-sends every published video's captions to the chatbot. */
learning.post("/admin/tutor/sync", requirePermission("tutor.edit"), allCourses, async (c) => {
	const db = c.get("db");
	const tutor = await getSetting(db, "tutor");
	if (!c.env.YOURGPT_API_KEY) return apiError(c, 409, "no_api_key");
	if (!tutor.projectUid) return apiError(c, 409, "no_project_uid");
	const published = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.status, "published"))
		.all();
	if (published.length) {
		await c.env.JOBS.sendBatch(
			published.map((l) => ({
				body: {
					kind: "caption-sync",
					lessonId: l.id,
					runId: crypto.randomUUID(),
					queuedAt: Date.now(),
				},
			})),
		);
	}
	return c.json({ ok: true, queued: published.length });
});

// --- Account data -----------------------------------------------------------------------------

/** Everything the academy keeps about the signed-in learner, as JSON. */
learning.get("/me/export", requireUser, async (c) => {
	const db = c.get("db");
	const userId = c.get("session")!.user.id;
	const [user, watch, certs, questions, devices] = await Promise.all([
		db.select().from(users).where(eq(users.id, userId)).get(),
		db.select().from(progress).where(eq(progress.userId, userId)).all(),
		db.select().from(certificates).where(eq(certificates.userId, userId)).all(),
		db.select().from(tutorQuestions).where(eq(tutorQuestions.userId, userId)).all(),
		db
			.select({
				createdAt: sessions.createdAt,
				lastUsedAt: sessions.lastUsedAt,
				userAgent: sessions.userAgent,
			})
			.from(sessions)
			.where(eq(sessions.userId, userId))
			.all(),
	]);
	const lessonRows = await inChunks(
		watch.map((w) => w.lessonId),
		(chunk) =>
			db
				.select({ id: lessons.id, slug: lessons.slug, courseId: lessons.courseId })
				.from(lessons)
				.where(inArray(lessons.id, chunk))
				.all(),
	);
	const courseRows = await inChunks(
		lessonRows.map((l) => l.courseId),
		(chunk) =>
			db
				.select({ id: courses.id, slug: courses.slug })
				.from(courses)
				.where(inArray(courses.id, chunk))
				.all(),
	);
	const data = {
		exportedAt: new Date().toISOString(),
		account: user,
		progress: watch.map((w) => {
			const lesson = lessonRows.find((l) => l.id === w.lessonId);
			return {
				course: courseRows.find((cr) => cr.id === lesson?.courseId)?.slug ?? null,
				lesson: lesson?.slug ?? null,
				positionSec: w.positionSec,
				watchedSec: w.watchedSec,
				language: w.locale,
				completedAt: w.completedAt,
				updatedAt: w.updatedAt,
			};
		}),
		certificates: certs,
		tutorQuestions: questions.map((q) => ({
			question: q.question,
			askedAt: q.createdAt,
			handedOff: q.handedOff,
		})),
		devices,
	};
	return c.body(JSON.stringify(data, null, 2), 200, {
		"content-type": "application/json; charset=utf-8",
		"content-disposition": 'attachment; filename="my-academy-data.json"',
	});
});

/** Deletes the account and everything tied to it. The last Owner can't delete themselves. */
learning.post("/me/delete", requireUser, async (c) => {
	const body = await readJson<{ confirm: string }>(c);
	const db = c.get("db");
	const user = c.get("session")!.user;
	if (
		String(body?.confirm ?? "")
			.trim()
			.toLowerCase() !== user.email.toLowerCase()
	) {
		return apiError(c, 400, "confirm_with_email");
	}
	if (user.role === "owner") {
		const owners = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.role, "owner"))
			.all();
		if (owners.length <= 1) return apiError(c, 409, "last_owner");
	}
	await deleteAccount(c.env, db, user);
	await audit(db, null, "account.delete", null, { email: maskEmail(user.email) });
	c.header("Set-Cookie", clearSessionCookie(c.req.raw), { append: true });
	return c.json({ ok: true });
});
