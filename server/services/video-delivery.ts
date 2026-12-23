/**
 * Video delivery: R2 (the default) or Cloudflare Stream. R2 always keeps the uploaded MP4. With
 * Stream chosen, a queue job copies each published video to Stream; a lesson plays from Stream
 * once its copy is ready and still matches the lesson's video (and the account in use), and from
 * R2 until then.
 *
 * Copies are careful about money: a copy job claims the lesson first (only one job can), saves
 * Stream's UID as soon as Stream accepts the copy (a retry follows that copy instead of making
 * another), and every check carries the UID it's about, so an old check can't touch a newer copy.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { lessons, lessonTranslations, settings } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { inChunks } from "../lib/chunks";
import { signMediaUrl } from "../lib/media";
import { getSetting, getSettings, type SettingValues, setSetting } from "../lib/settings";
import {
	canUseStream,
	createSigningKey,
	customerHostOf,
	deleteVideo,
	findAccountId,
	hlsManifestUrl,
	requireSignedUrls,
	StreamError,
	signPlaybackToken,
	startCopy,
	videoState,
} from "../lib/stream";

type StreamSetting = SettingValues["video.stream"];
type LessonRow = typeof lessons.$inferSelect;

/** Kinds of queue messages this file sends (handled in server/jobs). */
export interface StreamJob {
	kind: "stream-copy" | "stream-check" | "stream-delete";
	runId: string;
	queuedAt: number;
	lessonId?: string;
	/** stream-check: the copy it's about. stream-delete: the video to delete. */
	streamUid?: string;
	/** stream-delete: the account the video is in. */
	accountId?: string;
	/** Where Stream fetches the video from: the academy's address. */
	origin?: string;
	/** stream-check: how many checks so far. */
	checks?: number;
}

/** About 18 hours of checks (1, 2, 4, 8, 16 minutes, then every 30) before giving up. */
const MAX_CHECKS = 40;
const checkDelay = (checks: number) => Math.min(60 * 2 ** Math.min(checks, 5), 1800);
/** A claim with no UID after this long belongs to a job that died: another may take over. */
const CLAIM_STALE_MS = 15 * 60_000;
/** Ready copies the hourly job looks up on Stream each time. */
const VERIFY_PER_HOUR = 20;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const notFound = (error: unknown) => error instanceof StreamError && error.status === 404;
/**
 * Stream turned the request down: trying again won't help. Not a timeout (408) or a rate limit
 * (429): those throw, and the queue tries the job again later.
 */
const refused = (error: unknown) =>
	error instanceof StreamError &&
	error.status >= 400 &&
	error.status < 500 &&
	error.status !== 408 &&
	error.status !== 429;

/** Whether lessons play from Stream now: chosen in System, with a token and a passed check. */
export async function streamDelivery(
	env: AppEnv,
	db: Db,
): Promise<{ on: boolean; stream: StreamSetting }> {
	const s = await getSettings(db, ["video.delivery", "video.stream"]);
	const stream = s["video.stream"];
	const on =
		s["video.delivery"] === "stream" &&
		Boolean(env.STREAM_API_TOKEN) &&
		Boolean(stream.accountId && stream.keyId && stream.jwk);
	return { on, stream };
}

/**
 * "Check Stream": finds the account, proves the token can use Stream there, and makes the key
 * that signs playback tokens (once per account). Copies in another account stop counting, so
 * "Send existing videos to Stream" copies them into this one.
 */
export async function checkStream(env: AppEnv, db: Db, userId: string): Promise<StreamSetting> {
	const current = await getSetting(db, "video.stream");
	let next: StreamSetting;
	try {
		const accountId = await findAccountId(env);
		await canUseStream(env, accountId);
		const sameAccount = current.accountId === accountId;
		const key =
			sameAccount && current.keyId && current.jwk
				? { id: current.keyId, jwk: current.jwk }
				: await createSigningKey(env, accountId);
		next = {
			accountId,
			keyId: key.id,
			jwk: key.jwk,
			customerHost: sameAccount ? current.customerHost : null,
			checkedAt: Date.now(),
			ok: true,
			error: null,
		};
	} catch (error) {
		next = { ...current, checkedAt: Date.now(), ok: false, error: message(error) };
	}
	await setSetting(db, "video.stream", next, userId);
	return next;
}

function newRun() {
	return { runId: crypto.randomUUID(), queuedAt: Date.now() };
}

/** Queues a copy to Stream for each lesson (100 messages per batch, the Queues limit). */
export async function queueStreamCopies(
	env: AppEnv,
	lessonIds: string[],
	origin: string,
): Promise<number> {
	const ids = [...new Set(lessonIds)];
	for (let i = 0; i < ids.length; i += 100) {
		await env.JOBS.sendBatch(
			ids.slice(i, i + 100).map((lessonId) => ({
				body: { kind: "stream-copy", lessonId, origin, ...newRun() } satisfies StreamJob,
			})),
		);
	}
	return ids.length;
}

/** Queues a copy if Stream is on and the lesson is published. For publish and status changes. */
export async function copyToStreamIfOn(
	env: AppEnv,
	db: Db,
	lessonId: string,
	origin: string,
): Promise<boolean> {
	const { on } = await streamDelivery(env, db);
	if (!on) return false;
	const lesson = await db
		.select({ status: lessons.status, videoKey: lessons.videoKey })
		.from(lessons)
		.where(eq(lessons.id, lessonId))
		.get();
	if (lesson?.status !== "published" || !lesson.videoKey) return false;
	await queueStreamCopies(env, [lessonId], origin);
	return true;
}

/** Queues deleting a video from Stream (when its lesson goes, or its video is replaced). */
export async function queueStreamDelete(
	env: AppEnv,
	streamUid: string,
	accountId?: string | null,
): Promise<void> {
	await env.JOBS.send({
		kind: "stream-delete",
		streamUid,
		accountId: accountId ?? undefined,
		...newRun(),
	} satisfies StreamJob);
}

const NO_COPY = {
	streamUid: null,
	streamStatus: null,
	streamError: null,
	streamKey: null,
	streamAccount: null,
	streamClaim: null,
	streamClaimedAt: null,
	streamCheckedAt: null,
} as const;

/** The lesson's Stream copy no longer matches it: delete the copy and forget it. */
export async function forgetStreamCopy(
	env: AppEnv,
	db: Db,
	lesson: { id: string; streamUid: string | null; streamAccount?: string | null },
): Promise<void> {
	if (lesson.streamUid) await queueStreamDelete(env, lesson.streamUid, lesson.streamAccount);
	await db.update(lessons).set(NO_COPY).where(eq(lessons.id, lesson.id));
}

async function lessonName(db: Db, lessonId: string, fallback: string): Promise<string> {
	const rows = await db
		.select({ title: lessonTranslations.title, locale: lessonTranslations.locale })
		.from(lessonTranslations)
		.innerJoin(lessons, eq(lessons.id, lessonTranslations.lessonId))
		.where(
			and(
				eq(lessonTranslations.lessonId, lessonId),
				eq(lessonTranslations.locale, lessons.originalLocale),
			),
		)
		.all();
	return rows[0]?.title || fallback;
}

function queueCheck(env: AppEnv, lessonId: string, streamUid: string, checks: number) {
	return env.JOBS.send(
		{ kind: "stream-check", lessonId, streamUid, checks, ...newRun() } satisfies StreamJob,
		{ delaySeconds: checkDelay(checks) },
	);
}

/** Whether this copy is of the lesson's current video, in the account in use. */
const sameCopy = (lesson: LessonRow, accountId: string) =>
	lesson.streamKey === lesson.videoKey && lesson.streamAccount === accountId;

/**
 * Job: asks Stream to fetch the lesson's MP4 from R2 (through a signed link). One job claims the
 * lesson; a retry of that same job (same run ID) carries on where it stopped.
 */
export async function startStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "lessonId" | "origin" | "runId">,
): Promise<string> {
	const lesson = job.lessonId
		? await db.select().from(lessons).where(eq(lessons.id, job.lessonId)).get()
		: undefined;
	if (lesson?.status !== "published" || !lesson.videoKey)
		return "Not a published lesson with a video.";
	const { on, stream } = await streamDelivery(env, db);
	if (!on || !stream.accountId) return "Stream isn't on in Settings › System.";
	const accountId = stream.accountId;
	const same = sameCopy(lesson, accountId);

	if (same && lesson.streamStatus === "ready" && lesson.streamUid) return "Already on Stream.";
	// Stream accepted this copy and its UID is saved: finish setting it up and follow it.
	if (same && lesson.streamStatus === "copying" && lesson.streamUid) {
		await requireSignedUrls(env, accountId, lesson.streamUid);
		await queueCheck(env, lesson.id, lesson.streamUid, 0);
		return `Following ${lesson.streamUid}.`;
	}
	// This job's own claim carries on only while it's for the same video and account. If the
	// owner switched accounts (or the video changed) before a retry, the job claims it afresh,
	// which records the account the copy will really be in.
	const mine = same && Boolean(job.runId) && lesson.streamClaim === job.runId;
	const claimedAt = lesson.streamClaimedAt?.getTime() ?? 0;
	if (
		same &&
		lesson.streamStatus === "copying" &&
		!mine &&
		Date.now() - claimedAt < CLAIM_STALE_MS
	)
		return "Another job is copying it.";

	if (!mine) {
		// Claim it: the update only goes through if nobody changed the row since we read it.
		const claimed = await db
			.update(lessons)
			.set({
				streamUid: null,
				streamStatus: "copying",
				streamError: null,
				streamKey: lesson.videoKey,
				streamAccount: accountId,
				streamClaim: job.runId ?? crypto.randomUUID(),
				streamClaimedAt: new Date(),
				streamCheckedAt: null,
			})
			.where(
				and(
					eq(lessons.id, lesson.id),
					// Still the lesson that was read: published, with the same video.
					eq(lessons.status, "published"),
					eq(lessons.videoKey, lesson.videoKey),
					sql`${lessons.streamClaim} IS ${lesson.streamClaim}`,
					sql`${lessons.streamUid} IS ${lesson.streamUid}`,
					sql`${lessons.streamStatus} IS ${lesson.streamStatus}`,
				),
			)
			.returning({ claim: lessons.streamClaim });
		if (!claimed.length) return "Another job is copying it, or the lesson changed.";
		// An earlier copy in this account (failed, or of a replaced video) goes. One in another
		// account stays there, as the README says: the owner may still use that account.
		if (lesson.streamUid && lesson.streamAccount === accountId)
			await queueStreamDelete(env, lesson.streamUid, accountId);
		lesson.streamClaim = claimed[0].claim;
	}

	const origin = job.origin?.replace(/\/$/, "") ?? "";
	if (!/^https?:\/\//.test(origin)) throw new Error("No academy address to send Stream.");
	// Stream fetches the file itself, so the link lasts a day.
	const url = `${origin}${await signMediaUrl(env, db, lesson.videoKey, 24)}`;
	let uid: string;
	try {
		uid = await startCopy(
			env,
			accountId,
			url,
			await lessonName(db, lesson.id, lesson.folder ?? lesson.slug),
		);
	} catch (error) {
		if (!refused(error)) throw error; // the same job tries again, holding its claim
		await db
			.update(lessons)
			.set({ streamStatus: "failed", streamError: message(error), streamClaim: null })
			.where(and(eq(lessons.id, lesson.id), eq(lessons.streamClaim, lesson.streamClaim!)));
		return `Stream refused it: ${message(error)}`;
	}
	// Saved before anything else can fail, so no retry ever uploads it twice. Only while the
	// lesson still has the video that was copied (it may have been replaced meanwhile).
	const saved = await db
		.update(lessons)
		.set({ streamUid: uid })
		.where(
			and(
				eq(lessons.id, lesson.id),
				eq(lessons.streamClaim, lesson.streamClaim!),
				isNull(lessons.streamUid),
				eq(lessons.streamKey, lesson.videoKey),
				eq(lessons.videoKey, lesson.videoKey),
				eq(lessons.streamAccount, accountId),
			),
		)
		.returning({ id: lessons.id });
	if (!saved.length) {
		// The lesson changed meanwhile (its video was replaced, or it was deleted).
		await queueStreamDelete(env, uid, accountId);
		return `The lesson changed while copying; removing ${uid}.`;
	}
	await requireSignedUrls(env, accountId, uid);
	await queueCheck(env, lesson.id, uid, 0);
	return `Stream is fetching ${uid}.`;
}

/** The copy is gone from Stream: the lesson plays from R2 until it's sent again. */
async function markMissing(db: Db, lessonId: string, uid: string) {
	await db
		.update(lessons)
		.set({
			...NO_COPY,
			streamStatus: "failed",
			streamError: "The video is no longer on Stream. Send it again.",
		})
		.where(and(eq(lessons.id, lessonId), eq(lessons.streamUid, uid)));
}

/**
 * Saves the playback host Stream reported, and nothing else, into the settings of the account
 * it came from: a job that started before Check Stream switched accounts can't put the old
 * account or key back.
 */
async function saveCustomerHost(db: Db, accountId: string, hls: string | null | undefined) {
	const host = customerHostOf(hls ?? null);
	if (!host) return;
	await db
		.update(settings)
		.set({
			value: sql`json_set(${settings.value}, '$.customerHost', ${host})`,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(settings.key, "video.stream"),
				sql`json_extract(${settings.value}, '$.accountId') = ${accountId}`,
				sql`json_extract(${settings.value}, '$.customerHost') IS NOT ${host}`,
			),
		);
}

/** Job: is this copy ready? Saves the result, or checks again later. */
export async function checkStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "lessonId" | "streamUid" | "checks">,
): Promise<string> {
	const lesson = job.lessonId
		? await db.select().from(lessons).where(eq(lessons.id, job.lessonId)).get()
		: undefined;
	const uid = job.streamUid;
	// Only the copy this check was queued for: a replaced video has a new one.
	if (!uid || lesson?.streamUid !== uid || lesson.streamStatus !== "copying")
		return "Nothing to check: this copy was replaced or is done.";
	const { stream } = await streamDelivery(env, db);
	const accountId = lesson.streamAccount ?? stream.accountId;
	if (!accountId || !env.STREAM_API_TOKEN) return "Stream isn't set up.";
	const thisCopy = and(
		eq(lessons.id, lesson.id),
		eq(lessons.streamUid, uid),
		eq(lessons.streamStatus, "copying"),
	);
	let state: Awaited<ReturnType<typeof videoState>>;
	try {
		state = await videoState(env, accountId, uid);
	} catch (error) {
		if (!notFound(error)) throw error;
		await markMissing(db, lesson.id, uid);
		return `${uid} isn't on Stream any more.`;
	}
	if (state.ready) {
		await db
			.update(lessons)
			.set({
				streamStatus: "ready",
				streamError: null,
				streamClaim: null,
				streamCheckedAt: new Date(),
			})
			.where(thisCopy);
		await saveCustomerHost(db, accountId, state.hls);
		return "Ready on Stream.";
	}
	const checks = job.checks ?? 0;
	if (state.error || checks >= MAX_CHECKS) {
		const error = state.error ?? `Still "${state.state}" after ${checks} checks.`;
		await db
			.update(lessons)
			.set({ streamStatus: "failed", streamError: error, streamClaim: null })
			.where(thisCopy);
		return `Failed: ${error}`;
	}
	await queueCheck(env, lesson.id, uid, checks + 1);
	return `Still ${state.state}; checking again in ${Math.round(checkDelay(checks + 1) / 60)} min.`;
}

/** Job: deletes a video from Stream. One that's gone already counts as deleted. */
export async function deleteStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "streamUid" | "accountId">,
): Promise<string> {
	if (!job.streamUid) return "No video.";
	if (!env.STREAM_API_TOKEN)
		return `STREAM_API_TOKEN isn't set: delete ${job.streamUid} in the Stream dashboard.`;
	const { stream } = await streamDelivery(env, db);
	const accountId = job.accountId ?? stream.accountId ?? (await findAccountId(env));
	try {
		await deleteVideo(env, accountId, job.streamUid);
	} catch (error) {
		if (!refused(error)) throw error;
		return `Stream refused to delete ${job.streamUid}: ${message(error)}. Delete it in the Stream dashboard.`;
	}
	return `Deleted ${job.streamUid} from Stream.`;
}

/**
 * Hourly, to put things right if a message was lost or a video was deleted on Stream:
 * - copies still "copying" get checked (with their UID);
 * - claims that never got a UID, left by a job that died, are released;
 * - a few ready copies are looked up on Stream, and ones that are gone go back to R2.
 */
export async function syncStreamCopies(env: AppEnv, db: Db): Promise<string> {
	const { stream } = await streamDelivery(env, db);
	if (!env.STREAM_API_TOKEN || !stream.accountId) return "Stream isn't set up.";
	const copying = await db
		.select({ id: lessons.id, uid: lessons.streamUid })
		.from(lessons)
		.where(and(eq(lessons.streamStatus, "copying"), isNotNull(lessons.streamUid)))
		.limit(50)
		.all();
	if (copying.length) {
		await env.JOBS.sendBatch(
			copying.map((r) => ({
				body: {
					kind: "stream-check",
					lessonId: r.id,
					streamUid: r.uid!,
					checks: 0,
					...newRun(),
				} satisfies StreamJob,
			})),
		);
	}
	const released = await db
		.update(lessons)
		.set({
			streamStatus: "failed",
			streamError: "The copy didn't start. Send it again.",
			streamClaim: null,
		})
		.where(
			and(
				eq(lessons.streamStatus, "copying"),
				isNull(lessons.streamUid),
				or(
					isNull(lessons.streamClaimedAt),
					lt(lessons.streamClaimedAt, new Date(Date.now() - CLAIM_STALE_MS)),
				),
			),
		)
		.returning({ id: lessons.id });
	const ready = await db
		.select({ id: lessons.id, uid: lessons.streamUid })
		.from(lessons)
		.where(
			and(
				eq(lessons.streamStatus, "ready"),
				isNotNull(lessons.streamUid),
				eq(lessons.streamAccount, stream.accountId),
			),
		)
		.orderBy(sql`${lessons.streamCheckedAt} IS NOT NULL`, asc(lessons.streamCheckedAt))
		.limit(VERIFY_PER_HOUR)
		.all();
	let gone = 0;
	for (const r of ready) {
		try {
			const state = await videoState(env, stream.accountId, r.uid!);
			// Lost if Check Stream ran just as a copy became ready: set it again.
			if (!stream.customerHost) await saveCustomerHost(db, stream.accountId, state.hls);
			await db
				.update(lessons)
				.set(
					state.error
						? { streamStatus: "failed", streamError: state.error }
						: { streamCheckedAt: new Date() },
				)
				.where(and(eq(lessons.id, r.id), eq(lessons.streamUid, r.uid!)));
		} catch (error) {
			if (!notFound(error)) throw error;
			await markMissing(db, r.id, r.uid!);
			gone++;
		}
	}
	return `Checking ${copying.length} copies; released ${released.length} stuck claims; looked up ${ready.length} ready videos (${gone} gone).`;
}

/** Whether a lesson's Stream copy can play: ready, of its current video, in this account. */
export function streamCopyCurrent(
	lesson: {
		videoKey: string | null;
		streamUid: string | null;
		streamStatus: string | null;
		streamKey: string | null;
		streamAccount: string | null;
	},
	accountId: string | null,
): boolean {
	return Boolean(
		accountId &&
			lesson.videoKey &&
			lesson.streamUid &&
			lesson.streamStatus === "ready" &&
			lesson.streamKey === lesson.videoKey &&
			lesson.streamAccount === accountId,
	);
}

/**
 * The signed HLS link for a lesson when it plays from Stream, or null to play from R2. The caller
 * decides who may watch, as for the R2 links.
 */
export async function lessonStreamUrl(
	env: AppEnv,
	db: Db,
	lesson: Parameters<typeof streamCopyCurrent>[0],
	ttlHours = 6,
): Promise<string | null> {
	if (lesson.streamStatus !== "ready") return null;
	const { on, stream } = await streamDelivery(env, db);
	if (!on || !stream.customerHost || !stream.keyId || !stream.jwk) return null;
	if (!streamCopyCurrent(lesson, stream.accountId)) return null;
	const token = await signPlaybackToken(
		{ keyId: stream.keyId, jwk: stream.jwk },
		lesson.streamUid!,
		ttlHours * 3600,
	);
	return hlsManifestUrl(stream.customerHost, token);
}

async function publishedVideos(db: Db) {
	return db
		.select()
		.from(lessons)
		.where(and(eq(lessons.status, "published"), isNotNull(lessons.videoKey)))
		.orderBy(asc(lessons.position))
		.all();
}

const copyingNow = (l: LessonRow, accountId: string | null) =>
	l.streamStatus === "copying" && l.streamKey === l.videoKey && l.streamAccount === accountId;

/** "Send existing videos to Stream": everything not on Stream in this account (failed included). */
export async function sendExistingToStream(env: AppEnv, db: Db, origin: string): Promise<number> {
	const { stream } = await streamDelivery(env, db);
	const rows = await publishedVideos(db);
	const ids = rows
		.filter((l) => !streamCopyCurrent(l, stream.accountId) && !copyingNow(l, stream.accountId))
		.map((l) => l.id);
	return queueStreamCopies(env, ids, origin);
}

export interface StreamSummary {
	published: number;
	ready: number;
	copying: number;
	failed: { id: string; slug: string; error: string | null }[];
	waiting: number;
}

/** Counts for Settings › System. */
export async function streamSummary(db: Db): Promise<StreamSummary> {
	const { accountId } = await getSetting(db, "video.stream");
	const rows = await publishedVideos(db);
	const ready = rows.filter((l) => streamCopyCurrent(l, accountId)).length;
	const copying = rows.filter((l) => copyingNow(l, accountId)).length;
	const failed = rows
		.filter((l) => l.streamStatus === "failed")
		.map((l) => ({ id: l.id, slug: l.slug, error: l.streamError }));
	return {
		published: rows.length,
		ready,
		copying,
		failed,
		waiting: rows.length - ready - copying - failed.length,
	};
}

/** Stream UIDs of these lessons, so their videos can go when the lessons do. */
export async function streamUidsOf(db: Db, lessonIds: string[]): Promise<string[]> {
	const rows = await inChunks(lessonIds, (chunk) =>
		db
			.select({ uid: lessons.streamUid })
			.from(lessons)
			.where(and(inArray(lessons.id, chunk), isNotNull(lessons.streamUid)))
			.all(),
	);
	return rows.map((r) => r.uid!).filter(Boolean);
}
