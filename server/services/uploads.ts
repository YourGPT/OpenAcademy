/**
 * Folder uploads: the admin's browser sends files straight to R2 through presigned URLs, then
 * the folder is checked, reviewed and published as a lesson.
 */
import { and, asc, desc, eq, max, min } from "drizzle-orm";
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
import { createMultipartUpload, presignPut, presignUploadPart, r2KeyPresence } from "../lib/r2";
import { parseVtt, transcriptFromCues } from "../lib/vtt";
import { forgetStreamCopy } from "./video-delivery";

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

export interface StoredManifest extends FolderManifest {
	/** R2 multipart upload IDs by path, to finish them. */
	multipart?: Record<string, string>;
}

export const fileKey = (uploadId: string, path: string) => `uploads/${uploadId}/${path}`;

export async function startUpload(
	env: AppEnv,
	db: Db,
	opts: { courseId: string; files: FolderFile[]; folder?: string; userId: string },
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
	for (const f of manifest.files) {
		const key = fileKey(uploadId, f.path);
		const contentType = contentTypeFor(f.path);
		const target: UploadTarget = { path: f.path, key, size: f.size, contentType };
		if (mode === "worker") {
			target.url = `/api/admin/uploads/${uploadId}/file?path=${encodeURIComponent(f.path)}`;
		} else if (f.size > MULTIPART_THRESHOLD) {
			const r2UploadId = await createMultipartUpload(env, key, contentType);
			const parts = Math.ceil(f.size / PART_SIZE);
			const urls: string[] = [];
			for (let n = 1; n <= parts; n++)
				urls.push(await presignUploadPart(env, key, r2UploadId, n));
			manifest.multipart[f.path] = r2UploadId;
			target.multipart = { uploadId: r2UploadId, partSize: PART_SIZE, urls };
		} else {
			target.url = await presignPut(env, key);
		}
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

export async function getUpload(db: Db, id: string) {
	const row = await db.select().from(uploads).where(eq(uploads.id, id)).get();
	if (!row) return null;
	return { ...row, manifest: row.manifest as unknown as StoredManifest };
}

/** Checks that every file arrived, reads the captions, and marks the folder ready for review. */
export async function finishUpload(
	env: AppEnv,
	db: Db,
	id: string,
	opts: { durationSec?: number | null },
): Promise<{ ok: true; missing: [] } | { ok: false; missing: string[] }> {
	const upload = await getUpload(db, id);
	if (!upload) return { ok: false, missing: ["upload"] };
	const missing: string[] = [];
	for (const f of upload.manifest.files) {
		const head = await env.FILES.head(fileKey(id, f.path));
		if (!head) missing.push(f.path);
	}
	if (missing.length) {
		await db.update(uploads).set({ status: "failed" }).where(eq(uploads.id, id));
		return { ok: false, missing };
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
	file: string | null;
	startSec: number;
	titles: Record<string, string>;
}

export interface PublishInput {
	title: string;
	description?: string;
	courseId: string;
	position: "first" | "last";
	status: "published" | "review" | "draft";
	chapters: ChapterInput[];
	/** Replace this lesson's files, keeping its place, link and learners' progress. */
	replaceLessonId?: string | null;
}

export function slugify(value: string): string {
	const slug = value
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	return slug || "video";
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
): Promise<{ ok: true; lessonId: string; firstPublish?: boolean } | { ok: false; error: string }> {
	const upload = await getUpload(db, uploadId);
	if (!upload) return { ok: false, error: "upload_not_found" };
	if (upload.status !== "ready" && upload.status !== "published")
		return { ok: false, error: "upload_not_ready" };
	const course = await db.select().from(courses).where(eq(courses.id, input.courseId)).get();
	if (!course) return { ok: false, error: "course_not_found" };
	const m = upload.manifest;
	if (!m.video) return { ok: false, error: "missing_video" };
	const title = input.title.trim().slice(0, 140);
	if (!title) return { ok: false, error: "title_required" };
	const original = upload.originalLocale;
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
	let firstPublish = input.status === "published";
	if (lessonId) {
		const existing = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
		if (!existing || existing.courseId !== course.id)
			return { ok: false, error: "lesson_not_found" };
		previousUploadId = existing.uploadId;
		if (existing.publishedAt) firstPublish = false;
		// A new video replaces the old one: its Stream copy is out of date. That includes a copy
		// still starting (claimed, no UID yet): forgetting the claim stops it being saved.
		if (
			(existing.streamUid || existing.streamStatus) &&
			existing.videoKey !== fileKey(uploadId, m.video)
		)
			await forgetStreamCopy(env, db, existing);
		await db.delete(lessonMedia).where(eq(lessonMedia.lessonId, lessonId));
		await db.delete(chapters).where(eq(chapters.lessonId, lessonId));
		await db
			.update(lessons)
			.set({
				status: input.status,
				originalLocale: original,
				durationSec: upload.durationSec,
				videoKey: fileKey(uploadId, m.video),
				posterKey: m.poster ? fileKey(uploadId, m.poster) : null,
				storyboardKey: m.storyboard ? fileKey(uploadId, m.storyboard) : null,
				folder: upload.folder,
				uploadId,
				publishedAt:
					input.status === "published"
						? (existing.publishedAt ?? now)
						: existing.publishedAt,
			})
			.where(eq(lessons.id, lessonId));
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
				status: input.status,
				originalLocale: original,
				durationSec: upload.durationSec,
				videoKey: fileKey(uploadId, m.video),
				posterKey: m.poster ? fileKey(uploadId, m.poster) : null,
				storyboardKey: m.storyboard ? fileKey(uploadId, m.storyboard) : null,
				folder: upload.folder,
				uploadId,
				publishedAt: input.status === "published" ? now : null,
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
				? { ok: true, lessonId: winner.id }
				: { ok: false, error: "publish_failed" };
		}
	}

	// Titles: the original language from the form; other languages keep any earlier titles.
	const locales = new Set([original, ...Object.keys(transcripts)]);
	for (const locale of locales) {
		const isOriginal = locale === original;
		const values = {
			lessonId,
			locale,
			title: isOriginal ? title : "",
			description: isOriginal ? (input.description?.trim() ?? null) : null,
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
					: { transcript: values.transcript },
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
	for (const [i, ch] of sorted.entries()) {
		const chapterId = crypto.randomUUID();
		await db.insert(chapters).values({
			id: chapterId,
			lessonId,
			position: i,
			startSec: ch.startSec,
			imageKey: ch.file && m.chapters.includes(ch.file) ? fileKey(uploadId, ch.file) : null,
		});
		const rows = Object.entries(ch.titles)
			.map(([locale, t]) => ({ chapterId, locale, title: t.trim().slice(0, 120) }))
			.filter((r) => r.title && LOCALES.includes(r.locale as never));
		if (rows.length) await db.insert(chapterTranslations).values(rows);
	}

	await db
		.update(uploads)
		.set({ status: "published", lessonId, courseId: course.id })
		.where(eq(uploads.id, uploadId));

	if (previousUploadId && previousUploadId !== uploadId) {
		await deleteUploadFiles(env, previousUploadId);
	}
	return { ok: true, lessonId, firstPublish };
}

function sizeOf(m: FolderManifest, path: string): number | null {
	return m.files.find((f) => f.path === path)?.size ?? null;
}

/** Deletes every R2 object under an upload. */
export async function deleteUploadFiles(env: AppEnv, uploadId: string): Promise<void> {
	let cursor: string | undefined;
	do {
		const list = await env.FILES.list({ prefix: `uploads/${uploadId}/`, cursor });
		if (list.objects.length) await env.FILES.delete(list.objects.map((o) => o.key));
		cursor = list.truncated ? list.cursor : undefined;
	} while (cursor);
}

export async function recentUploads(db: Db, limit = 8) {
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
