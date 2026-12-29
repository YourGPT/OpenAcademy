/**
 * Uploads, of a folder or of one MP4: the admin's browser sends files straight to R2 through
 * presigned URLs, then the folder is checked, reviewed and published as a lesson. A video without
 * captions comes with its sound in pieces, for services/captions.ts to make them from.
 */
import { and, asc, desc, eq, isNull, max, min, or, sql } from "drizzle-orm";
import {
	chapters,
	chapterTranslations,
	courses,
	lessonMedia,
	lessons,
	lessonTranslations,
	uploads,
} from "../../db/schema";
import { LOCALES } from "../../locales";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { analyzeFolder, contentTypeFor, type FolderFile, type FolderManifest } from "../lib/folder";
import { type LessonDetails, parseLessonDetails } from "../lib/lesson-details";
import { createMultipartUpload, presignPut, presignUploadPart, r2KeyPresence } from "../lib/r2";
import type { SpeechPiece } from "../lib/speech";
import { parseVtt, transcriptFromCues } from "../lib/vtt";
import { forgetStreamCopy } from "./video-delivery";
import type { PendingFile } from "./video-files";

/** Files above this go up in parts. R2 parts must be at least 5 MiB, all equal except the last. */
export const MULTIPART_THRESHOLD = 64 * 1024 * 1024;
export const PART_SIZE = 32 * 1024 * 1024;

export type UploadMode = "r2" | "worker" | "off";

/**
 * "r2" with an R2 API token. Without one, uploads are off, except in local development, where
 * files go through the Worker into the local bucket.
 */
export function uploadMode(env: AppEnv): UploadMode {
	if (r2KeyPresence(env).all) return "r2";
	return import.meta.env.DEV ? "worker" : "off";
}

export interface UploadTarget {
	path: string;
	key: string;
	size: number;
	contentType: string;
	/** A single PUT. */
	url?: string;
	/** Several PUTs of partSize bytes, in order. */
	multipart?: { uploadId: string; partSize: number; urls: string[] };
}

/** Making the original language's captions from the video's sound. */
export interface SpeechState {
	/**
	 * "none": there was no sound to send. "silent": there was, but nobody speaks in it.
	 * "given": someone wrote or uploaded them instead.
	 */
	status: "waiting" | "working" | "done" | "silent" | "failed" | "none" | "given";
	pieces: SpeechPiece[];
	/** Pieces written down so far. */
	done: number;
	/** What went wrong, in words for the admin. */
	error?: string | null;
	/** When this last changed. */
	at?: number;
}

export interface StoredManifest extends FolderManifest {
	/** R2 multipart upload IDs by path, to finish them. */
	multipart?: Record<string, string>;
	/** Only for uploads that came without the original language's captions. */
	speech?: SpeechState;
	/** The admin said nobody speaks in this video, so it needs no captions. */
	noSpeech?: boolean;
	/** Files being added on the review page, by path (video-files.ts). */
	pending?: Record<string, PendingFile>;
	/** The lesson whose video this one is meant to replace. */
	replaces?: string;
	/** Languages the admin removed, so lesson.json doesn't bring them back. */
	dropped?: string[];
}

/** The sound the browser took out of the video, or why it couldn't. */
export interface SpeechInput {
	pieces: Omit<SpeechPiece, "path">[];
	problem?: "no_sound" | "unreadable" | null;
}

/** With no news for this long, the captions job is taken for lost and can be started again. */
const LOST_AFTER = 10 * 60_000;

export const isMaking = (m: StoredManifest) =>
	m.speech?.status === "waiting" || m.speech?.status === "working";

export const isLost = (m: StoredManifest) =>
	isMaking(m) && Date.now() - (m.speech?.at ?? 0) > LOST_AFTER;

/** A piece is about 5 MB (app/lib/video-file.client.ts). Bigger ones don't fit in the job's memory. */
const MAX_PIECE_BYTES = 8 * 1024 * 1024;
const MAX_PIECES = 200;

export const fileKey = (uploadId: string, path: string) => `uploads/${uploadId}/${path}`;

export async function startUpload(
	env: AppEnv,
	db: Db,
	opts: {
		courseId: string;
		files: FolderFile[];
		folder?: string;
		userId: string;
		speech?: SpeechInput;
		/** Remembered with the upload, for when it's published later. */
		replaceLessonId?: string | null;
	},
): Promise<
	| {
			ok: true;
			uploadId: string;
			mode: UploadMode;
			targets: UploadTarget[];
			manifest: FolderManifest;
	  }
	| {
			ok: false;
			error: "course_not_found" | "uploads_off" | "folder_problems";
			manifest?: FolderManifest;
	  }
> {
	const course = await db.select().from(courses).where(eq(courses.id, opts.courseId)).get();
	if (!course) return { ok: false, error: "course_not_found" };
	const manifest: StoredManifest = analyzeFolder(opts.files, {
		originalLocale: course.originalLocale,
		supportedLocales: LOCALES,
		folder: opts.folder,
	});
	if (manifest.problems.some((p) => p.level === "error")) {
		return { ok: false, error: "folder_problems", manifest };
	}
	const mode = uploadMode(env);
	if (mode === "off") return { ok: false, error: "uploads_off", manifest };

	const uploadId = crypto.randomUUID();
	const targets: UploadTarget[] = [];
	manifest.multipart = {};
	if (!manifest.captions[manifest.originalLocale])
		manifest.speech = speechState(opts.speech ?? { pieces: [] });
	if (opts.replaceLessonId) {
		const lesson = await db
			.select({ id: lessons.id })
			.from(lessons)
			.where(and(eq(lessons.id, opts.replaceLessonId), eq(lessons.courseId, course.id)))
			.get();
		if (lesson) manifest.replaces = lesson.id;
	}
	for (const f of [...manifest.files, ...(manifest.speech?.pieces ?? [])]) {
		const target = await uploadTarget(env, mode, uploadId, f);
		if (target.multipart) manifest.multipart[f.path] = target.multipart.uploadId;
		targets.push(target);
	}

	await db.insert(uploads).values({
		id: uploadId,
		courseId: course.id,
		status: "uploading",
		folder: manifest.folder,
		mode,
		originalLocale: course.originalLocale,
		manifest: manifest as unknown as Record<string, unknown>,
		createdBy: opts.userId,
	});
	return { ok: true, uploadId, mode, targets, manifest };
}

const workerUrl = (uploadId: string, path: string) =>
	`/api/admin/uploads/${uploadId}/file?path=${encodeURIComponent(path)}`;

/** Where the browser sends one file. */
export async function uploadTarget(
	env: AppEnv,
	mode: UploadMode,
	uploadId: string,
	f: FolderFile,
): Promise<UploadTarget> {
	const key = fileKey(uploadId, f.path);
	const contentType = contentTypeFor(f.path);
	const target: UploadTarget = { path: f.path, key, size: f.size, contentType };
	if (mode === "worker") {
		target.url = workerUrl(uploadId, f.path);
	} else if (f.size > MULTIPART_THRESHOLD) {
		const r2UploadId = await createMultipartUpload(env, key, contentType);
		const parts = Math.ceil(f.size / PART_SIZE);
		const urls: string[] = [];
		for (let n = 1; n <= parts; n++)
			urls.push(await presignUploadPart(env, key, r2UploadId, n, contentType));
		target.multipart = { uploadId: r2UploadId, partSize: PART_SIZE, urls };
	} else {
		target.url = await presignPut(env, key, contentType);
	}
	return target;
}

/**
 * A new link for a file that's still on its way, or for one part of it. Links work for 15 minutes,
 * and a long upload takes longer. Null when that file or part isn't expected.
 */
export async function renewLink(
	env: AppEnv,
	upload: { id: string; status: string; manifest: StoredManifest },
	path: string,
	part: number | null,
): Promise<string | null> {
	const m = upload.manifest;
	const added = Object.hasOwn(m.pending ?? {}, path) ? m.pending![path] : null;
	const expected =
		added ||
		(upload.status === "uploading" &&
			[...m.files, ...(m.speech?.pieces ?? [])].some((f) => f.path === path));
	const mode = uploadMode(env);
	if (!expected || mode === "off") return null;
	if (mode === "worker") return workerUrl(upload.id, path);
	const key = fileKey(upload.id, path);
	const type = contentTypeFor(path);
	const r2UploadId = added ? added.multipart : (m.multipart?.[path] ?? null);
	if (!r2UploadId) return part === null ? presignPut(env, key, type) : null;
	// R2 takes at most 10,000 parts.
	if (part === null || !Number.isInteger(part) || part < 1 || part > 10_000) return null;
	return presignUploadPart(env, key, r2UploadId, part, type);
}

/** One language's audio or captions of a lesson: replaces what it had. */
export async function setLessonMedia(
	db: Db,
	lessonId: string,
	kind: "audio" | "captions",
	locale: string,
	key: string,
	bytes: number,
): Promise<void> {
	const updated = await db
		.update(lessonMedia)
		.set({ key, bytes })
		.where(
			and(
				eq(lessonMedia.lessonId, lessonId),
				eq(lessonMedia.kind, kind),
				eq(lessonMedia.locale, locale),
			),
		)
		.returning({ id: lessonMedia.id });
	if (!updated.length)
		await db.insert(lessonMedia).values({ lessonId, locale, kind, key, bytes });
}

function speechState(input: SpeechInput): SpeechState {
	const pieces = input.pieces
		.map((p, i) => ({
			path: `speech/${String(i).padStart(3, "0")}.m4a`,
			size: Number(p?.size),
			start: Number(p?.start),
			from: Number(p?.from),
			to: Number(p?.to),
		}))
		.filter((p) => p.start >= 0 && p.from >= p.start && p.to > p.from && p.size > 0);
	if (
		pieces.length &&
		pieces.length === input.pieces.length &&
		pieces.length <= MAX_PIECES &&
		pieces.every((p) => p.size <= MAX_PIECE_BYTES)
	)
		return { status: "waiting", pieces, done: 0, error: null, at: Date.now() };
	return {
		status: "none",
		pieces: [],
		done: 0,
		error:
			input.problem === "no_sound"
				? "This video has no sound."
				: "We couldn't read this video's sound.",
	};
}

/**
 * Changes parts of an upload's manifest in one statement, so a job and an admin working at the
 * same time can't undo each other. Paths are ours, never someone's input.
 */
export async function patchManifest(
	db: Db,
	id: string,
	changes: Record<string, unknown>,
): Promise<void> {
	const entries = Object.entries(changes);
	const set = entries.map(([path], i) => `'${path}', json(?${i + 2})`).join(", ");
	await db.$client
		.prepare(
			`UPDATE uploads SET manifest = json_set(manifest, ${set}), updated_at = ?${entries.length + 2} WHERE id = ?1`,
		)
		.bind(id, ...entries.map(([, value]) => JSON.stringify(value)), Date.now())
		.run();
}

export async function getUpload(db: Db, id: string) {
	const row = await db.select().from(uploads).where(eq(uploads.id, id)).get();
	if (!row) return null;
	return { ...row, manifest: row.manifest as unknown as StoredManifest };
}

/**
 * Whether this upload was published and no lesson plays it any more: its video was replaced, or its
 * lesson deleted. Its files are gone then, so nothing may be changed in it or published from it.
 */
export async function isRetired(db: Db, id: string): Promise<boolean> {
	const row = await db
		.select({ status: uploads.status, lessonId: lessons.id })
		.from(uploads)
		.leftJoin(lessons, eq(lessons.uploadId, uploads.id))
		.where(eq(uploads.id, id))
		.get();
	return row?.status === "published" && !row.lessonId;
}

/** The upload a lesson plays now. */
export async function lessonUpload(db: Db, lessonId: string): Promise<string | null> {
	const lesson = await db
		.select({ uploadId: lessons.uploadId })
		.from(lessons)
		.where(eq(lessons.id, lessonId))
		.get();
	return lesson?.uploadId ?? null;
}

/** Checks that every file arrived, reads the captions, and marks the folder ready for review. */
export async function finishUpload(
	env: AppEnv,
	db: Db,
	id: string,
	opts: { durationSec?: number | null },
): Promise<{ ok: true; missing: [] } | { ok: false; missing: string[]; tooLarge: string[] }> {
	const upload = await getUpload(db, id);
	if (!upload) return { ok: false, missing: ["upload"], tooLarge: [] };
	const missing: string[] = [];
	/** Larger than the browser said, which is what the limits were checked against. */
	const tooLarge: string[] = [];
	for (const f of [...upload.manifest.files, ...(upload.manifest.speech?.pieces ?? [])]) {
		const head = await env.FILES.head(fileKey(id, f.path));
		if (!head) missing.push(f.path);
		else if (head.size > f.size) tooLarge.push(f.path);
	}
	if (missing.length || tooLarge.length) {
		await db.update(uploads).set({ status: "failed" }).where(eq(uploads.id, id));
		// Only while it's new: a lesson may play the files of one that was finished before.
		if (tooLarge.length && upload.status === "uploading") await deleteUploadFiles(env, id);
		return { ok: false, missing, tooLarge };
	}
	let duration = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : null;
	if (!duration) {
		const captions = upload.manifest.captions[upload.originalLocale];
		const obj = captions ? await env.FILES.get(fileKey(id, captions)) : null;
		const cues = obj ? parseVtt(await obj.text()) : [];
		duration = cues.length ? Math.ceil(cues[cues.length - 1].end) : null;
	}
	await db
		.update(uploads)
		.set({ status: "ready", durationSec: duration })
		.where(eq(uploads.id, id));
	return { ok: true, missing: [] };
}

export interface ChapterInput {
	/** A chapter the lesson has already. It stays the same one, so exam questions keep their link. */
	id?: string | null;
	file: string | null;
	startSec: number;
	titles: Record<string, string>;
}

export interface PublishInput {
	title: string;
	description?: string;
	courseId: string;
	position: "first" | "last";
	/** "same": what the lesson is now, for changes to one that exists. */
	status: "published" | "review" | "draft" | "same";
	chapters: ChapterInput[];
	/** Titles and descriptions in other languages. Without this, they come from lesson.json. */
	translations?: Record<string, { title: string; description: string }>;
	/** Replace this lesson's files, keeping its place, link and learners' progress. */
	replaceLessonId?: string | null;
	/** Nobody speaks in this video, so it can go without captions. */
	noSpeech?: boolean;
}

/** The folder's lesson.json, if it has one that can be read. */
export async function readDetails(
	env: AppEnv,
	upload: { id: string; manifest: StoredManifest },
): Promise<LessonDetails | null> {
	const path = upload.manifest.details;
	const file = path ? await env.FILES.get(fileKey(upload.id, path)) : null;
	const dropped = upload.manifest.dropped ?? [];
	return file
		? parseLessonDetails(
				await file.text(),
				LOCALES.filter((l) => !dropped.includes(l)),
			)
		: null;
}

export function slugify(value: string, fallback = "video"): string {
	const slug = value
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	return slug || fallback;
}

/** Lesson slugs that would clash with a course's own pages (/courses/:slug/exam). */
const RESERVED_LESSON_SLUGS = new Set(["exam"]);

async function uniqueLessonSlug(db: Db, courseId: string, base: string, exceptId?: string) {
	let slug = RESERVED_LESSON_SLUGS.has(base) ? `${base}-video` : base;
	for (let i = 2; ; i++) {
		const clash = await db
			.select({ id: lessons.id })
			.from(lessons)
			.where(and(eq(lessons.courseId, courseId), eq(lessons.slug, slug)))
			.get();
		if (!clash || clash.id === exceptId) return slug;
		slug = `${base}-${i}`;
	}
}

/** Turns a reviewed folder into a lesson. Returns the lesson's ID. */
export async function publishUpload(
	env: AppEnv,
	db: Db,
	uploadId: string,
	input: PublishInput,
): Promise<
	| { ok: true; lessonId: string; status: string; firstPublish?: boolean }
	| { ok: false; error: string }
> {
	const upload = await getUpload(db, uploadId);
	if (!upload) return { ok: false, error: "upload_not_found" };
	if (upload.status !== "ready" && upload.status !== "published")
		return { ok: false, error: "upload_not_ready" };
	if (await isRetired(db, uploadId)) return { ok: false, error: "upload_replaced" };
	const course = await db.select().from(courses).where(eq(courses.id, input.courseId)).get();
	if (!course) return { ok: false, error: "course_not_found" };
	const m = upload.manifest;
	if (!m.video) return { ok: false, error: "missing_video" };
	const title = input.title.trim().slice(0, 140);
	if (!title) return { ok: false, error: "title_required" };
	const original = upload.originalLocale;
	if (!m.captions[original] && isMaking(m) && !isLost(m))
		return { ok: false, error: "captions_in_progress" };
	// Checked for every status, because a saved lesson can be published from the course page.
	const noSpeech = !m.captions[original] && Boolean(input.noSpeech);
	if (!m.captions[original] && !noSpeech) return { ok: false, error: "captions_needed" };
	const end = upload.durationSec;
	if (end && input.chapters.some((ch) => ch.startSec >= end))
		return { ok: false, error: "chapter_after_end" };
	const now = new Date();

	// Transcripts from each language's captions.
	const transcripts: Record<string, { s: number; t: string }[]> = {};
	for (const [locale, path] of Object.entries(m.captions)) {
		const obj = await env.FILES.get(fileKey(uploadId, path));
		if (obj) transcripts[locale] = transcriptFromCues(parseVtt(await obj.text()));
	}

	let lessonId = input.replaceLessonId ?? null;
	// A folder becomes one lesson. Publishing it again (a retry, a second click) updates that
	// lesson instead of making a copy that shares its files.
	const already = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.uploadId, uploadId))
		.get();
	if (already) {
		if (lessonId && lessonId !== already.id) return { ok: false, error: "upload_in_use" };
		lessonId = already.id;
	}
	let previousUploadId: string | null = null;
	/** Learners hear about a video once, not each time its files are replaced. */
	let status = input.status === "same" ? "review" : input.status;
	let firstPublish = status === "published";
	if (lessonId) {
		const existing = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
		if (!existing || existing.courseId !== course.id)
			return { ok: false, error: "lesson_not_found" };
		if (input.status === "same") status = existing.status;
		previousUploadId = existing.uploadId;
		if (existing.publishedAt) firstPublish = false;
		// Only while the lesson still has the video read above. Another tab may have replaced it
		// since, and the files deleted at the end would then be the ones it plays.
		const [saved] = await db
			.update(lessons)
			.set({
				status,
				originalLocale: original,
				durationSec: upload.durationSec,
				videoKey: fileKey(uploadId, m.video),
				posterKey: m.poster ? fileKey(uploadId, m.poster) : null,
				storyboardKey: m.storyboard ? fileKey(uploadId, m.storyboard) : null,
				folder: upload.folder,
				uploadId,
				publishedAt:
					status === "published" ? (existing.publishedAt ?? now) : existing.publishedAt,
			})
			.where(
				and(
					eq(lessons.id, lessonId),
					or(
						eq(lessons.uploadId, uploadId),
						already
							? undefined
							: existing.uploadId
								? eq(lessons.uploadId, existing.uploadId)
								: isNull(lessons.uploadId),
					),
				),
			)
			.returning({ id: lessons.id });
		if (!saved) return { ok: false, error: already ? "upload_replaced" : "lesson_changed" };
		// A new video replaces the old one: its Stream copy is out of date. That includes a copy
		// still starting (claimed, no UID yet): forgetting the claim stops it being saved.
		if (
			(existing.streamUid || existing.streamStatus) &&
			existing.videoKey !== fileKey(uploadId, m.video)
		)
			await forgetStreamCopy(env, db, existing);
		await db.delete(lessonMedia).where(eq(lessonMedia.lessonId, lessonId));
	} else {
		const bounds = await db
			.select({ lo: min(lessons.position), hi: max(lessons.position) })
			.from(lessons)
			.where(eq(lessons.courseId, course.id))
			.get();
		const position =
			input.position === "first" ? (bounds?.lo ?? 1) - 1 : (bounds?.hi ?? -1) + 1;
		lessonId = crypto.randomUUID();
		const inserted = await db
			.insert(lessons)
			.values({
				id: lessonId,
				courseId: course.id,
				slug: await uniqueLessonSlug(db, course.id, slugify(upload.folder || title)),
				position,
				status,
				originalLocale: original,
				durationSec: upload.durationSec,
				videoKey: fileKey(uploadId, m.video),
				posterKey: m.poster ? fileKey(uploadId, m.poster) : null,
				storyboardKey: m.storyboard ? fileKey(uploadId, m.storyboard) : null,
				folder: upload.folder,
				uploadId,
				publishedAt: status === "published" ? now : null,
			})
			// Two publishes at once: the unique index on upload_id lets only one make the lesson.
			.onConflictDoNothing({ target: lessons.uploadId })
			.returning({ id: lessons.id });
		if (!inserted.length) {
			const winner = await db
				.select({ id: lessons.id })
				.from(lessons)
				.where(eq(lessons.uploadId, uploadId))
				.get();
			return winner
				? { ok: true, lessonId: winner.id, status }
				: { ok: false, error: "publish_failed" };
		}
	}

	// Titles: the original language and any others from the form, else from lesson.json. Without
	// one they keep any earlier titles. It's read once: later changes are made by hand.
	const details = already || input.translations ? null : await readDetails(env, upload);
	const typed = Object.fromEntries(
		Object.entries(input.translations ?? {})
			.filter(([l]) => l !== original && LOCALES.includes(l as never))
			.map(([l, t]) => [
				l,
				{
					title: t.title.trim().slice(0, 140),
					description: t.description.trim().slice(0, 4000) || null,
				},
			]),
	);
	const locales = new Set([
		original,
		...Object.keys(transcripts),
		...Object.keys(typed),
		...Object.keys(details?.title ?? {}),
		...Object.keys(details?.description ?? {}),
	]);
	// Languages removed from an upload before it replaced this lesson's video.
	for (const locale of already ? [] : (m.dropped ?? []))
		if (!locales.has(locale))
			await db
				.delete(lessonTranslations)
				.where(
					and(
						eq(lessonTranslations.lessonId, lessonId),
						eq(lessonTranslations.locale, locale),
					),
				);
	for (const locale of locales) {
		const isOriginal = locale === original;
		const translated: { title?: string; description?: string | null } = typed[locale] ?? {
			...(details?.title[locale] ? { title: details.title[locale] } : {}),
			...(details?.description[locale] ? { description: details.description[locale] } : {}),
		};
		if (!isOriginal && !transcripts[locale] && !translated.title && !translated.description) {
			// Nothing left to say in it: clear what was there, without making an empty row.
			await db
				.update(lessonTranslations)
				.set({ title: "", description: null })
				.where(
					and(
						eq(lessonTranslations.lessonId, lessonId),
						eq(lessonTranslations.locale, locale),
					),
				);
			continue;
		}
		const values = {
			lessonId,
			locale,
			title: isOriginal ? title : (translated.title ?? ""),
			description: isOriginal
				? (input.description?.trim() ?? null)
				: (translated.description ?? null),
			transcript: transcripts[locale] ?? null,
		};
		await db
			.insert(lessonTranslations)
			.values(values)
			.onConflictDoUpdate({
				target: [lessonTranslations.lessonId, lessonTranslations.locale],
				set: isOriginal
					? {
							title: values.title,
							description: values.description,
							transcript: values.transcript,
						}
					: { ...translated, transcript: values.transcript },
			});
	}

	const media: (typeof lessonMedia.$inferInsert)[] = [];
	for (const [locale, path] of Object.entries(m.audio)) {
		media.push({
			lessonId,
			locale,
			kind: "audio",
			key: fileKey(uploadId, path),
			bytes: sizeOf(m, path),
		});
	}
	for (const [locale, path] of Object.entries(m.captions)) {
		media.push({
			lessonId,
			locale,
			kind: "captions",
			key: fileKey(uploadId, path),
			bytes: sizeOf(m, path),
		});
	}
	if (media.length) await db.insert(lessonMedia).values(media);

	const sorted = [...input.chapters]
		.filter((ch) => Number.isFinite(ch.startSec) && ch.startSec >= 0)
		.sort((a, b) => a.startSec - b.startSec);
	// Chapters that were there stay the same rows: exam questions and activity point at them.
	const before = new Set(
		(
			await db
				.select({ id: chapters.id })
				.from(chapters)
				.where(eq(chapters.lessonId, lessonId))
				.all()
		).map((ch) => ch.id),
	);
	for (const [i, ch] of sorted.entries()) {
		const values = {
			position: i,
			startSec: ch.startSec,
			imageKey: ch.file && m.chapters.includes(ch.file) ? fileKey(uploadId, ch.file) : null,
		};
		const chapterId = ch.id && before.delete(ch.id) ? ch.id : crypto.randomUUID();
		if (chapterId === ch.id) {
			await db.update(chapters).set(values).where(eq(chapters.id, chapterId));
			await db
				.delete(chapterTranslations)
				.where(eq(chapterTranslations.chapterId, chapterId));
		} else await db.insert(chapters).values({ id: chapterId, lessonId, ...values });
		const rows = Object.entries(ch.titles)
			.map(([locale, t]) => ({ chapterId, locale, title: t.trim().slice(0, 120) }))
			.filter((r) => r.title && LOCALES.includes(r.locale as never));
		if (rows.length) await db.insert(chapterTranslations).values(rows);
	}
	for (const id of before) await db.delete(chapters).where(eq(chapters.id, id));

	await db
		.update(uploads)
		.set({
			status: "published",
			lessonId,
			courseId: course.id,
			manifest: sql`json_set(${uploads.manifest}, '$.noSpeech', json(${noSpeech ? "true" : "false"}))`,
		})
		.where(eq(uploads.id, uploadId));
	if (m.speech?.pieces.length) {
		await patchManifest(db, uploadId, { "$.speech.pieces": [] });
		await deleteSpeech(env, uploadId);
	}

	if (previousUploadId && previousUploadId !== uploadId) {
		await deleteUploadFiles(env, previousUploadId);
	}
	return { ok: true, lessonId, status, firstPublish };
}

function sizeOf(m: FolderManifest, path: string): number | null {
	return m.files.find((f) => f.path === path)?.size ?? null;
}

/** Deletes every R2 object under an upload. */
export const deleteUploadFiles = (env: AppEnv, uploadId: string) =>
	deletePrefix(env, `uploads/${uploadId}/`);

/** Deletes the sound pieces, once there are captions or they're not needed. */
export const deleteSpeech = (env: AppEnv, uploadId: string) =>
	deletePrefix(env, `uploads/${uploadId}/speech/`);

async function deletePrefix(env: AppEnv, prefix: string): Promise<void> {
	let cursor: string | undefined;
	do {
		const list = await env.FILES.list({ prefix, cursor });
		if (list.objects.length) await env.FILES.delete(list.objects.map((o) => o.key));
		cursor = list.truncated ? list.cursor : undefined;
	} while (cursor);
}

/** Lessons that need no captions, because nobody speaks in them. */
export async function lessonsWithoutSpeech(db: Db): Promise<string[]> {
	const rows = await db
		.select({ id: lessons.id })
		.from(lessons)
		.innerJoin(uploads, eq(uploads.id, lessons.uploadId))
		.where(sql`json_extract(${uploads.manifest}, '$.noSpeech') = 1`)
		.all();
	return rows.map((r) => r.id);
}

/**
 * The latest uploads, without videos that were replaced or whose lesson was deleted. For an editor
 * limited to some courses (`scope`), only those of their courses.
 */
export async function recentUploads(db: Db, scope: string[] | null, limit = 8) {
	return db
		.select({
			id: uploads.id,
			folder: uploads.folder,
			status: uploads.status,
			courseId: uploads.courseId,
			lessonId: uploads.lessonId,
			manifest: uploads.manifest,
			createdAt: uploads.createdAt,
		})
		.from(uploads)
		.where(
			and(
				sql`(${uploads.status} <> 'published' OR EXISTS (SELECT 1 FROM lessons l WHERE l.upload_id = ${uploads.id}))`,
				scope
					? sql`${uploads.courseId} IN (SELECT value FROM json_each(${JSON.stringify(scope)}))`
					: undefined,
			),
		)
		.orderBy(desc(uploads.createdAt))
		.limit(limit)
		.all();
}

export async function courseOptions(db: Db) {
	return db
		.select({ id: courses.id, slug: courses.slug })
		.from(courses)
		.orderBy(asc(courses.position))
		.all();
}
