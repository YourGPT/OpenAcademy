/**
 * The admin's content API: courses, lessons, folder uploads, languages and translations.
 * Editors may change content; Owners and Admins everything here.
 */

import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import { Hono } from "hono";
import {
	certificates,
	chapters,
	chapterTranslations,
	courses,
	courseTranslations,
	languages,
	learningPaths,
	lessons,
	lessonTranslations,
	uploads,
} from "../../db/schema";
import { isLocale, LOCALES } from "../../locales";
import { siteOrigin } from "../env";
import { inChunks } from "../lib/chunks";
import { canReachCourse, courseScope } from "../lib/course-access";
import { contentTypeFor, type FolderFile, folderErrors } from "../lib/folder";
import { completeMultipartUpload } from "../lib/r2";
import { getSetting, setSetting } from "../lib/settings";
import { cleanCues } from "../lib/vtt";
import { audit } from "../services/accounts";
import { captionProgress, queueCaptions, readCaptions, saveCaptions } from "../services/captions";
import { issuedCount } from "../services/certificates";
import { freeCourseSlug, keepOldAddress } from "../services/course-address";
import { setCourseCover } from "../services/course-cover";
import { announceVideo, uploadReady, uploadRejected } from "../services/email-events";
import { refreshAllPages } from "../services/pages";
import { abortUnfinished, isPlayed } from "../services/upload-cleanup";
import {
	type ChapterInput,
	deleteUploadFiles,
	fileKey,
	finishUpload,
	getUpload,
	isLost,
	isMaking,
	isRetired,
	publishUpload,
	renewLink,
	type SpeechInput,
	slugify,
	startUpload,
	uploadMode,
} from "../services/uploads";
import { copyToStreamIfOn, queueStreamDelete } from "../services/video-delivery";
import {
	finishFile,
	removeFile,
	removeLanguage,
	startFile,
	type VideoFileKind,
} from "../services/video-files";
import { answer, sentFile } from "./assets";
import { allCourses, courseParam, lessonParam, uploadParam } from "./course-scope";
import { apiError, type HonoEnv, readJson, requirePermission } from "./types";

export const content = new Hono<HonoEnv>();

// Editors limited to some courses change only those.
content.use("/courses/:id", courseParam);
content.use("/courses/:id/*", courseParam);
content.use("/lessons/:id", lessonParam);
content.use("/lessons/:id/*", lessonParam);
content.use("/uploads/:id", uploadParam);
content.use("/uploads/:id/*", uploadParam);
// An old tab can still have a replaced video open: what it sends would be lost. Deleting the upload
// itself is fine.
content.use("/uploads/:id/:change{.+}", async (c, next) => {
	if (c.req.method !== "GET" && (await isRetired(c.get("db"), c.req.param("id"))))
		return apiError(c, 409, "upload_replaced");
	await next();
});

const VISIBILITIES = ["public", "link", "hidden"] as const;
const STATUSES = ["draft", "review", "published"] as const;

// --- Courses ----------------------------------------------------------------------------------

content.post("/courses", requirePermission("courses.edit"), allCourses, async (c) => {
	const body = await readJson<{ title: string; originalLocale: string }>(c);
	const title = String(body?.title ?? "")
		.trim()
		.slice(0, 120);
	if (!title) return apiError(c, 400, "title_required");
	const db = c.get("db");
	const original = isLocale(body?.originalLocale) ? body!.originalLocale! : "en";
	const id = crypto.randomUUID();
	const last = await db
		.select({ p: courses.position })
		.from(courses)
		.orderBy(asc(courses.position))
		.all();
	const slug = await freeCourseSlug(db, title);
	await db.insert(courses).values({
		id,
		slug,
		originalLocale: original,
		visibility: "hidden",
		position: last.length ? Math.max(...last.map((r) => r.p)) + 1 : 0,
		createdBy: c.get("session")!.user.id,
	});
	await db.insert(courseTranslations).values({ courseId: id, locale: original, title });
	await keepOldAddress(db, id, slug);
	await audit(db, c.get("session")!.user.id, "course.create", id, { title });
	return c.json({ ok: true, id });
});

content.patch("/courses/:id", requirePermission("courses.edit"), async (c) => {
	const id = c.req.param("id");
	const body = await readJson<{
		title: string;
		label: string | null;
		description: string | null;
		summary: string | null;
		visibility: (typeof VISIBILITIES)[number];
		newestFirst: boolean;
		pathId: string | null;
		slug: string;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const course = await db.select().from(courses).where(eq(courses.id, id)).get();
	if (!course) return apiError(c, 404, "not_found");

	// Check the text first, so a refused save changes nothing.
	if (body.title !== undefined && !String(body.title).trim())
		return apiError(c, 400, "title_required");
	const patch: Partial<typeof courses.$inferInsert> = {};
	if (body.visibility !== undefined) {
		if (!VISIBILITIES.includes(body.visibility)) return apiError(c, 400, "invalid_visibility");
		patch.visibility = body.visibility;
	}
	if (body.newestFirst !== undefined) patch.newestFirst = body.newestFirst === true;
	if (body.pathId !== undefined) {
		if (body.pathId) {
			const path = await db
				.select()
				.from(learningPaths)
				.where(eq(learningPaths.id, body.pathId))
				.get();
			if (!path) return apiError(c, 400, "invalid_path");
		}
		patch.pathId = body.pathId || null;
	}
	if (body.slug !== undefined) {
		if (!slugify(String(body.slug), "")) return apiError(c, 400, "address_required");
		patch.slug = await freeCourseSlug(db, String(body.slug), id);
	}
	if (Object.keys(patch).length) await db.update(courses).set(patch).where(eq(courses.id, id));
	if (patch.slug && patch.slug !== course.slug)
		await keepOldAddress(db, id, patch.slug, course.slug);

	const text: Partial<typeof courseTranslations.$inferInsert> = {};
	if (body.title !== undefined) {
		const title = String(body.title).trim().slice(0, 120);
		if (!title) return apiError(c, 400, "title_required");
		text.title = title;
	}
	if (body.label !== undefined)
		text.label = body.label ? String(body.label).trim().slice(0, 40) : null;
	if (body.summary !== undefined)
		text.summary = body.summary ? String(body.summary).trim().slice(0, 300) : null;
	if (body.description !== undefined)
		text.description = body.description ? String(body.description).trim().slice(0, 4000) : null;
	if (Object.keys(text).length) {
		const existing = await db
			.select()
			.from(courseTranslations)
			.where(
				and(
					eq(courseTranslations.courseId, id),
					eq(courseTranslations.locale, course.originalLocale),
				),
			)
			.get();
		await db
			.insert(courseTranslations)
			.values({
				courseId: id,
				locale: course.originalLocale,
				title: existing?.title ?? course.slug,
				...text,
			})
			.onConflictDoUpdate({
				target: [courseTranslations.courseId, courseTranslations.locale],
				set: text,
			});
	}
	await audit(db, c.get("session")!.user.id, "course.update", id, { ...patch, ...text });
	return c.json({ ok: true, slug: patch.slug ?? course.slug });
});

content.delete("/courses/:id", requirePermission("courses.edit"), async (c) => {
	const id = c.req.param("id");
	const db = c.get("db");
	const count = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.courseId, id))
		.all();
	if (count.length) return apiError(c, 409, "course_has_videos");
	// Certificates go with their course, and their public links with them. The check is part of the
	// delete, so one issued at this moment counts too.
	const issued = db
		.select({ id: certificates.id })
		.from(certificates)
		.where(eq(certificates.courseId, id));
	const [deleted] = await db
		.delete(courses)
		.where(and(eq(courses.id, id), notExists(issued)))
		.returning({ coverKey: courses.coverKey });
	const kept = await issuedCount(db, id);
	if (kept) return apiError(c, 409, "course_has_certificates", { certificates: kept });
	if (deleted?.coverKey) await c.env.FILES.delete(deleted.coverKey);
	await audit(db, c.get("session")!.user.id, "course.delete", id);
	return c.json({ ok: true });
});

/** The course's cover, as form data. */
content.put("/courses/:id/cover", requirePermission("courses.edit"), (c) =>
	answer(c, async () => {
		const { bytes } = await sentFile(c);
		const actor = c.get("session")!.user.id;
		return (await setCourseCover(c.env, c.get("db"), c.req.param("id"), bytes, actor))
			? {}
			: null;
	}),
);

content.delete("/courses/:id/cover", requirePermission("courses.edit"), async (c) => {
	const actor = c.get("session")!.user.id;
	const found = await setCourseCover(c.env, c.get("db"), c.req.param("id"), null, actor);
	return found ? c.json({ ok: true }) : apiError(c, 404, "not_found");
});

/** New order of a course's videos, top to bottom as shown. */
content.post("/courses/:id/order", requirePermission("courses.edit"), async (c) => {
	const id = c.req.param("id");
	const body = await readJson<{ lessonIds: string[] }>(c);
	const ids = Array.isArray(body?.lessonIds) ? body!.lessonIds!.map(String) : [];
	const db = c.get("db");
	const course = await db.select().from(courses).where(eq(courses.id, id)).get();
	if (!course) return apiError(c, 404, "not_found");
	const own = await db
		.select({ id: lessons.id })
		.from(lessons)
		.where(eq(lessons.courseId, id))
		.all();
	if (ids.length !== own.length || !own.every((l) => ids.includes(l.id))) {
		return apiError(c, 400, "order_mismatch");
	}
	// Shown newest first means the list is stored in reverse.
	const stored = course.newestFirst ? [...ids].reverse() : ids;
	for (const [position, lessonId] of stored.entries()) {
		await db.update(lessons).set({ position }).where(eq(lessons.id, lessonId));
	}
	return c.json({ ok: true });
});

// --- Lessons ----------------------------------------------------------------------------------

content.patch("/lessons/:id", requirePermission("courses.edit"), async (c) => {
	const id = c.req.param("id");
	const body = await readJson<{
		status: (typeof STATUSES)[number];
		title: string;
		description: string | null;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const lesson = await db.select().from(lessons).where(eq(lessons.id, id)).get();
	if (!lesson) return apiError(c, 404, "not_found");
	if (body.status !== undefined) {
		if (!STATUSES.includes(body.status)) return apiError(c, 400, "invalid_status");
		await db
			.update(lessons)
			.set({
				status: body.status,
				publishedAt:
					body.status === "published"
						? (lesson.publishedAt ?? new Date())
						: lesson.publishedAt,
			})
			.where(eq(lessons.id, id));
		if (body.status === "published" && lesson.status !== "published")
			await copyToStreamIfOn(c.env, db, id, siteOrigin(c.env, c.req.raw));
		if (body.status === "published" && !lesson.publishedAt) await announceVideo(c.env, id);
	}
	if (body.title !== undefined || body.description !== undefined) {
		const set: Partial<typeof lessonTranslations.$inferInsert> = {};
		if (body.title !== undefined) {
			const title = String(body.title).trim().slice(0, 140);
			if (!title) return apiError(c, 400, "title_required");
			set.title = title;
		}
		if (body.description !== undefined) set.description = body.description?.trim() || null;
		await db
			.insert(lessonTranslations)
			.values({ lessonId: id, locale: lesson.originalLocale, title: set.title ?? "", ...set })
			.onConflictDoUpdate({
				target: [lessonTranslations.lessonId, lessonTranslations.locale],
				set,
			});
	}
	await audit(
		db,
		c.get("session")!.user.id,
		"lesson.update",
		id,
		body as Record<string, unknown>,
	);
	return c.json({ ok: true });
});

content.delete("/lessons/:id", requirePermission("courses.edit"), async (c) => {
	const id = c.req.param("id");
	const db = c.get("db");
	const lesson = await db.select().from(lessons).where(eq(lessons.id, id)).get();
	if (!lesson) return apiError(c, 404, "not_found");
	await db.delete(lessons).where(eq(lessons.id, id));
	// Its copy on Stream goes too (R2's files go below).
	if (lesson.streamUid) await queueStreamDelete(c.env, lesson.streamUid, lesson.streamAccount);
	// Only when no other lesson still plays these files (older data could share an upload).
	const sharing = lesson.uploadId
		? await db
				.select({ id: lessons.id })
				.from(lessons)
				.where(eq(lessons.uploadId, lesson.uploadId))
				.get()
		: null;
	if (lesson.uploadId && !sharing)
		c.executionCtx.waitUntil(deleteUploadFiles(c.env, lesson.uploadId));
	await audit(db, c.get("session")!.user.id, "lesson.delete", id);
	return c.json({ ok: true });
});

// --- Uploads: a folder, or one MP4 -------------------------------------------------------------

content.get("/uploads/mode", requirePermission("videos.publish"), (c) =>
	c.json({ ok: true, mode: uploadMode(c.env) }),
);

/** Checks the folder's file list and returns where to upload each file. */
content.post("/uploads", requirePermission("videos.publish"), async (c) => {
	const body = await readJson<{
		courseId: string;
		folder: string;
		files: FolderFile[];
		/** The video's sound, when it has no captions for its own language. */
		speech: SpeechInput;
		replaceLessonId: string | null;
	}>(c);
	const files = Array.isArray(body?.files)
		? body!.files!.map((f) => ({
				path: String(f?.path ?? ""),
				size: Math.max(0, Number(f?.size) || 0),
			}))
		: [];
	if (!files.length) return apiError(c, 400, "no_files");
	if (!canReachCourse(c.get("session")!.user, String(body?.courseId ?? "")))
		return apiError(c, 403, "not_your_course");
	const result = await startUpload(c.env, c.get("db"), {
		courseId: String(body?.courseId ?? ""),
		folder: body?.folder ? String(body.folder).slice(0, 120) : undefined,
		files,
		userId: c.get("session")!.user.id,
		speech: Array.isArray(body?.speech?.pieces)
			? { pieces: body!.speech!.pieces!, problem: body!.speech!.problem }
			: undefined,
		replaceLessonId: body?.replaceLessonId ? String(body.replaceLessonId) : null,
	});
	if (!result.ok) {
		const status =
			result.error === "course_not_found" ? 404 : result.error === "uploads_off" ? 409 : 422;
		if (result.error === "folder_problems" && result.manifest)
			await uploadRejected(c.env, c.get("db"), {
				folder: result.manifest.folder,
				courseId: String(body?.courseId ?? ""),
				problems: folderErrors(result.manifest).map((p) =>
					p.path ? `${p.path}: ${p.message}` : p.message,
				),
			});
		return apiError(c, status, result.error, { manifest: result.manifest });
	}
	const { ok: _ok, ...rest } = result;
	return c.json({ ok: true, ...rest });
});

/** Local development only: the browser sends each file through the Worker into the local bucket. */
content.put("/uploads/:id/file", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload || uploadMode(c.env) !== "worker") return apiError(c, 404, "not_found");
	const path = c.req.query("path") ?? "";
	const expected =
		upload.status === "uploading"
			? [...upload.manifest.files, ...(upload.manifest.speech?.pieces ?? [])].map(
					(f) => f.path,
				)
			: Object.keys(upload.manifest.pending ?? {});
	if (!expected.includes(path)) return apiError(c, 400, "unknown_file");
	await c.env.FILES.put(fileKey(upload.id, path), await c.req.arrayBuffer(), {
		httpMetadata: { contentType: contentTypeFor(path) },
	});
	return c.json({ ok: true });
});

/** A new link for a file or part that's still to be sent, because the first ones run out. */
content.post("/uploads/:id/link", requirePermission("videos.publish"), async (c) => {
	const upload = await getUpload(c.get("db"), c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	const body = await readJson<{ path: string; part: number | null }>(c);
	const part = body?.part == null ? null : Number(body.part);
	const url = await renewLink(c.env, upload, String(body?.path ?? ""), part);
	return url ? c.json({ ok: true, url }) : apiError(c, 400, "unknown_file");
});

content.post("/uploads/:id/complete", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const id = c.req.param("id");
	const upload = await getUpload(db, id);
	if (!upload) return apiError(c, 404, "not_found");
	const body = await readJson<{
		durationSec: number;
		parts: Record<string, { partNumber: number; etag: string }[]>;
	}>(c);
	for (const [path, r2UploadId] of Object.entries(upload.manifest.multipart ?? {})) {
		const parts = body?.parts?.[path];
		if (!Array.isArray(parts) || !parts.length)
			return apiError(c, 400, "missing_parts", { path });
		try {
			await completeMultipartUpload(c.env, fileKey(id, path), r2UploadId, parts);
		} catch (error) {
			return apiError(c, 422, "multipart_failed", { path, message: String(error) });
		}
	}
	const done = await finishUpload(c.env, db, id, {
		durationSec: Number(body?.durationSec) || null,
	});
	if (!done.ok) {
		await uploadRejected(c.env, db, {
			folder: upload.folder,
			courseId: upload.courseId,
			problems: [
				...done.missing.map((path) => `${path}: This file is missing. It didn't arrive.`),
				...done.tooLarge.map((path) => `${path}: This file is larger than it should be.`),
			],
		});
		return done.missing.length
			? apiError(c, 422, "files_missing", { missing: done.missing })
			: apiError(c, 422, "files_too_large", { files: done.tooLarge });
	}
	// The "ready for review" email waits for the captions, if they still have to be made.
	if (upload.manifest.speech?.pieces.length) await queueCaptions(c.env, db, id);
	else await uploadReady(c.env, db, upload);
	return c.json({ ok: true, uploadId: id });
});

/** How far the captions are, for the review page. */
content.get("/uploads/:id/captions", requirePermission("videos.publish"), async (c) => {
	const upload = await getUpload(c.get("db"), c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	return c.json({ ok: true, ...captionProgress(upload.manifest) });
});

content.get("/uploads/:id/captions/:locale", requirePermission("videos.publish"), async (c) => {
	const upload = await getUpload(c.get("db"), c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	return c.json({ ok: true, cues: await readCaptions(c.env, upload, c.req.param("locale")) });
});

/** Saves one language's captions as edited. For a published video, learners get them at once. */
content.put("/uploads/:id/captions/:locale", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload || (upload.status !== "ready" && upload.status !== "published"))
		return apiError(c, 404, "not_found");
	const locale = c.req.param("locale");
	if (!isLocale(locale)) return apiError(c, 400, "invalid_language");
	if (locale === upload.originalLocale && isMaking(upload.manifest) && !isLost(upload.manifest))
		return apiError(c, 409, "captions_in_progress");
	const cues = cleanCues((await readJson<{ cues: unknown }>(c))?.cues);
	if (!cues.length) return apiError(c, 400, "no_captions");
	await saveCaptions(c.env, db, upload, locale, cues);
	await audit(db, c.get("session")!.user.id, "captions.edit", upload.id, { locale });
	return c.json({ ok: true, cues });
});

/** Another try, after it failed or went quiet. */
content.post("/uploads/:id/captions/retry", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	const m = upload.manifest;
	if (upload.status !== "ready" || !m.speech?.pieces.length || m.captions[upload.originalLocale])
		return apiError(c, 409, "nothing_to_make");
	if (m.speech.status !== "failed" && !isLost(m)) return apiError(c, 409, "captions_in_progress");
	await queueCaptions(c.env, db, upload.id);
	return c.json({ ok: true });
});

// One file at a time, before or after publishing. For a published video, learners get it at once.

const FILE_KINDS: readonly VideoFileKind[] = ["audio", "poster", "chapter"];

/** Where to send a new audio track, cover or chapter picture. */
content.post("/uploads/:id/files", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	const body = await readJson<{
		kind: VideoFileKind;
		locale: string;
		name: string;
		size: number;
		label: string;
		durationSec: number;
	}>(c);
	if (!FILE_KINDS.includes(body?.kind as never)) return apiError(c, 400, "invalid_kind");
	const started = await startFile(c.env, db, upload, {
		kind: body!.kind!,
		locale: body?.locale ? String(body.locale) : null,
		name: String(body?.name ?? ""),
		size: Number(body?.size) || 0,
		label: body?.label ? String(body.label) : undefined,
		durationSec: Number(body?.durationSec) || undefined,
	});
	if (!started.ok) return fileError(c, started.error);
	return c.json({ ok: true, target: started.target });
});

/** The file has arrived: use it. */
content.post("/uploads/:id/files/done", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	const body = await readJson<{
		path: string;
		parts: { partNumber: number; etag: string }[];
	}>(c);
	const done = await finishFile(
		c.env,
		db,
		upload,
		String(body?.path ?? ""),
		Array.isArray(body?.parts) ? body!.parts! : undefined,
	);
	if (!done.ok) return fileError(c, done.error);
	await audit(db, c.get("session")!.user.id, "video.file_add", upload.id, {
		kind: done.kind,
		locale: done.locale,
	});
	return c.json({ ok: true, path: done.path });
});

for (const kind of ["audio", "captions", "poster"] as const) {
	const path = kind === "poster" ? "/uploads/:id/poster" : `/uploads/:id/${kind}/:locale`;
	content.delete(path, requirePermission("videos.publish"), async (c) => {
		const db = c.get("db");
		const upload = await getUpload(db, c.req.param("id") ?? "");
		if (!upload) return apiError(c, 404, "not_found");
		const locale = c.req.param("locale");
		const removed = await removeFile(c.env, db, upload, kind, locale);
		if (!removed.ok) return fileError(c, removed.error);
		await audit(db, c.get("session")!.user.id, "video.file_remove", upload.id, {
			kind,
			locale: locale ?? null,
		});
		return c.json({ ok: true });
	});
}

/** A whole language: its audio, captions and titles. */
content.delete("/uploads/:id/languages/:locale", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	const locale = c.req.param("locale");
	const removed = await removeLanguage(c.env, db, upload, locale);
	if (!removed.ok) return fileError(c, removed.error);
	await audit(db, c.get("session")!.user.id, "video.language_remove", upload.id, { locale });
	return c.json({ ok: true });
});

function fileError(c: Parameters<typeof apiError>[0], error: string) {
	const status = error === "not_found" ? 404 : error === "uploads_off" ? 409 : 400;
	return apiError(c, status, error);
}

content.post("/uploads/:id/publish", requirePermission("videos.publish"), async (c) => {
	const body = await readJson<{
		title: string;
		description: string;
		courseId: string;
		position: "first" | "last";
		status: (typeof STATUSES)[number] | "same";
		chapters: ChapterInput[];
		translations: Record<string, { title: string; description: string }>;
		replaceLessonId: string | null;
		noSpeech: boolean;
	}>(c);
	if (!body) return apiError(c, 400, "invalid_body");
	// The middleware checked the upload's course; the course it's published into must be theirs too.
	if (!canReachCourse(c.get("session")!.user, String(body.courseId ?? "")))
		return apiError(c, 403, "not_your_course");
	const db = c.get("db");
	const asked =
		body.status === "same" || STATUSES.includes(body.status as never) ? body.status! : "review";
	const result = await publishUpload(c.env, db, c.req.param("id"), {
		title: String(body.title ?? ""),
		description: body.description ? String(body.description) : undefined,
		courseId: String(body.courseId ?? ""),
		position: body.position === "last" ? "last" : "first",
		status: asked,
		translations:
			body.translations && typeof body.translations === "object"
				? Object.fromEntries(
						Object.entries(body.translations).map(([l, t]) => [
							l,
							{
								title: String(t?.title ?? ""),
								description: String(t?.description ?? ""),
							},
						]),
					)
				: undefined,
		chapters: Array.isArray(body.chapters)
			? body.chapters.map((ch) => ({
					id: ch?.id ? String(ch.id) : null,
					file: ch?.file ? String(ch.file) : null,
					startSec: Number(ch?.startSec),
					titles: Object.fromEntries(
						Object.entries(ch?.titles ?? {}).map(([k, v]) => [k, String(v ?? "")]),
					),
				}))
			: [],
		replaceLessonId: body.replaceLessonId ? String(body.replaceLessonId) : null,
		noSpeech: body.noSpeech === true,
	});
	if (!result.ok) {
		const conflict = result.error === "upload_replaced" || result.error === "lesson_changed";
		const code = result.error.endsWith("not_found") ? 404 : conflict ? 409 : 400;
		return apiError(c, code, result.error);
	}
	const { status } = result;
	if (result.firstPublish) await announceVideo(c.env, result.lessonId);
	// With Stream on, the published video is copied there; it plays from R2 until it's ready.
	await copyToStreamIfOn(c.env, db, result.lessonId, siteOrigin(c.env, c.req.raw));
	await audit(db, c.get("session")!.user.id, "lesson.publish", result.lessonId, { status });
	return c.json({ ok: true, lessonId: result.lessonId });
});

content.delete("/uploads/:id", requirePermission("videos.publish"), async (c) => {
	const db = c.get("db");
	const upload = await getUpload(db, c.req.param("id"));
	if (!upload) return apiError(c, 404, "not_found");
	// What's left of a replaced or deleted video can go. One a lesson plays can't.
	if (await isPlayed(db, upload.id)) return apiError(c, 409, "already_published");
	await db.delete(uploads).where(eq(uploads.id, upload.id));
	c.executionCtx.waitUntil(
		abortUnfinished(c.env, upload).then(() => deleteUploadFiles(c.env, upload.id)),
	);
	return c.json({ ok: true });
});

// --- Languages and translations ---------------------------------------------------------------

/** Which languages learners can choose, and the default (served at the root of the site). */
// Which languages the academy offers is academy-wide: editors limited to some courses can't change it.
content.put("/languages", requirePermission("languages.edit"), allCourses, async (c) => {
	const body = await readJson<{ enabled: string[]; defaultLocale: string }>(c);
	const enabled = Array.isArray(body?.enabled)
		? [...new Set(body!.enabled!.filter(isLocale))]
		: [];
	const def = body?.defaultLocale;
	if (!isLocale(def) || !enabled.includes(def)) return apiError(c, 400, "invalid_default");
	const db = c.get("db");
	await db.delete(languages);
	const order = [def, ...LOCALES.filter((l) => l !== def)];
	await db.insert(languages).values(
		order.map((code, position) => ({
			code,
			enabled: enabled.includes(code),
			isDefault: code === def,
			position,
		})),
	);
	await audit(db, c.get("session")!.user.id, "languages.update", null, { enabled, def });
	// Published pages are resolved per language: a language turned on gets its version.
	await refreshAllPages(c.env, db);
	return c.json({ ok: true });
});

content.put("/languages/settings", requirePermission("languages.edit"), allCourses, async (c) => {
	const body = await readJson<{ fallback: string; matchBrowser: boolean; keepProgress: boolean }>(
		c,
	);
	if (!body) return apiError(c, 400, "invalid_body");
	const db = c.get("db");
	const userId = c.get("session")!.user.id;
	if (body.fallback !== undefined) {
		if (!["captions", "hide", "original"].includes(String(body.fallback))) {
			return apiError(c, 400, "invalid_fallback");
		}
		await setSetting(db, "languages.fallback", body.fallback as "captions", userId);
	}
	const options = await getSetting(db, "languages.options");
	if (typeof body.matchBrowser === "boolean") options.matchBrowser = body.matchBrowser;
	if (typeof body.keepProgress === "boolean") options.keepProgress = body.keepProgress;
	await setSetting(db, "languages.options", options, userId);
	return c.json({ ok: true });
});

/** Hand translations of course, video and chapter titles. An empty title falls back to the original. */
content.put("/translations", requirePermission("languages.edit"), async (c) => {
	const body = await readJson<{
		locale: string;
		courses: { id: string; title: string; label?: string; description?: string }[];
		lessons: { id: string; title: string; description?: string }[];
		chapters: { id: string; title: string }[];
	}>(c);
	const locale = body?.locale;
	if (!isLocale(locale)) return apiError(c, 400, "invalid_locale");
	const db = c.get("db");
	const scope = courseScope(c.get("session")!.user);
	if (scope && body) {
		// Editors limited to some courses translate only those.
		const inScope = (
			await db.select({ id: lessons.id, courseId: lessons.courseId }).from(lessons).all()
		)
			.filter((l) => scope.includes(l.courseId))
			.map((l) => l.id);
		const chaptersInScope = inScope.length
			? (
					await inChunks(inScope, (chunk) =>
						db
							.select({ id: chapters.id })
							.from(chapters)
							.where(inArray(chapters.lessonId, chunk))
							.all(),
					)
				).map((ch) => ch.id)
			: [];
		body.courses = (body.courses ?? []).filter((x) => scope.includes(x.id));
		body.lessons = (body.lessons ?? []).filter((x) => inScope.includes(x.id));
		body.chapters = (body.chapters ?? []).filter((x) => chaptersInScope.includes(x.id));
	}
	const clean = (v: unknown, n: number) =>
		String(v ?? "")
			.trim()
			.slice(0, n);
	const originals = new Map(
		(
			await db
				.select({ id: courses.id, original: courses.originalLocale })
				.from(courses)
				.all()
		).map((r) => [r.id, r.original]),
	);
	for (const row of body?.courses ?? []) {
		const title = clean(row.title, 120);
		if (!originals.has(row.id)) continue;
		// The original language's title is edited on the course, never removed here.
		if (!title && originals.get(row.id) === locale) continue;
		if (!title) {
			await db
				.delete(courseTranslations)
				.where(
					and(
						eq(courseTranslations.courseId, row.id),
						eq(courseTranslations.locale, locale),
					),
				);
			continue;
		}
		const set = {
			title,
			label: clean(row.label, 40) || null,
			description: clean(row.description, 4000) || null,
		};
		await db
			.insert(courseTranslations)
			.values({ courseId: row.id, locale, ...set })
			.onConflictDoUpdate({
				target: [courseTranslations.courseId, courseTranslations.locale],
				set,
			});
	}
	for (const row of body?.lessons ?? []) {
		const set = {
			title: clean(row.title, 140),
			description: clean(row.description, 4000) || null,
		};
		await db
			.insert(lessonTranslations)
			.values({ lessonId: row.id, locale, ...set })
			.onConflictDoUpdate({
				target: [lessonTranslations.lessonId, lessonTranslations.locale],
				set,
			});
	}
	const chapterIds = (body?.chapters ?? []).map((ch) => String(ch.id));
	if (chapterIds.length) {
		const known = await inChunks(chapterIds, (chunk) =>
			db.select({ id: chapters.id }).from(chapters).where(inArray(chapters.id, chunk)).all(),
		);
		for (const row of body?.chapters ?? []) {
			if (!known.some((k) => k.id === row.id)) continue;
			const title = clean(row.title, 120);
			if (!title) {
				await db
					.delete(chapterTranslations)
					.where(
						and(
							eq(chapterTranslations.chapterId, row.id),
							eq(chapterTranslations.locale, locale),
						),
					);
			} else {
				await db
					.insert(chapterTranslations)
					.values({ chapterId: row.id, locale, title })
					.onConflictDoUpdate({
						target: [chapterTranslations.chapterId, chapterTranslations.locale],
						set: { title },
					});
			}
		}
	}
	await audit(db, c.get("session")!.user.id, "translations.update", null, { locale });
	return c.json({ ok: true });
});
