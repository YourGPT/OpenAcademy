/**
 * Learner events, kept 90 days in D1 and rolled up daily. Overview and Learners read them, and the
 * public ones are sent on to a connected webhook every hour, with the learner's email.
 */
import { eq, sql } from "drizzle-orm";
import { events, users } from "../../db/schema";
import { type Db, readTogether } from "../db";
import { callsInCourses, inCourses, learnersOfCourses, lessonsInCourses } from "./learners";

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

/**
 * Everything the Overview shows for the last `days` days. With a `scope`, the numbers are about
 * those courses only.
 */
export async function overview(db: Db, days: number, scope: string[] | null, now = Date.now()) {
	const from = now - days * DAY;
	const prevFrom = from - days * DAY;
	const list = scope ? [JSON.stringify(scope)] : [];
	/** Adds a condition for the editor's courses, or nothing when there's no limit. */
	const only = (condition: string) => (scope ? ` AND ${condition}` : "");
	// Some events name the lesson only, such as a question to the tutor.
	const eventsOfCourses = (table: string, at: string) =>
		`(${inCourses(`${table}.course_id`, at)} OR ${table}.lesson_id IN ${lessonsInCourses(at)})`;
	const questionsOfCourses = (at: string) => only(`lesson_id IN ${lessonsInCourses(at)}`);

	const activeSql = `SELECT COUNT(DISTINCT e.user_id) AS n FROM events e JOIN users u ON u.id = e.user_id AND u.role IS NULL WHERE e.created_at >= ?1 AND e.created_at < ?2${only(eventsOfCourses("e", "?3"))}`;
	type Count = { n: number };
	type Finish = { user_id: string; course_id: string };
	const [
		[active],
		[activeBefore],
		[watched],
		[watchedBefore],
		[questions],
		[total],
		starts,
		finished,
		perDay,
		langs,
		[calls],
		[primer],
		top,
	] = await readTogether<
		[
			Count[],
			Count[],
			Count[],
			Count[],
			Count[],
			Count[],
			Finish[],
			Finish[],
			{ day: string; n: number }[],
			{ locale: string; n: number }[],
			{ bookings: number; opened: number | null; cancelled: number | null }[],
			CallStats[],
			{
				question: string;
				n: number;
				lesson_id: string | null;
				chapter_id: string | null;
			}[],
		]
	>(
		db,
		[activeSql, from, now, ...list],
		[activeSql, prevFrom, from, ...list],
		[
			`SELECT COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1${only(inCourses("course_id", "?2"))}`,
			from,
			...list,
		],
		[
			`SELECT COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1 AND created_at < ?2${only(inCourses("course_id", "?3"))}`,
			prevFrom,
			from,
			...list,
		],
		[
			`SELECT COUNT(*) AS n FROM tutor_questions WHERE created_at >= ?1${questionsOfCourses("?2")}`,
			from,
			...list,
		],
		[
			`SELECT COUNT(*) AS n FROM users WHERE role IS NULL${only(`id IN ${learnersOfCourses("?1")}`)}`,
			...list,
		],
		[
			`SELECT DISTINCT user_id, course_id FROM events WHERE type = 'course_started' AND created_at >= ?1 AND user_id IS NOT NULL${only(inCourses("course_id", "?2"))}`,
			from,
			...list,
		],
		[
			"SELECT DISTINCT user_id, course_id FROM events WHERE type = 'course_completed' AND user_id IS NOT NULL",
		],
		// Videos watched per day (past halfway).
		[
			`SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM events WHERE type = 'video_halfway' AND created_at >= ?1${only(inCourses("course_id", "?2"))} GROUP BY day`,
			from,
			...list,
		],
		// Learners by the language they watched in.
		[
			`SELECT p.locale AS locale, COUNT(DISTINCT p.user_id) AS n FROM progress p JOIN users u ON u.id = p.user_id AND u.role IS NULL
			 WHERE p.updated_at >= ?1 AND p.locale IS NOT NULL${only(`p.lesson_id IN ${lessonsInCourses("?2")}`)} GROUP BY p.locale ORDER BY n DESC`,
			from,
			...list,
		],
		// Booked calls: personal links made in the period.
		[
			`SELECT COUNT(*) AS bookings, SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
			 SUM(CASE WHEN cancel_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS cancelled
			 FROM share_links WHERE kind = 'personal' AND created_at >= ?1${only(callsInCourses("?2"))}`,
			from,
			...list,
		],
		[callStatsSql(only(callsInCourses("?2")), questionsOfCourses("?2")), from, ...list],
		// Top questions to the tutor.
		[
			`SELECT MIN(question) AS question, COUNT(*) AS n, MAX(lesson_id) AS lesson_id, MAX(chapter_id) AS chapter_id
			 FROM tutor_questions WHERE created_at >= ?1${questionsOfCourses("?2")} GROUP BY lower(trim(question)) ORDER BY n DESC LIMIT 5`,
			from,
			...list,
		],
	);

	// Course completion: of learners who started a course in the period, how many finished it.
	const done = new Set(finished.map((f) => `${f.user_id}:${f.course_id}`));
	const completion = starts.length
		? Math.round(
				(starts.filter((s) => done.has(`${s.user_id}:${s.course_id}`)).length /
					starts.length) *
					100,
			)
		: null;

	const byDay = new Map(perDay.map((r) => [r.day, r.n]));
	const series = Array.from({ length: days }, (_, i) => {
		const day = new Date(now - (days - 1 - i) * DAY).toISOString().slice(0, 10);
		return { day, n: byDay.get(day) ?? 0 };
	});

	const langTotal = langs.reduce((s, l) => s + l.n, 0);

	return {
		days,
		learners: { value: active.n, total: total.n, change: pctChange(active.n, activeBefore.n) },
		videos: { value: watched.n, change: pctChange(watched.n, watchedBefore.n) },
		completion,
		questions: { value: questions.n },
		series,
		languages: langs.map((l) => ({
			locale: l.locale,
			pct: langTotal ? Math.round((l.n / langTotal) * 100) : 0,
		})),
		calls: {
			bookings: calls.bookings ?? 0,
			opened: calls.opened ?? 0,
			cancelled: calls.cancelled ?? 0,
			...primer,
		},
		topQuestions: top,
	};
}

interface CallStats {
	watchedAll: number;
	askedTutor: number;
}

/**
 * Of the calls booked since ?1: who watched every primer video, and who asked the tutor. The
 * conditions limit the calls and the questions to an editor's courses.
 */
const callStatsSql = (callsOnly = "", questionsOnly = "") => `
	WITH calls AS (
		SELECT user_id FROM share_links
		WHERE kind = 'personal' AND created_at >= ?1 AND user_id IS NOT NULL${callsOnly}
	), primer AS (
		SELECT id FROM lessons WHERE status = 'published'
		AND course_id = (SELECT json_extract(value, '$.courseId') FROM settings WHERE key = 'beforeCall')
	), watched AS (
		SELECT user_id, COUNT(*) AS n FROM progress
		WHERE completed_at IS NOT NULL AND lesson_id IN (SELECT id FROM primer) GROUP BY user_id
	)
	SELECT
		(SELECT COUNT(*) FROM calls JOIN watched ON watched.user_id = calls.user_id
		 WHERE watched.n >= (SELECT COUNT(*) FROM primer)) AS watchedAll,
		(SELECT COUNT(DISTINCT user_id) FROM tutor_questions
		 WHERE user_id IN (SELECT user_id FROM calls)${questionsOnly}) AS askedTutor`;

export async function callStats(db: Db, from: number): Promise<CallStats> {
	const [[stats]] = await readTogether<[CallStats[]]>(db, [callStatsSql(), from]);
	return stats;
}

export async function userEmail(db: Db, userId: string): Promise<string | null> {
	const row = await db
		.select({ email: users.email })
		.from(users)
		.where(eq(users.id, userId))
		.get();
	return row?.email ?? null;
}
