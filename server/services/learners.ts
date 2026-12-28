/**
 * Learners as the admin sees them: where they came from, what they watched, passed and asked.
 * `learnerFacts` reads everyone in a few queries; the Learners page and audience rules use it.
 */
import type { MeetingInfo } from "../../db/schema";
import { type Db, readTogether } from "../db";

export type Source = "website" | "call" | "invite" | "link";

export interface CourseFacts {
	done: number;
	total: number;
	pct: number;
	/** Seconds watched in this course. */
	watchedSec: number;
	lastAt: number | null;
	/** When the last lesson was finished, if every lesson is. */
	finishedAt: number | null;
}

export interface LearnerFacts {
	id: string;
	email: string;
	name: string | null;
	locale: string;
	/** The language they last watched in, else their account language. */
	watchLocale: string;
	source: Source;
	sourceLinkId: string | null;
	newsOptIn: boolean;
	createdAt: number;
	signedIn: boolean;
	/** These two are about the whole academy, so they're null when only some courses are read. */
	lastSignInAt: number | null;
	lastActiveAt: number | null;
	lastWatchedAt: number | null;
	minutesWatched: number;
	videosWatched: number;
	courses: Record<string, CourseFacts>;
	passed: string[];
	/** Valid certificates, by course. */
	certificates: { id: string; courseId: string }[];
	questions: number;
	booking: {
		linkId: string;
		slug: string;
		meetingAt: number | null;
		meeting: MeetingInfo | null;
		openedAt: number | null;
		cancelledAt: number | null;
	} | null;
}

const ms = (v: unknown): number | null => (typeof v === "number" && v > 0 ? v : null);

/**
 * SQL: whether `column` is one of an editor's courses. The list is bound as JSON, so it's one value
 * however many courses there are.
 */
export const inCourses = (column: string, list = "?") =>
	`${column} IN (SELECT value FROM json_each(${list}))`;

/** SQL: the lessons of an editor's courses. */
export const lessonsInCourses = (list = "?") =>
	`(SELECT id FROM lessons WHERE ${inCourses("course_id", list)})`;

/**
 * SQL: whether booked calls belong to an editor's courses. A call isn't tied to a course itself: it
 * goes with the course on the "Before your call" page.
 */
export const callsInCourses = (list = "?") =>
	`EXISTS (SELECT 1 FROM settings WHERE key = 'beforeCall' AND ${inCourses("json_extract(value, '$.courseId')", list)})`;

/**
 * SQL: who watched, took an exam in, got a certificate in, asked about or booked a call that starts
 * with an editor's courses.
 */
export const learnersOfCourses = (list = "?") => `(
	WITH mine AS (SELECT value AS id FROM json_each(${list}))
	SELECT p.user_id FROM progress p JOIN lessons l ON l.id = p.lesson_id WHERE l.course_id IN (SELECT id FROM mine)
	UNION SELECT a.user_id FROM exam_attempts a JOIN exams e ON e.id = a.exam_id WHERE e.course_id IN (SELECT id FROM mine)
	UNION SELECT user_id FROM certificates WHERE course_id IN (SELECT id FROM mine)
	UNION SELECT q.user_id FROM tutor_questions q JOIN lessons l ON l.id = q.lesson_id
		WHERE q.user_id IS NOT NULL AND l.course_id IN (SELECT id FROM mine)
	UNION SELECT s.user_id FROM share_links s
		WHERE s.kind = 'personal' AND s.user_id IS NOT NULL AND EXISTS (
			SELECT 1 FROM settings WHERE key = 'beforeCall'
			AND json_extract(value, '$.courseId') IN (SELECT id FROM mine)))`;

/**
 * Every learner (or the ones in `userIds`) with what they've done. With a `scope`, only the
 * learners of those courses, and only what they did in them.
 */
export async function learnerFacts(
	db: Db,
	opts: { userIds?: string[]; scope?: string[] | null } = {},
): Promise<LearnerFacts[]> {
	const filter = opts.userIds?.length
		? ` AND id IN (${opts.userIds.map(() => "?").join(",")})`
		: "";
	const list = opts.scope ? [JSON.stringify(opts.scope)] : [];
	/** Adds a condition for the editor's courses, or nothing when there's no limit. */
	const only = (condition: string, word = "AND") => (opts.scope ? ` ${word} ${condition}` : "");
	// Read together, so a list of learners costs one trip to the database.
	const [users, totals, ...rest] = await readTogether<
		[
			{
				id: string;
				email: string;
				name: string | null;
				locale: string;
				source: Source;
				source_link_id: string | null;
				news_opt_in: number;
				created_at: number;
				last_sign_in_at: number | null;
				last_active_at: number | null;
			}[],
			{ course_id: string; n: number }[],
			{
				user_id: string;
				course_id: string;
				done: number;
				watched: number;
				last_at: number;
				last_done: number | null;
			}[],
			{ user_id: string; locale: string; at: number }[],
			{ user_id: string; course_id: string }[],
			{
				user_id: string;
				course_id: string;
				id: string;
				revoked_at: number | null;
				expires_at: number | null;
			}[],
			{ user_id: string; n: number }[],
			{
				user_id: string;
				id: string;
				slug: string;
				meeting_at: number | null;
				meeting: string | null;
				opened_at: number | null;
				cancelled_at: number | null;
				created_at: number;
			}[],
		]
	>(
		db,
		[
			`SELECT id, email, name, locale, source, source_link_id, news_opt_in, created_at, last_sign_in_at, last_active_at
			 FROM users WHERE role IS NULL${filter}${only(`id IN ${learnersOfCourses()}`)}`,
			...(opts.userIds ?? []),
			...list,
		],
		[
			"SELECT course_id, COUNT(*) AS n FROM lessons WHERE status = 'published' GROUP BY course_id",
		],
		[
			`SELECT p.user_id AS user_id, l.course_id AS course_id,
			 SUM(CASE WHEN p.completed_at IS NOT NULL AND l.status = 'published' THEN 1 ELSE 0 END) AS done,
			 SUM(p.watched_sec) AS watched, MAX(p.updated_at) AS last_at, MAX(p.completed_at) AS last_done
			 FROM progress p JOIN lessons l ON l.id = p.lesson_id${only(inCourses("l.course_id"), "WHERE")} GROUP BY p.user_id, l.course_id`,
			...list,
		],
		[
			`SELECT user_id, locale, MAX(updated_at) AS at FROM progress WHERE locale IS NOT NULL${only(`lesson_id IN ${lessonsInCourses()}`)} GROUP BY user_id, locale`,
			...list,
		],
		[
			`SELECT DISTINCT a.user_id AS user_id, e.course_id AS course_id FROM exam_attempts a JOIN exams e ON e.id = a.exam_id WHERE a.passed = 1${only(inCourses("e.course_id"))}`,
			...list,
		],
		[
			`SELECT user_id, course_id, id, revoked_at, expires_at FROM certificates${only(inCourses("course_id"), "WHERE")}`,
			...list,
		],
		[
			`SELECT user_id, COUNT(*) AS n FROM tutor_questions WHERE user_id IS NOT NULL${only(`lesson_id IN ${lessonsInCourses()}`)} GROUP BY user_id`,
			...list,
		],
		[
			`SELECT user_id, id, slug, meeting_at, meeting, opened_at, cancelled_at, created_at FROM share_links WHERE kind = 'personal' AND user_id IS NOT NULL${only(callsInCourses())} ORDER BY created_at`,
			...list,
		],
	);
	if (!users.length) return [];
	const ids = new Set(users.map((u) => u.id));
	const theirs = <T extends { user_id: string }>(rows: T[]) =>
		rows.filter((r) => ids.has(r.user_id));
	const perCourse = theirs(rest[0]);
	const locales = theirs(rest[1]);
	const passes = theirs(rest[2]);
	const certs = theirs(rest[3]);
	const questions = theirs(rest[4]);
	const bookings = theirs(rest[5]);
	const total = new Map(totals.map((t) => [t.course_id, t.n]));
	const now = Date.now();
	const facts = new Map<string, LearnerFacts>();
	for (const u of users) {
		facts.set(u.id, {
			id: u.id,
			email: u.email,
			name: u.name,
			locale: u.locale,
			watchLocale: u.locale,
			source: u.source,
			sourceLinkId: u.source_link_id,
			newsOptIn: !!u.news_opt_in,
			createdAt: u.created_at,
			signedIn: !!u.last_sign_in_at,
			lastSignInAt: opts.scope ? null : ms(u.last_sign_in_at),
			lastActiveAt: opts.scope ? null : ms(u.last_active_at),
			lastWatchedAt: null,
			minutesWatched: 0,
			videosWatched: 0,
			courses: {},
			passed: [],
			certificates: [],
			questions: 0,
			booking: null,
		});
	}
	for (const r of perCourse) {
		const f = facts.get(r.user_id)!;
		const t = total.get(r.course_id) ?? 0;
		const done = Math.min(r.done, t);
		f.courses[r.course_id] = {
			done,
			total: t,
			pct: t ? Math.round((done / t) * 100) : 0,
			watchedSec: r.watched,
			lastAt: ms(r.last_at),
			finishedAt: t && done >= t ? ms(r.last_done) : null,
		};
		f.minutesWatched += r.watched / 60;
		f.videosWatched += r.done;
		f.lastWatchedAt = Math.max(f.lastWatchedAt ?? 0, r.last_at ?? 0) || null;
	}
	const latest = new Map<string, { locale: string; at: number }>();
	for (const r of locales) {
		const cur = latest.get(r.user_id);
		if (!cur || r.at > cur.at) latest.set(r.user_id, { locale: r.locale, at: r.at });
	}
	for (const [id, l] of latest) facts.get(id)!.watchLocale = l.locale;
	for (const r of passes) facts.get(r.user_id)!.passed.push(r.course_id);
	for (const r of certs) {
		if (r.revoked_at || (r.expires_at && r.expires_at <= now)) continue;
		facts.get(r.user_id)!.certificates.push({ id: r.id, courseId: r.course_id });
	}
	for (const r of questions) facts.get(r.user_id)!.questions = r.n;
	for (const r of bookings) {
		facts.get(r.user_id)!.booking = {
			linkId: r.id,
			slug: r.slug,
			meetingAt: ms(r.meeting_at),
			meeting: r.meeting ? (JSON.parse(r.meeting) as MeetingInfo) : null,
			openedAt: ms(r.opened_at),
			cancelledAt: ms(r.cancelled_at),
		};
	}
	for (const f of facts.values()) f.minutesWatched = Math.round(f.minutesWatched);
	return [...facts.values()];
}

/** The course they were in most recently, for the Learners table. */
export function currentCourse(f: LearnerFacts): { courseId: string; pct: number } | null {
	let best: { courseId: string; pct: number; at: number } | null = null;
	for (const [courseId, c] of Object.entries(f.courses)) {
		const at = c.lastAt ?? 0;
		if (!best || at > best.at) best = { courseId, pct: c.pct, at };
	}
	return best ? { courseId: best.courseId, pct: best.pct } : null;
}

export function lastActive(f: LearnerFacts): number | null {
	return Math.max(f.lastActiveAt ?? 0, f.lastWatchedAt ?? 0, f.lastSignInAt ?? 0) || null;
}

export interface CourseLearner {
	id: string;
	email: string;
	name: string | null;
	/** The language they last watched this course in. */
	locale: string | null;
	done: number;
	total: number;
	pct: number;
	watchedSec: number;
	lastAt: number | null;
	passed: boolean;
	certificateId: string | null;
}

/** Who watched a course, how far they got and in which language, most recent first. */
export async function courseLearners(
	db: Db,
	courseId: string,
	limit = 200,
): Promise<{ rows: CourseLearner[]; count: number }> {
	const run = async <T>(q: string, ...args: unknown[]) =>
		(
			await db.$client
				.prepare(q)
				.bind(...args)
				.all<T>()
		).results ?? [];
	const [total, rows, count, locales, passes, certs] = await Promise.all([
		run<{ n: number }>(
			"SELECT COUNT(*) AS n FROM lessons WHERE course_id = ? AND status = 'published'",
			courseId,
		),
		run<{
			user_id: string;
			email: string;
			name: string | null;
			done: number;
			watched: number;
			last_at: number | null;
		}>(
			`SELECT p.user_id AS user_id, u.email AS email, u.name AS name,
			 SUM(CASE WHEN p.completed_at IS NOT NULL AND l.status = 'published' THEN 1 ELSE 0 END) AS done,
			 SUM(p.watched_sec) AS watched, MAX(p.updated_at) AS last_at
			 FROM progress p JOIN lessons l ON l.id = p.lesson_id JOIN users u ON u.id = p.user_id
			 WHERE l.course_id = ? AND u.role IS NULL
			 GROUP BY p.user_id ORDER BY last_at DESC LIMIT ?`,
			courseId,
			limit,
		),
		run<{ n: number }>(
			`SELECT COUNT(DISTINCT p.user_id) AS n FROM progress p JOIN lessons l ON l.id = p.lesson_id
			 JOIN users u ON u.id = p.user_id WHERE l.course_id = ? AND u.role IS NULL`,
			courseId,
		),
		run<{ user_id: string; locale: string; at: number }>(
			`SELECT p.user_id AS user_id, p.locale AS locale, MAX(p.updated_at) AS at
			 FROM progress p JOIN lessons l ON l.id = p.lesson_id
			 WHERE l.course_id = ? AND p.locale IS NOT NULL GROUP BY p.user_id, p.locale`,
			courseId,
		),
		run<{ user_id: string }>(
			`SELECT DISTINCT a.user_id AS user_id FROM exam_attempts a JOIN exams e ON e.id = a.exam_id
			 WHERE e.course_id = ? AND a.passed = 1`,
			courseId,
		),
		run<{ user_id: string; id: string; expires_at: number | null }>(
			"SELECT user_id, id, expires_at FROM certificates WHERE course_id = ? AND revoked_at IS NULL",
			courseId,
		),
	]);
	const t = total[0]?.n ?? 0;
	const latest = new Map<string, { locale: string; at: number }>();
	for (const r of locales) {
		const cur = latest.get(r.user_id);
		if (!cur || r.at > cur.at) latest.set(r.user_id, { locale: r.locale, at: r.at });
	}
	const passed = new Set(passes.map((p) => p.user_id));
	const now = Date.now();
	const cert = new Map(
		certs.filter((c) => !c.expires_at || c.expires_at > now).map((c) => [c.user_id, c.id]),
	);
	return {
		count: count[0]?.n ?? 0,
		rows: rows.map((r) => {
			const done = Math.min(r.done, t);
			return {
				id: r.user_id,
				email: r.email,
				name: r.name,
				locale: latest.get(r.user_id)?.locale ?? null,
				done,
				total: t,
				pct: t ? Math.round((done / t) * 100) : 0,
				watchedSec: Math.round(r.watched ?? 0),
				lastAt: ms(r.last_at),
				passed: passed.has(r.user_id),
				certificateId: cert.get(r.user_id) ?? null,
			};
		}),
	};
}
