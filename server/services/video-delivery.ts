/**
 * Video delivery: R2 (the default) or Cloudflare Stream. R2 always keeps the uploaded MP4. With
 * Stream chosen, a queue job copies each published video to Stream; a lesson plays from Stream
 * once its copy is ready and still matches the lesson's video, and from R2 until then.
 */
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { lessons, lessonTranslations } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { inChunks } from "../lib/chunks";
import { signMediaUrl } from "../lib/media";
import { getSetting, getSettings, type SettingValues, setSetting } from "../lib/settings";
import {
	canUseStream,
	copyFromUrl,
	createSigningKey,
	customerHostOf,
	deleteVideo,
	findAccountId,
	hlsManifestUrl,
	StreamError,
	signPlaybackToken,
	videoState,
} from "../lib/stream";

type StreamSetting = SettingValues["video.stream"];

/** Kinds of queue messages this file sends (handled in server/jobs). */
export interface StreamJob {
	kind: "stream-copy" | "stream-check" | "stream-delete";
	runId: string;
	queuedAt: number;
	lessonId?: string;
	streamUid?: string;
	/** Where Stream fetches the video from: the academy's address. */
	origin?: string;
	/** stream-check: how many checks so far. */
	checks?: number;
}

/** About 18 hours of checks (1, 2, 4, 8, 16 minutes, then every 30) before giving up. */
const MAX_CHECKS = 40;
const checkDelay = (checks: number) => Math.min(60 * 2 ** Math.min(checks, 5), 1800);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
 * that signs playback tokens (once per account).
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
export async function queueStreamDelete(env: AppEnv, streamUid: string): Promise<void> {
	await env.JOBS.send({ kind: "stream-delete", streamUid, ...newRun() } satisfies StreamJob);
}

/** The lesson's Stream copy no longer matches it: delete the copy and forget it. */
export async function forgetStreamCopy(
	env: AppEnv,
	db: Db,
	lesson: { id: string; streamUid: string | null },
): Promise<void> {
	if (!lesson.streamUid) return;
	await queueStreamDelete(env, lesson.streamUid);
	await db
		.update(lessons)
		.set({ streamUid: null, streamStatus: null, streamError: null, streamKey: null })
		.where(eq(lessons.id, lesson.id));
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

/** Job: asks Stream to fetch the lesson's MP4 from R2 (through a signed link) and saves the UID. */
export async function startStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "lessonId" | "origin">,
): Promise<string> {
	const lesson = job.lessonId
		? await db.select().from(lessons).where(eq(lessons.id, job.lessonId)).get()
		: undefined;
	if (lesson?.status !== "published" || !lesson.videoKey)
		return "Not a published lesson with a video.";
	const { on, stream } = await streamDelivery(env, db);
	if (!on || !stream.accountId) return "Stream isn't on in Settings › System.";
	const current = lesson.streamUid && lesson.streamKey === lesson.videoKey;
	if (current && lesson.streamStatus === "ready") return "Already on Stream.";
	if (current && lesson.streamStatus === "copying") {
		await env.JOBS.send({
			kind: "stream-check",
			lessonId: lesson.id,
			checks: 0,
			...newRun(),
		} satisfies StreamJob);
		return "Already copying; checking it.";
	}
	// A failed copy, or one of a video that's since been replaced: start over.
	if (lesson.streamUid) await queueStreamDelete(env, lesson.streamUid);
	const origin = job.origin?.replace(/\/$/, "") ?? "";
	if (!/^https?:\/\//.test(origin)) throw new Error("No academy address to send Stream.");
	// Stream fetches the file itself, so the link lasts a day.
	const url = `${origin}${await signMediaUrl(env, db, lesson.videoKey, 24)}`;
	try {
		const uid = await copyFromUrl(
			env,
			stream.accountId,
			url,
			await lessonName(db, lesson.id, lesson.folder ?? lesson.slug),
		);
		await db
			.update(lessons)
			.set({
				streamUid: uid,
				streamStatus: "copying",
				streamError: null,
				streamKey: lesson.videoKey,
			})
			.where(eq(lessons.id, lesson.id));
		await env.JOBS.send(
			{
				kind: "stream-check",
				lessonId: lesson.id,
				checks: 0,
				...newRun(),
			} satisfies StreamJob,
			{ delaySeconds: checkDelay(0) },
		);
		return `Stream is fetching ${uid}.`;
	} catch (error) {
		await db
			.update(lessons)
			.set({
				streamUid: null,
				streamStatus: "failed",
				streamError: message(error),
				streamKey: lesson.videoKey,
			})
			.where(eq(lessons.id, lesson.id));
		// Worth a retry unless Stream refused the request itself.
		if (error instanceof StreamError && error.status >= 400 && error.status < 500)
			return `Stream refused it: ${message(error)}`;
		throw error;
	}
}

/** Job: is the copy ready? Saves the result, or checks again later. */
export async function checkStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "lessonId" | "checks">,
): Promise<string> {
	const lesson = job.lessonId
		? await db.select().from(lessons).where(eq(lessons.id, job.lessonId)).get()
		: undefined;
	if (!lesson?.streamUid || lesson.streamStatus !== "copying") return "Nothing to check.";
	const { stream } = await streamDelivery(env, db);
	if (!stream.accountId || !env.STREAM_API_TOKEN) return "Stream isn't set up.";
	const state = await videoState(env, stream.accountId, lesson.streamUid);
	if (state.ready) {
		await db
			.update(lessons)
			.set({ streamStatus: "ready", streamError: null })
			.where(eq(lessons.id, lesson.id));
		const host = customerHostOf(state.hls);
		if (host && host !== stream.customerHost)
			await setSetting(db, "video.stream", { ...stream, customerHost: host }, null);
		return "Ready on Stream.";
	}
	const checks = job.checks ?? 0;
	if (state.error || checks >= MAX_CHECKS) {
		const error = state.error ?? `Still "${state.state}" after ${checks} checks.`;
		await db
			.update(lessons)
			.set({ streamStatus: "failed", streamError: error })
			.where(eq(lessons.id, lesson.id));
		return `Failed: ${error}`;
	}
	const delay = checkDelay(checks + 1);
	await env.JOBS.send(
		{
			kind: "stream-check",
			lessonId: lesson.id,
			checks: checks + 1,
			...newRun(),
		} satisfies StreamJob,
		{ delaySeconds: delay },
	);
	return `Still ${state.state}; checking again in ${Math.round(delay / 60)} min.`;
}

/** Job: deletes a video from Stream. */
export async function deleteStreamCopy(
	env: AppEnv,
	db: Db,
	job: Pick<StreamJob, "streamUid">,
): Promise<string> {
	if (!job.streamUid) return "No video.";
	if (!env.STREAM_API_TOKEN)
		return `STREAM_API_TOKEN isn't set: delete ${job.streamUid} in the Stream dashboard.`;
	const { stream } = await streamDelivery(env, db);
	const accountId = stream.accountId ?? (await findAccountId(env));
	await deleteVideo(env, accountId, job.streamUid);
	return `Deleted ${job.streamUid} from Stream.`;
}

/** Hourly: copies still "copying" get checked again, in case a check message was lost. */
export async function recheckStreamCopies(env: AppEnv, db: Db): Promise<string> {
	const rows = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.streamStatus, "copying"))
		.limit(50)
		.all();
	if (!rows.length) return "No videos copying to Stream.";
	await env.JOBS.sendBatch(
		rows.map((r) => ({
			body: {
				kind: "stream-check",
				lessonId: r.id,
				checks: 0,
				...newRun(),
			} satisfies StreamJob,
		})),
	);
	return `Checking ${rows.length} videos copying to Stream.`;
}

/** Whether a lesson's Stream copy can play: ready, and made from the lesson's current video. */
export function streamCopyCurrent(lesson: {
	videoKey: string | null;
	streamUid: string | null;
	streamStatus: string | null;
	streamKey: string | null;
}): boolean {
	return Boolean(
		lesson.videoKey &&
			lesson.streamUid &&
			lesson.streamStatus === "ready" &&
			lesson.streamKey === lesson.videoKey,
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
	if (!streamCopyCurrent(lesson)) return null;
	const { on, stream } = await streamDelivery(env, db);
	if (!on || !stream.customerHost || !stream.keyId || !stream.jwk) return null;
	const token = await signPlaybackToken(
		{ keyId: stream.keyId, jwk: stream.jwk },
		lesson.streamUid!,
		ttlHours * 3600,
	);
	return hlsManifestUrl(stream.customerHost, token);
}

/** Published lessons whose video isn't on Stream yet (or whose copy is out of date or failed). */
async function lessonsNotOnStream(db: Db): Promise<string[]> {
	const rows = await db
		.select({
			id: lessons.id,
			videoKey: lessons.videoKey,
			streamUid: lessons.streamUid,
			streamStatus: lessons.streamStatus,
			streamKey: lessons.streamKey,
		})
		.from(lessons)
		.where(and(eq(lessons.status, "published"), isNotNull(lessons.videoKey)))
		.orderBy(asc(lessons.position))
		.all();
	return rows
		.filter(
			(l) =>
				!streamCopyCurrent(l) &&
				!(l.streamStatus === "copying" && l.streamKey === l.videoKey),
		)
		.map((l) => l.id);
}

/** "Send existing videos to Stream". */
export async function sendExistingToStream(env: AppEnv, db: Db, origin: string): Promise<number> {
	return queueStreamCopies(env, await lessonsNotOnStream(db), origin);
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
	const rows = await db
		.select({
			id: lessons.id,
			slug: lessons.slug,
			videoKey: lessons.videoKey,
			streamUid: lessons.streamUid,
			streamStatus: lessons.streamStatus,
			streamKey: lessons.streamKey,
			streamError: lessons.streamError,
		})
		.from(lessons)
		.where(and(eq(lessons.status, "published"), isNotNull(lessons.videoKey)))
		.all();
	const ready = rows.filter(streamCopyCurrent).length;
	const copying = rows.filter(
		(l) => l.streamStatus === "copying" && l.streamKey === l.videoKey,
	).length;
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
