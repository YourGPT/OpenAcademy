/**
 * The events that send email: who gets it, in which language, and what the variables hold. Each
 * one is safe to call twice, since its key names the event. See server/services/emails.ts.
 */
import { and, asc, eq, isNotNull } from "drizzle-orm";
import {
	certificates,
	courses,
	courseTranslations,
	examAttempts,
	exams,
	lessons,
	lessonTranslations,
	progress,
	users,
} from "../../db/schema";
import type { Db } from "../db";
import { type AppEnv, siteOrigin } from "../env";
import { sha256Hex } from "../lib/crypto";
import { INACTIVE_DAYS } from "../lib/email-model";
import { getSetting } from "../lib/settings";
import { overview } from "./analytics";
import { pick } from "./catalog";
import { type EmailEvent, emailOn, notify, offeredLocale, pageUrl, queueEmails } from "./emails";
import { getSiteInfo, type SiteInfo } from "./site";

type User = Pick<typeof users.$inferSelect, "id" | "email" | "name" | "locale">;
const DAY = 86_400_000;

/** Runs an event's lookups without letting a failure reach the request that caused it. */
async function quietly<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
	try {
		return await run();
	} catch (error) {
		console.error(`[email] ${what}`, error);
	}
}

/** A course's titles, read once, for any language. */
async function courseText(db: Db, courseId: string) {
	const [course, titles] = await Promise.all([
		db.select().from(courses).where(eq(courses.id, courseId)).get(),
		db.select().from(courseTranslations).where(eq(courseTranslations.courseId, courseId)).all(),
	]);
	if (!course) return null;
	return {
		course,
		title: (locale: string) =>
			pick(titles, locale, course.originalLocale)?.title ?? course.slug,
	};
}

export async function courseTitle(db: Db, courseId: string, locale: string): Promise<string> {
	return (await courseText(db, courseId))?.title(locale) ?? "";
}

/** The language for an address on the team: theirs if they have an account. */
export async function teamLocale(db: Db, site: SiteInfo, email: string) {
	const user = await db
		.select({ locale: users.locale })
		.from(users)
		.where(eq(users.email, email.toLowerCase()))
		.get();
	return offeredLocale(site, user?.locale);
}

export function formatWhen(at: number | Date, locale: string, timeZone: string): string {
	return new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "long",
		year: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZone,
		timeZoneName: "short",
	}).format(at);
}

// --- Learners ------------------------------------------------------------------------------------

export const welcomeLearner = (env: AppEnv, db: Db, user: User) =>
	quietly("welcome", async () => {
		const site = await getSiteInfo(db);
		const locale = offeredLocale(site, user.locale);
		return notify(env, db, {
			kind: "welcome",
			key: `welcome:${user.id}`,
			to: user.email,
			userId: user.id,
			locale,
			vars: { name: user.name, link: pageUrl(siteOrigin(env), site, locale, "/") },
		});
	});

export const courseCompleted = (env: AppEnv, db: Db, userId: string, courseId: string) =>
	quietly("course-completed", async () => {
		const [user, text, exam, site] = await Promise.all([
			db.select().from(users).where(eq(users.id, userId)).get(),
			courseText(db, courseId),
			db
				.select({ id: exams.id })
				.from(exams)
				.where(and(eq(exams.courseId, courseId), eq(exams.enabled, true)))
				.get(),
			getSiteInfo(db),
		]);
		if (!user || !text) return;
		const locale = offeredLocale(site, user.locale);
		return notify(env, db, {
			kind: "course-completed",
			key: `course-completed:${userId}:${courseId}`,
			to: user.email,
			userId,
			locale,
			vars: {
				name: user.name,
				course: text.title(locale),
				link: pageUrl(
					siteOrigin(env),
					site,
					locale,
					exam ? `/courses/${text.course.slug}/exam` : "/my-learning",
				),
			},
		});
	});

/** The result of a submitted exam. */
export const examFinished = (env: AppEnv, db: Db, attemptId: string) =>
	quietly("exam result", async () => {
		const found = await db
			.select({ attempt: examAttempts, exam: exams, user: users })
			.from(examAttempts)
			.innerJoin(exams, eq(exams.id, examAttempts.examId))
			.innerJoin(users, eq(users.id, examAttempts.userId))
			.where(eq(examAttempts.id, attemptId))
			.get();
		const submittedAt = found?.attempt.submittedAt;
		if (!found || !submittedAt) return;
		const { attempt, exam, user } = found;
		const [site, text, academy] = await Promise.all([
			getSiteInfo(db),
			courseText(db, exam.courseId),
			getSetting(db, "academy"),
		]);
		if (!text) return;
		const locale = offeredLocale(site, user.locale, attempt.locale);
		const origin = siteOrigin(env);
		const base = {
			to: user.email,
			userId: user.id,
			locale,
			replyTo: academy.contactEmail,
		};
		const vars = {
			name: user.name,
			course: text.title(locale),
			score: attempt.score ?? 0,
			total: attempt.total ?? 0,
		};
		if (attempt.passed) {
			const cert = await db
				.select({ id: certificates.id })
				.from(certificates)
				.where(
					and(eq(certificates.userId, user.id), eq(certificates.courseId, exam.courseId)),
				)
				.get();
			if (!cert) return;
			return notify(env, db, {
				...base,
				kind: "exam-passed",
				key: `exam-passed:${attempt.id}`,
				vars: {
					...vars,
					certificateId: cert.id,
					link: pageUrl(origin, site, locale, `/certificates/${cert.id}`),
				},
			});
		}
		const used = await db
			.select({ id: examAttempts.id })
			.from(examAttempts)
			.where(and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, user.id)))
			.all();
		const triesLeft = Math.max(0, exam.maxAttempts - used.length);
		return notify(env, db, {
			...base,
			kind: "exam-failed",
			key: `exam-failed:${attempt.id}`,
			vars: {
				...vars,
				passMark: exam.passMark,
				triesLeft,
				// Empty when they can try at once, or not at all: the line is left out.
				retryAt:
					triesLeft && exam.cooldownHours
						? formatWhen(
								submittedAt.getTime() + exam.cooldownHours * 3600_000,
								locale,
								academy.timeZone,
							)
						: "",
				link: pageUrl(origin, site, locale, `/courses/${text.course.slug}`),
			},
		});
	});

// --- Course news (opted-in learners) -------------------------------------------------------------

/** Learners per pass; the job queues itself again for the rest. */
const NEW_VIDEO_BATCH = 500;

/** Queues the "new video" job when a lesson is published for the first time. */
export async function announceVideo(env: AppEnv, lessonId: string): Promise<void> {
	await env.JOBS.send({
		kind: "email-new-video",
		runId: crypto.randomUUID(),
		queuedAt: Date.now(),
		lessonId,
	}).catch((error) => console.error("[email] new video", error));
}

/** Emails everyone who started the course. Safe to run again: each learner has one key per video. */
export async function emailNewVideo(env: AppEnv, db: Db, lessonId: string): Promise<string> {
	if (!(await emailOn(db, "new-video"))) return "The new video email is off.";
	const lesson = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
	if (lesson?.status !== "published") return "The video isn't published.";
	const [text, titles, site] = await Promise.all([
		courseText(db, lesson.courseId),
		db.select().from(lessonTranslations).where(eq(lessonTranslations.lessonId, lessonId)).all(),
		getSiteInfo(db),
	]);
	if (!text || text.course.visibility === "hidden") return "The course is hidden.";
	const people = await db.$client
		.prepare(
			`SELECT u.id, u.email, u.name, u.locale FROM users u
			 WHERE u.news_opt_in = 1 AND u.role IS NULL
			   AND EXISTS (SELECT 1 FROM progress p JOIN lessons l ON l.id = p.lesson_id WHERE p.user_id = u.id AND l.course_id = ?1)
			   AND NOT EXISTS (SELECT 1 FROM email_sends s WHERE s.dedupe_key = 'new-video:' || ?2 || ':' || u.id)
			 ORDER BY u.id LIMIT ${NEW_VIDEO_BATCH}`,
		)
		.bind(lesson.courseId, lessonId)
		.all<User>();
	const origin = siteOrigin(env);
	const added = await queueEmails(
		env,
		db,
		people.results.map((u): EmailEvent => {
			const locale = offeredLocale(site, u.locale);
			const t = pick(titles, locale, lesson.originalLocale);
			return {
				kind: "new-video",
				key: `new-video:${lessonId}:${u.id}`,
				to: u.email,
				userId: u.id,
				locale,
				vars: {
					name: u.name,
					course: text.title(locale),
					video: t?.title ?? lesson.slug,
					description: (t?.description ?? "").slice(0, 600),
					link: pageUrl(
						origin,
						site,
						locale,
						`/courses/${text.course.slug}/${lesson.slug}`,
					),
				},
			};
		}),
	);
	// `added` guards against a loop on addresses that can't be emailed.
	if (people.results.length === NEW_VIDEO_BATCH && added) await announceVideo(env, lessonId);
	return `Queued ${added} emails about the new video.`;
}

/** Hourly: learners who stopped partway. Once per break, in the week after it gets long enough. */
export async function emailInactive(env: AppEnv, db: Db, now = Date.now()): Promise<string> {
	if (!(await emailOn(db, "inactivity"))) return "The inactivity reminder is off.";
	const days = (await getSetting(db, "emails.options")).inactiveDays || INACTIVE_DAYS.default;
	// The latest course each has started, still open to learners, with a video left to watch.
	const due = await db.$client
		.prepare(
			`SELECT u.id, u.email, u.name, u.locale, u.last_active_at AS active,
			   (SELECT l.course_id FROM progress p JOIN lessons l ON l.id = p.lesson_id JOIN courses c ON c.id = l.course_id
			    WHERE p.user_id = u.id AND c.visibility != 'hidden'
			      AND EXISTS (SELECT 1 FROM lessons x LEFT JOIN progress y ON y.lesson_id = x.id AND y.user_id = u.id
			                  WHERE x.course_id = l.course_id AND x.status = 'published' AND y.completed_at IS NULL)
			    ORDER BY p.updated_at DESC LIMIT 1) AS course_id
			 FROM users u
			 WHERE u.role IS NULL AND u.news_opt_in = 1 AND u.last_active_at <= ?1 AND u.last_active_at > ?2
			   AND course_id IS NOT NULL
			   AND NOT EXISTS (SELECT 1 FROM email_sends s WHERE s.dedupe_key = 'inactivity:' || u.id || ':' || u.last_active_at)
			 LIMIT 200`,
		)
		.bind(now - days * DAY, now - (days + 7) * DAY)
		.all<User & { active: number; course_id: string }>();
	if (!due.results.length) return "Nobody is due a reminder.";
	const site = await getSiteInfo(db);
	const texts = new Map<string, Awaited<ReturnType<typeof courseText>>>();
	const events: EmailEvent[] = [];
	for (const u of due.results) {
		if (!texts.has(u.course_id)) texts.set(u.course_id, await courseText(db, u.course_id));
		const text = texts.get(u.course_id);
		if (!text) continue;
		const next = await nextLesson(db, u.id, u.course_id, text.course.newestFirst);
		if (!next) continue;
		const locale = offeredLocale(site, u.locale);
		const titles = await db
			.select()
			.from(lessonTranslations)
			.where(eq(lessonTranslations.lessonId, next.id))
			.all();
		events.push({
			kind: "inactivity",
			key: `inactivity:${u.id}:${u.active}`,
			to: u.email,
			userId: u.id,
			locale,
			vars: {
				name: u.name,
				course: text.title(locale),
				video: pick(titles, locale, next.originalLocale)?.title ?? next.slug,
				link: pageUrl(
					siteOrigin(env),
					site,
					locale,
					`/courses/${text.course.slug}/${next.slug}`,
				),
			},
		});
	}
	return `Queued ${await queueEmails(env, db, events)} inactivity reminders.`;
}

/** The first published video they haven't finished, in the course's order. */
async function nextLesson(db: Db, userId: string, courseId: string, newestFirst: boolean) {
	const [list, done] = await Promise.all([
		db
			.select()
			.from(lessons)
			.where(and(eq(lessons.courseId, courseId), eq(lessons.status, "published")))
			.orderBy(asc(lessons.position))
			.all(),
		db
			.select({ id: progress.lessonId })
			.from(progress)
			.innerJoin(lessons, eq(lessons.id, progress.lessonId))
			.where(
				and(
					eq(progress.userId, userId),
					eq(lessons.courseId, courseId),
					isNotNull(progress.completedAt),
				),
			)
			.all(),
	]);
	const finished = new Set(done.map((d) => d.id));
	return (newestFirst ? list.reverse() : list).find((l) => !finished.has(l.id));
}

// --- The team ------------------------------------------------------------------------------------

/** Emails about running the academy go to its contact email (Settings › General). */
async function teamNotice(
	env: AppEnv,
	db: Db,
	event: Pick<EmailEvent, "kind" | "key" | "vars">,
	courseId?: string | null,
) {
	const to = (await getSetting(db, "academy")).contactEmail;
	if (!to) return;
	const site = await getSiteInfo(db);
	const locale = await teamLocale(db, site, to);
	return notify(env, db, {
		...event,
		to,
		locale,
		vars: {
			...event.vars,
			course: courseId ? await courseTitle(db, courseId, locale) : "",
		},
	});
}

export const uploadReady = (
	env: AppEnv,
	db: Db,
	upload: { id: string; folder: string; courseId: string | null },
) =>
	quietly("upload-ready", () =>
		teamNotice(
			env,
			db,
			{
				kind: "upload-ready",
				key: `upload-ready:${upload.id}`,
				vars: {
					folder: upload.folder || "—",
					link: `${siteOrigin(env)}/admin/uploads/${upload.id}`,
				},
			},
			upload.courseId,
		),
	);

/** One email a day for the same folder and problems, however often it's tried. */
export const uploadRejected = (
	env: AppEnv,
	db: Db,
	upload: { folder: string; courseId: string | null; problems: string[] },
) =>
	quietly("upload-missing", async () => {
		const problems = upload.problems.join("\n").slice(0, 2000);
		const day = new Date().toISOString().slice(0, 10);
		const id = await sha256Hex(`${upload.courseId}:${upload.folder}:${problems}`);
		return teamNotice(
			env,
			db,
			{
				kind: "upload-missing",
				key: `upload-missing:${id.slice(0, 24)}:${day}`,
				vars: {
					folder: upload.folder || "—",
					problems,
					link: `${siteOrigin(env)}/admin/upload`,
				},
			},
			upload.courseId,
		);
	});

/** The date, weekday and hour on the clock in `timeZone`. */
export function localClock(now: number, timeZone: string) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			hourCycle: "h23",
			weekday: "short",
		})
			.formatToParts(now)
			.map((p) => [p.type, p.value]),
	);
	return {
		date: `${parts.year}-${parts.month}-${parts.day}`,
		weekday: parts.weekday,
		hour: Number(parts.hour),
	};
}

/** Hourly, but it only acts on Mondays from 8:00, and once. */
export async function weeklySummary(env: AppEnv, db: Db, now = Date.now()): Promise<string> {
	if (!(await emailOn(db, "weekly-summary"))) return "The weekly summary is off.";
	const { timeZone, contactEmail } = await getSetting(db, "academy");
	const clock = localClock(now, timeZone);
	if (clock.weekday !== "Mon" || clock.hour < 8) return "It isn't Monday morning.";
	if (!contactEmail) return "There's no contact email to send it to.";
	const locale = await teamLocale(db, await getSiteInfo(db), contactEmail);
	const stats = await overview(db, 7, null, now);
	const status = await teamNotice(env, db, {
		kind: "weekly-summary",
		key: `weekly-summary:${clock.date}`,
		vars: {
			period: new Intl.DateTimeFormat(locale, {
				day: "numeric",
				month: "long",
				timeZone,
			}).formatRange(now - 7 * DAY, now),
			learners: stats.learners.value,
			videos: stats.videos.value,
			questions: stats.questions.value,
			topQuestions: stats.topQuestions.map((q) => `${q.question} (${q.n})`).join("\n"),
			link: `${siteOrigin(env)}/admin`,
		},
	});
	return status === "queued" ? "Queued the weekly summary." : "Already sent this week.";
}
