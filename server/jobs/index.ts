/**
 * Background work. The hourly Cron Trigger puts one message per job on the JOBS queue, and this
 * same Worker processes them. A message that fails 3 times moves to the dead-letter queue.
 */
import { eq } from "drizzle-orm";
import { jobRuns } from "../../db/schema";
import { type Db, getDb } from "../db";
import { type AppEnv, siteOrigin } from "../env";
import { pruneCodes } from "../lib/codes";
import { pruneRateLimits } from "../lib/rate-limit";
import { getSetting } from "../lib/settings";
import { connectedAudiences, sendAudience } from "../services/audiences";
import { syncLessonCaptions } from "../services/caption-sync";
import { makeCaptions } from "../services/captions";
import { courseTitle, emailInactive, emailNewVideo, weeklySummary } from "../services/email-events";
import {
	deliver,
	emailOn,
	offeredLocale,
	pageUrl,
	queueEmails,
	sweepEmails,
} from "../services/emails";
import { forwardEvents } from "../services/events-forward";
import { getSiteInfo } from "../services/site";
import {
	checkStreamCopy,
	deleteStreamCopy,
	startStreamCopy,
	syncStreamCopies,
} from "../services/video-delivery";

/** Jobs the hourly cron queues. */
export const JOB_KINDS = [
	"cleanup",
	"analytics-rollup",
	"audience-sends",
	"events-forward",
	"exam-reminders",
	"caption-sync",
	"stream-sync",
	"email-inactivity",
	"weekly-summary",
	"email-sweep",
] as const;
/**
 * Plus jobs queued by other jobs or by the admin: one audience's send, and copying a lesson's
 * video to Cloudflare Stream (copy, check until ready, delete), one email, a new video's emails,
 * and captions for a video uploaded without them.
 */
export type JobKind =
	| (typeof JOB_KINDS)[number]
	| "audience-send"
	| "stream-copy"
	| "stream-check"
	| "stream-delete"
	| "email-send"
	| "email-new-video"
	| "captions-make";

export interface JobMessage {
	kind: JobKind;
	runId: string;
	queuedAt: number;
	/** For email-send: the row in email_sends. */
	emailId?: string;
	/** For email-new-video, and caption-sync: one lesson. Without it, every lesson that isn't synced yet. */
	lessonId?: string;
	/** For captions-make. */
	uploadId?: string;
	/** For audience-send. */
	audienceId?: string;
	/** For stream-copy: the academy's address, where Stream fetches the video. */
	origin?: string;
	/** For stream-check (the copy it's about) and stream-delete. */
	streamUid?: string;
	/** For stream-delete: the Stream account the video is in. */
	accountId?: string;
	/** For stream-check: checks so far. */
	checks?: number;
	/** Filled in by the consumer: 1 on the first try. */
	attempts?: number;
}

/** Queues one audience's send now (the hourly job does this for every connected audience). */
export async function queueAudienceSend(env: AppEnv, db: Db, audienceId: string): Promise<string> {
	const runId = crypto.randomUUID();
	await db.insert(jobRuns).values({ id: runId, kind: "audience-send", status: "queued" });
	await env.JOBS.send({
		kind: "audience-send",
		runId,
		queuedAt: Date.now(),
		audienceId,
	} satisfies JobMessage);
	return runId;
}

const DAY = 24 * 60 * 60 * 1000;

const handlers: Record<
	JobKind,
	(env: AppEnv, db: Db, msg: Partial<JobMessage>) => Promise<string>
> = {
	/** Expired codes, rate-limit windows and old sessions; raw events after 90 days. */
	async cleanup(_env, db) {
		await pruneCodes(db);
		await pruneRateLimits(db);
		const now = Date.now();
		await db.$client
			.prepare("DELETE FROM sessions WHERE expires_at <= ?1 OR revoked_at <= ?2")
			.bind(now - DAY, now - 7 * DAY)
			.run();
		await db.$client
			.prepare("DELETE FROM events WHERE created_at <= ?1")
			.bind(now - 90 * DAY)
			.run();
		await db.$client
			.prepare("DELETE FROM job_runs WHERE started_at <= ?1")
			.bind(now - 30 * DAY)
			.run();
		return "Removed expired codes, sessions and old events.";
	},

	/** Rolls yesterday's raw events into daily_stats. Safe to run every hour. */
	async "analytics-rollup"(_env, db) {
		const day = new Date(Date.now() - DAY).toISOString().slice(0, 10);
		const start = Date.parse(`${day}T00:00:00Z`);
		const end = start + DAY;
		await db.$client
			.prepare(
				`INSERT INTO daily_stats (day, metric, dimension, value)
				 SELECT ?1, type, COALESCE(locale, ''), COUNT(*) FROM events
				 WHERE created_at >= ?2 AND created_at < ?3 GROUP BY type, locale
				 ON CONFLICT(day, metric, dimension) DO UPDATE SET value = excluded.value`,
			)
			.bind(day, start, end)
			.run();
		return `Rolled up events for ${day}.`;
	},

	// The next three get their work in later milestones; until then there is nothing to send.
	/** Queues one send per connected audience; each one retries on its own. */
	async "audience-sends"(env, db) {
		const list = await connectedAudiences(db);
		if (!list.length) return "No audiences are connected to a tool.";
		const queuedAt = Date.now();
		const messages = list.map((a) => ({
			body: {
				kind: "audience-send",
				runId: crypto.randomUUID(),
				queuedAt,
				audienceId: a.id,
			} satisfies JobMessage,
		}));
		await db.insert(jobRuns).values(
			messages.map((m) => ({
				id: m.body.runId,
				kind: "audience-send",
				status: "queued" as const,
			})),
		);
		await env.JOBS.sendBatch(messages);
		return `Queued ${list.length} audience send${list.length === 1 ? "" : "s"}.`;
	},
	/** One audience to its webhook. A failure throws, so the queue retries it. */
	async "audience-send"(env, db, msg) {
		if (!msg.audienceId) return "No audience.";
		const result = await sendAudience(env, db, msg.audienceId, msg.attempts ?? 1);
		if (result.error) return `Skipped: ${result.error}.`;
		return `Sent ${result.count} people (${result.added} joined, ${result.removed} left).`;
	},
	/** Learner events since the last run, to the events webhook. */
	async "events-forward"(env, db) {
		return forwardEvents(env, db);
	},
	/** "You can take the exam again", once the wait is over, to learners who get course emails. */
	async "exam-reminders"(env, db) {
		if (!(await emailOn(db, "exam-retry"))) return "The exam reminder is off.";
		const now = Date.now();
		const due = await db.$client
			.prepare(
				`SELECT a.id, a.locale, u.id AS user_id, u.name, u.email, u.locale AS user_locale, c.slug, c.id AS course_id
				 FROM exam_attempts a
				 JOIN exams e ON e.id = a.exam_id AND e.enabled = 1
				 JOIN users u ON u.id = a.user_id AND u.news_opt_in = 1
				 JOIN courses c ON c.id = e.course_id
				 WHERE a.submitted_at IS NOT NULL AND a.passed = 0 AND a.reminded_at IS NULL
				   AND a.submitted_at + e.cooldown_hours * 3600000 <= ?1
				   AND a.submitted_at + e.cooldown_hours * 3600000 > ?2
				   AND NOT EXISTS (SELECT 1 FROM exam_attempts b WHERE b.exam_id = a.exam_id AND b.user_id = a.user_id AND b.started_at > a.started_at)
				   AND (SELECT count(*) FROM exam_attempts b WHERE b.exam_id = a.exam_id AND b.user_id = a.user_id) < e.max_attempts
				   AND NOT EXISTS (SELECT 1 FROM certificates x WHERE x.user_id = a.user_id AND x.course_id = e.course_id)
				 LIMIT 50`,
			)
			.bind(now, now - 7 * DAY)
			.all<{
				id: string;
				locale: string;
				user_id: string;
				name: string | null;
				email: string;
				user_locale: string;
				slug: string;
				course_id: string;
			}>();
		const rows = due.results ?? [];
		if (!rows.length) return "No exam reminders due.";
		const site = await getSiteInfo(db);
		for (const r of rows) {
			const locale = offeredLocale(site, r.user_locale, r.locale);
			await queueEmails(env, db, [
				{
					kind: "exam-retry",
					key: `exam-retry:${r.id}`,
					to: r.email,
					userId: r.user_id,
					locale,
					vars: {
						name: r.name,
						course: await courseTitle(db, r.course_id, locale),
						link: pageUrl(siteOrigin(env), site, locale, `/courses/${r.slug}/exam`),
					},
				},
			]);
			await db.$client
				.prepare("UPDATE exam_attempts SET reminded_at = ?1 WHERE id = ?2")
				.bind(now, r.id)
				.run();
		}
		return `Queued ${rows.length} exam reminders.`;
	},
	/** One email. A failure throws, so the queue retries only this one. */
	async "email-send"(env, db, msg) {
		const status = msg.emailId ? await deliver(env, db, msg.emailId) : null;
		if (status === "queued") throw new Error("The email wasn't sent. Trying again.");
		return status ?? "Already handled.";
	},
	async "email-new-video"(env, db, msg) {
		return msg.lessonId ? emailNewVideo(env, db, msg.lessonId) : "No video.";
	},
	async "email-inactivity"(env, db) {
		return emailInactive(env, db);
	},
	async "weekly-summary"(env, db) {
		return weeklySummary(env, db);
	},
	async "email-sweep"(env, db) {
		return sweepEmails(env, db);
	},
	/** Writes down what's said in a video. Queues itself again until the whole video is done. */
	async "captions-make"(env, db, msg) {
		return msg.uploadId
			? makeCaptions(env, db, msg.uploadId, msg.attempts)
			: "No video to make captions for.";
	},
	/** Copies a lesson's MP4 from R2 to Stream (Stream fetches a signed link). */
	async "stream-copy"(env, db, msg) {
		return startStreamCopy(env, db, {
			lessonId: msg.lessonId,
			origin: msg.origin ?? siteOrigin(env),
			// A retry keeps the run ID, so it carries on with the copy it claimed.
			runId: msg.runId ?? crypto.randomUUID(),
		});
	},
	/** Is this copy ready yet? Queues itself again, later, until it is. */
	async "stream-check"(env, db, msg) {
		return checkStreamCopy(env, db, {
			lessonId: msg.lessonId,
			streamUid: msg.streamUid,
			checks: msg.checks,
		});
	},
	async "stream-delete"(env, db, msg) {
		return deleteStreamCopy(env, db, { streamUid: msg.streamUid, accountId: msg.accountId });
	},
	/** Hourly: follows copies, releases dead claims, and finds videos deleted on Stream. */
	async "stream-sync"(env, db) {
		return syncStreamCopies(env, db);
	},
	async "caption-sync"(env, db, msg) {
		if (!env.YOURGPT_API_KEY) return "YOURGPT_API_KEY isn't set, so captions aren't synced.";
		const tutor = await getSetting(db, "tutor");
		if (!tutor.syncCaptions || !tutor.projectUid)
			return "Caption sync is off or has no project UID.";
		if (msg.lessonId) {
			const n = await syncLessonCaptions(env, db, msg.lessonId);
			return `Synced ${n} caption files.`;
		}
		// Hourly: published lessons with captions that were never synced or failed.
		const pending = await db.$client
			.prepare(
				`SELECT DISTINCT m.lesson_id AS id FROM lesson_media m
				 JOIN lessons l ON l.id = m.lesson_id AND l.status = 'published'
				 LEFT JOIN caption_syncs s ON s.lesson_id = m.lesson_id AND s.locale = m.locale
				 WHERE m.kind = 'captions' AND (s.status IS NULL OR s.status != 'synced') LIMIT 20`,
			)
			.all<{ id: string }>();
		let total = 0;
		for (const row of pending.results) total += await syncLessonCaptions(env, db, row.id);
		return pending.results.length
			? `Synced ${total} caption files.`
			: "No captions waiting to sync.";
	},
};

/** Cron: queue one message per job. */
export async function scheduled(
	_controller: ScheduledController,
	env: AppEnv,
	_ctx: ExecutionContext,
): Promise<void> {
	const db = getDb(env.DB);
	const queuedAt = Date.now();
	const messages: { body: JobMessage }[] = [];
	for (const kind of JOB_KINDS) {
		const runId = crypto.randomUUID();
		messages.push({ body: { kind, runId, queuedAt } });
	}
	await db.insert(jobRuns).values(
		messages.map((m) => ({
			id: m.body.runId,
			kind: m.body.kind,
			status: "queued" as const,
		})),
	);
	await env.JOBS.sendBatch(messages);
}

/** Queue consumer: run each job, acknowledge it, or let it retry. */
export async function queue(batch: MessageBatch<unknown>, env: AppEnv): Promise<void> {
	const db = getDb(env.DB);
	for (const message of batch.messages) {
		const body = message.body as Partial<JobMessage>;
		const handler = body.kind ? handlers[body.kind] : undefined;
		if (!handler) {
			console.warn("Unknown job", body);
			message.ack();
			continue;
		}
		const runId = body.runId ?? crypto.randomUUID();
		body.attempts = message.attempts;
		try {
			// email_sends already records each email, so thousands don't fill the job log.
			if (body.kind !== "email-send")
				await db
					.insert(jobRuns)
					.values({ id: runId, kind: body.kind!, status: "running" })
					.onConflictDoUpdate({ target: jobRuns.id, set: { status: "running" } });
			const detail = await handler(env, db, body);
			await db
				.update(jobRuns)
				.set({ status: "done", detail, finishedAt: new Date() })
				.where(eq(jobRuns.id, runId));
			message.ack();
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			console.error(`Job ${body.kind} failed (attempt ${message.attempts})`, error);
			await db
				.update(jobRuns)
				.set({ status: "failed", detail, finishedAt: new Date() })
				.where(eq(jobRuns.id, runId))
				.catch(() => {});
			message.retry({ delaySeconds: 60 * message.attempts });
		}
	}
}
