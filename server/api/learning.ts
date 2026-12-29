/**
 * Learner APIs: watch progress (for resume), tutor questions, and the account's data export
 * and deletion. Plus the admin's Course tutor settings.
 */

import { and, desc, eq, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import {
	certificates,
	chapters,
	courses,
	emailSends,
	events,
	examAttempts,
	exams,
	lessons,
	progress,
	sessions,
	shareLinks,
	tutorQuestions,
	users,
} from "../../db/schema";
import { isLocale } from "../../locales";
import { inChunks } from "../lib/chunks";
import { maskEmail } from "../lib/email";
import { can } from "../lib/permissions";
import { hit, ipKey } from "../lib/rate-limit";
import { clearSessionCookie } from "../lib/session";
import { getSetting, setSetting } from "../lib/settings";
import { parseWidgetId } from "../lib/tutor";
import { guestUserId } from "../lib/visitor";
import { watchGate } from "../services/access";
import { deleteAccount } from "../services/account-deletion";
import { audit } from "../services/accounts";
import { touchActive, track } from "../services/analytics";
import { getCourse, listCourses } from "../services/catalog";
import { courseCompleted } from "../services/email-events";
import { courseWatch } from "../services/exams";
import { tutorCourses } from "../services/tutor-courses";
import { allCourses } from "./course-scope";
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

/** The player may go up to 2x. The quarter on top is for updates that arrive unevenly. */
const MAX_PACE = 2 * 1.25;
/** The most one update adds, however long ago the last one was. */
const MAX_PER_UPDATE = 120;
/** With no earlier update there's no time to compare with: the player's 10 seconds, at 2x. */
const MAX_FIRST_UPDATE = 25;

/** How many of the seconds the player reports count: never more than could have played by now. */
export function countedSeconds(reported: number, lastUpdate: Date | null, now: Date): number {
	const possible = lastUpdate
		? Math.min(MAX_PER_UPDATE, ((now.getTime() - lastUpdate.getTime()) / 1000) * MAX_PACE)
		: MAX_FIRST_UPDATE;
	return Math.max(0, Math.min(reported, possible));
}

learning.post("/progress", async (c) => {
	const userId = await viewerId(c);
	if (!userId) return apiError(c, 401, "sign_in_required");
	const db = c.get("db");
	const user = c.get("session")?.user ?? null;
	const gate = await watchGate(db, user);
	if (gate) {
		return gate === "sign-in"
			? apiError(c, 401, "sign_in_required")
			: apiError(c, 403, "not_invited");
	}
	const body = await readJson<{
		lessonId: string;
		positionSec: number;
		watchedSec: number;
		locale: string;
	}>(c);
	const lessonId = String(body?.lessonId ?? "");
	const found = await db
		.select({ lesson: lessons, visibility: courses.visibility })
		.from(lessons)
		.innerJoin(courses, eq(courses.id, lessons.courseId))
		.where(eq(lessons.id, lessonId))
		.get();
	// The same lessons as the lesson page: only the team opens drafts and hidden courses.
	const open =
		can(user?.role, "admin.access") ||
		(found?.lesson.status === "published" && found.visibility !== "hidden");
	if (!found || !open) return apiError(c, 404, "not_found");
	const { lesson } = found;
	// Only the length the academy knows. Without one the position is kept, but nothing completes.
	const duration = lesson.durationSec ?? 0;
	const limit = duration || Number.POSITIVE_INFINITY;
	const position = Math.min(limit, Math.max(0, Number(body?.positionSec) || 0));
	const reported = Math.max(0, Number(body?.watchedSec) || 0);
	const locale = isLocale(body?.locale) ? body!.locale! : null;

	const mine = and(eq(progress.userId, userId), eq(progress.lessonId, lessonId));
	const update = async () => {
		const prev = await db.select().from(progress).where(mine).get();
		const now = new Date();
		const counted = countedSeconds(reported, prev?.updatedAt ?? null, now);
		const watched = Math.min(limit, (prev?.watchedSec ?? 0) + counted);
		// Watched means 90% of the video actually played. Reaching the end by seeking doesn't count:
		// the player only adds time while it plays forward, so a seek adds nothing to watchedSec.
		const complete =
			prev?.completedAt ?? (duration > 0 && watched >= duration * COMPLETE_AT ? now : null);
		const values = {
			positionSec: position,
			watchedSec: watched,
			locale,
			completedAt: complete,
			updatedAt: now,
		};
		// Two tabs can save at once. Only one of them builds on what was read; the other reads again,
		// so the same time isn't counted twice and nothing that was saved is lost.
		const saved = prev
			? await db
					.update(progress)
					.set(values)
					.where(and(mine, eq(progress.updatedAt, prev.updatedAt)))
					.returning({ id: progress.lessonId })
			: await db
					.insert(progress)
					.values({ userId, lessonId, ...values })
					.onConflictDoNothing()
					.returning({ id: progress.lessonId });
		return saved.length ? { prev, counted, watched, complete } : null;
	};
	let done = await update();
	for (let tries = 0; !done && tries < 4; tries++) done = await update();
	// Nothing was counted, so the player sends these seconds again.
	if (!done) return apiError(c, 409, "busy");
	const { prev, counted, watched, complete } = done;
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
	// The player keeps what wasn't counted and sends it later.
	return c.json({ ok: true, counted, completed: Boolean(complete) });
});

// --- Tutor ------------------------------------------------------------------------------------

/** The courses as the tutor knows them, with the signed-in learner's own progress. */
learning.get("/tutor/courses", async (c) => {
	const locale = c.req.query("locale");
	const courses = await tutorCourses(c.get("db"), {
		locale: isLocale(locale) ? locale : "en",
		userId: c.get("session")?.user.id ?? null,
		open: c.req.query("open"),
	});
	return c.json({ ok: true, courses });
});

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

// The chatbot is academy-wide: editors limited to some courses can't change it.
learning.put("/admin/tutor", requirePermission("tutor.edit"), allCourses, async (c) => {
	const body = await readJson<{
		widgetId: string | null;
		sendContext: boolean;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const tutor = await getSetting(db, "tutor");
	if (body.widgetId !== undefined) {
		const typed = String(body.widgetId ?? "").slice(0, 5000);
		const id = parseWidgetId(typed);
		if (typed.trim() && !id) return apiError(c, 422, "widget_id_not_found");
		tutor.widgetId = id;
	}
	if (typeof body.sendContext === "boolean") tutor.sendContext = body.sendContext;
	await setSetting(db, "tutor", tutor, c.get("session")!.user.id);
	return c.json({ ok: true, widgetId: tutor.widgetId });
});

// --- Account data -----------------------------------------------------------------------------

/** Everything the academy keeps about the signed-in learner, as JSON. */
learning.get("/me/export", requireUser, async (c) => {
	const db = c.get("db");
	const { id: userId, email } = c.get("session")!.user;
	const [user, watch, certs, questions, devices, attempts, activity, mail, calls] =
		await Promise.all([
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
			db
				.select({
					courseId: exams.courseId,
					language: examAttempts.locale,
					score: examAttempts.score,
					total: examAttempts.total,
					passed: examAttempts.passed,
					startedAt: examAttempts.startedAt,
					submittedAt: examAttempts.submittedAt,
				})
				.from(examAttempts)
				.innerJoin(exams, eq(exams.id, examAttempts.examId))
				.where(eq(examAttempts.userId, userId))
				.orderBy(desc(examAttempts.startedAt))
				.all(),
			db
				.select({
					type: events.type,
					courseId: events.courseId,
					lessonId: events.lessonId,
					language: events.locale,
					data: events.data,
					at: events.createdAt,
				})
				.from(events)
				.where(eq(events.userId, userId))
				.orderBy(desc(events.createdAt))
				.all(),
			db
				.select({
					kind: emailSends.kind,
					email: emailSends.email,
					language: emailSends.locale,
					status: emailSends.status,
					createdAt: emailSends.createdAt,
				})
				.from(emailSends)
				.where(or(eq(emailSends.userId, userId), eq(emailSends.email, email)))
				.orderBy(desc(emailSends.createdAt))
				.all(),
			db
				.select({
					name: shareLinks.recipientName,
					email: shareLinks.recipientEmail,
					bookedWith: shareLinks.bookingProvider,
					meetingAt: shareLinks.meetingAt,
					meeting: shareLinks.meeting,
					focus: shareLinks.focus,
					openedAt: shareLinks.openedAt,
					cancelledAt: shareLinks.cancelledAt,
					createdAt: shareLinks.createdAt,
				})
				.from(shareLinks)
				.where(eq(shareLinks.userId, userId))
				.orderBy(desc(shareLinks.createdAt))
				.all(),
		]);
	const lessonRows = await inChunks(
		[...new Set([...watch, ...activity].flatMap((w) => w.lessonId ?? []))],
		(chunk) =>
			db
				.select({ id: lessons.id, slug: lessons.slug, courseId: lessons.courseId })
				.from(lessons)
				.where(inArray(lessons.id, chunk))
				.all(),
	);
	const courseRows = await inChunks(
		[...new Set([...lessonRows, ...attempts, ...activity].flatMap((r) => r.courseId ?? []))],
		(chunk) =>
			db
				.select({ id: courses.id, slug: courses.slug })
				.from(courses)
				.where(inArray(courses.id, chunk))
				.all(),
	);
	const courseSlug = (id: string | null | undefined) =>
		courseRows.find((cr) => cr.id === id)?.slug ?? null;
	const data = {
		exportedAt: new Date().toISOString(),
		account: user,
		progress: watch.map((w) => {
			const lesson = lessonRows.find((l) => l.id === w.lessonId);
			return {
				course: courseSlug(lesson?.courseId),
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
		})),
		examAttempts: attempts.map(({ courseId, ...a }) => ({
			course: courseSlug(courseId),
			...a,
		})),
		// Without the host's own email address.
		bookedCalls: calls.map(({ meeting, ...call }) => ({
			...call,
			meeting: meeting ? { ...meeting, hostEmail: undefined } : null,
		})),
		/** Kept for 90 days. */
		activity: activity.map(({ courseId, lessonId, ...a }) => {
			const lesson = lessonRows.find((l) => l.id === lessonId);
			return {
				course: courseSlug(courseId ?? lesson?.courseId),
				lesson: lesson?.slug ?? null,
				...a,
			};
		}),
		emails: mail,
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
