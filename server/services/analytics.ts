/**
 * Learner events, kept 90 days in D1 and rolled up daily. Overview and Learners read them, and the
 * public ones are sent on to a connected webhook every hour, with the learner's email.
 */
import { eq, sql } from "drizzle-orm";
import { events, users } from "../../db/schema";
import type { Db } from "../db";

/** Events sent to connected tools, in the order the admin lists them. */
export const TRACKED_EVENTS = {
	signed_up: "Email verified for the first time",
	course_started: "First video of a course played",
	video_completed: "A video watched past 90%",
	course_completed: "Every lesson in a course watched",
	exam_passed: "Passed a course exam",
	certificate_shared: "Used a share button or the LinkedIn button",
	tutor_question: "Asked the course tutor",
	call_booked: "Booked a call through Calendly or Cal.com",
	link_opened: "Opened a share link or their pre-call page",
} as const;

/** Events kept for reports only. */
export const INTERNAL_EVENTS = [
	"video_started",
	"video_halfway",
	"exam_failed",
	"call_cancel_clicked",
	"focus_sent",
] as const;

export type EventType = keyof typeof TRACKED_EVENTS | (typeof INTERNAL_EVENTS)[number];

export interface EventInput {
	userId?: string | null;
	courseId?: string | null;
	lessonId?: string | null;
	locale?: string | null;
	data?: Record<string, unknown> | null;
}

/** Records one event. Never throws: a lost event mustn't break the request. */
export async function track(db: Db, type: EventType, input: EventInput = {}): Promise<void> {
	try {
		await db.insert(events).values({
			type,
			userId: input.userId ?? null,
			courseId: input.courseId ?? null,
			lessonId: input.lessonId ?? null,
			locale: input.locale ?? null,
			data: input.data ?? null,
		});
	} catch (error) {
		console.error("[analytics] couldn't record", type, error);
	}
}

/** Marks a learner active now (at most once a minute). */
export async function touchActive(db: Db, userId: string, now = Date.now()): Promise<void> {
	await db
		.update(users)
		.set({ lastActiveAt: new Date(now) })
		.where(
			sql`${users.id} = ${userId} AND (${users.lastActiveAt} IS NULL OR ${users.lastActiveAt} < ${now - 60_000})`,
		)
		.catch(() => undefined);
}

export async function eventCounts(db: Db, since: number): Promise<Record<string, number>> {
	const rows = await db.$client
		.prepare("SELECT type, COUNT(*) AS n FROM events WHERE created_at >= ?1 GROUP BY type")
		.bind(since)
		.all<{ type: string; n: number }>();
	return Object.fromEntries((rows.results ?? []).map((r) => [r.type, r.n]));
}

const DAY = 86_400_000;

function pctChange(now: number, before: number): number | null {
	if (!before) return now ? null : 0;
	return Math.round(((now - before) / before) * 100);
}

/** Everything the Overview shows for the last `days` days. */
export async function overview(db: Db, days: number, now = Date.now()) {
	const from = now - days * DAY;
	const prevFrom = from - days * DAY;
	const q = async <T>(sqlText: string, ...binds: unknown[]) =>
		(
			await db.$client
				.prepare(sqlText)
				.bind(...binds)
				.all<T>()
		).results ?? [];
	const one = async <T>(sqlText: string, ...binds: unknown[]) =>
		(await db.$client
			.prepare(sqlText)
			.bind(...binds)
			.first<T>())!;

	const activeSql = `SELECT COUNT(DISTINCT e.user_id) AS n FROM events e JOIN users u ON u.id = e.user_id AND u.role IS NULL WHERE e.created_at >= ?1 AND e.created_at < ?2`;
	const [active, activeBefore, watched, watchedBefore, questions, handed, total] =
		await Promise.all([
			one<{ n: number }>(activeSql, from, now),
			one<{ n: number }>(activeSql, prevFrom, from),
			one<{ n: number }>(
				"SELECT COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1",
				from,
			),
			one<{ n: number }>(
				"SELECT COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1 AND created_at < ?2",
				prevFrom,
				from,
			),
			one<{ n: number }>(
				"SELECT COUNT(*) AS n FROM tutor_questions WHERE created_at >= ?1",
				from,
			),
			one<{ n: number }>(
				"SELECT COUNT(*) AS n FROM tutor_questions WHERE created_at >= ?1 AND handed_off = 1",
				from,
			),
			one<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role IS NULL"),
		]);

	// Course completion: of learners who started a course in the period, how many finished it.
	const starts = await q<{ user_id: string; course_id: string }>(
		"SELECT DISTINCT user_id, course_id FROM events WHERE type = 'course_started' AND created_at >= ?1 AND user_id IS NOT NULL",
		from,
	);
	const finished = await q<{ user_id: string; course_id: string }>(
		"SELECT DISTINCT user_id, course_id FROM events WHERE type = 'course_completed' AND user_id IS NOT NULL",
	);
	const done = new Set(finished.map((f) => `${f.user_id}:${f.course_id}`));
	const completion = starts.length
		? Math.round(
				(starts.filter((s) => done.has(`${s.user_id}:${s.course_id}`)).length /
					starts.length) *
					100,
			)
		: null;

	// Videos watched per day (past halfway).
	const perDay = await q<{ day: string; n: number }>(
		"SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1 GROUP BY day",
		from,
	);
	const byDay = new Map(perDay.map((r) => [r.day, r.n]));
	const series = Array.from({ length: days }, (_, i) => {
		const day = new Date(now - (days - 1 - i) * DAY).toISOString().slice(0, 10);
		return { day, n: byDay.get(day) ?? 0 };
	});

	// Learners by the language they watched in.
	const langs = await q<{ locale: string; n: number }>(
		`SELECT p.locale AS locale, COUNT(DISTINCT p.user_id) AS n FROM progress p JOIN users u ON u.id = p.user_id AND u.role IS NULL
		 WHERE p.updated_at >= ?1 AND p.locale IS NOT NULL GROUP BY p.locale ORDER BY n DESC`,
		from,
	);
	const langTotal = langs.reduce((s, l) => s + l.n, 0);

	// Booked calls: personal links made in the period.
	const calls = await one<{ bookings: number; opened: number; cancelled: number }>(
		`SELECT COUNT(*) AS bookings, SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
		 SUM(CASE WHEN cancel_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS cancelled
		 FROM share_links WHERE kind = 'personal' AND created_at >= ?1`,
		from,
	);
	const callFunnel = await callStats(db, from);

	// Top questions to the tutor.
	const top = await q<{
		question: string;
		n: number;
		lesson_id: string | null;
		chapter_id: string | null;
	}>(
		`SELECT MIN(question) AS question, COUNT(*) AS n, MAX(lesson_id) AS lesson_id, MAX(chapter_id) AS chapter_id
		 FROM tutor_questions WHERE created_at >= ?1 GROUP BY lower(trim(question)) ORDER BY n DESC LIMIT 5`,
		from,
	);

	return {
		days,
		learners: { value: active.n, total: total.n, change: pctChange(active.n, activeBefore.n) },
		videos: { value: watched.n, change: pctChange(watched.n, watchedBefore.n) },
		completion,
		questions: { value: questions.n, handedOff: handed.n },
		series,
		languages: langs.map((l) => ({
			locale: l.locale,
			pct: langTotal ? Math.round((l.n / langTotal) * 100) : 0,
		})),
		calls: {
			bookings: calls.bookings ?? 0,
			opened: calls.opened ?? 0,
			cancelled: calls.cancelled ?? 0,
			...callFunnel,
		},
		topQuestions: top,
	};
}

/** Of the calls booked since `from`: who watched every primer video, and who asked the tutor. */
export async function callStats(db: Db, from: number) {
	const rows = await db.$client
		.prepare(
			"SELECT user_id FROM share_links WHERE kind = 'personal' AND created_at >= ?1 AND user_id IS NOT NULL",
		)
		.bind(from)
		.all<{ user_id: string }>();
	const userIds = (rows.results ?? []).map((r) => r.user_id);
	if (!userIds.length) return { watchedAll: 0, askedTutor: 0 };
	const setting = await db.$client
		.prepare("SELECT value FROM settings WHERE key = 'beforeCall'")
		.first<{ value: string }>();
	const courseId = setting
		? (JSON.parse(setting.value) as { courseId?: string | null }).courseId
		: null;
	let watchedAll = 0;
	if (courseId) {
		const total = await db.$client
			.prepare(
				"SELECT COUNT(*) AS n FROM lessons WHERE course_id = ?1 AND status = 'published'",
			)
			.bind(courseId)
			.first<{ n: number }>();
		if (total?.n) {
			const per = await db.$client
				.prepare(
					`SELECT p.user_id AS user_id, COUNT(*) AS n FROM progress p JOIN lessons l ON l.id = p.lesson_id
					 WHERE l.course_id = ?1 AND l.status = 'published' AND p.completed_at IS NOT NULL GROUP BY p.user_id`,
				)
				.bind(courseId)
				.all<{ user_id: string; n: number }>();
			const done = new Set(
				(per.results ?? []).filter((r) => r.n >= total.n).map((r) => r.user_id),
			);
			watchedAll = userIds.filter((id) => done.has(id)).length;
		}
	}
	const asked = await db.$client
		.prepare(
			`SELECT COUNT(DISTINCT user_id) AS n FROM tutor_questions WHERE user_id IN (SELECT user_id FROM share_links WHERE kind = 'personal' AND created_at >= ?1)`,
		)
		.bind(from)
		.first<{ n: number }>();
	return { watchedAll, askedTutor: asked?.n ?? 0 };
}

export async function userEmail(db: Db, userId: string): Promise<string | null> {
	const row = await db
		.select({ email: users.email })
		.from(users)
		.where(eq(users.id, userId))
		.get();
	return row?.email ?? null;
}
