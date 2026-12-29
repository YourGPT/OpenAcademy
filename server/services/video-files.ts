/**
 * Changing a video's files one at a time, before or after it's published: another language's
 * audio, captions, the cover and chapter pictures.
 *
 * A new file always gets a new name. The lesson moves to it once it has arrived, and only then is
 * the old one deleted, so learners never get half a file or a mix of two from their cache.
 */
import { and, eq, inArray } from "drizzle-orm";
import {
	chapters,
	chapterTranslations,
	lessonMedia,
	lessons,
	lessonTranslations,
} from "../../db/schema";
import { isLocale } from "../../locales";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { type FolderFile, MAX_FILE_BYTES } from "../lib/folder";
import { completeMultipartUpload } from "../lib/r2";
import {
	fileKey,
	type getUpload,
	setLessonMedia,
	slugify,
	type UploadTarget,
	uploadMode,
	uploadTarget,
} from "./uploads";

type Upload = NonNullable<Awaited<ReturnType<typeof getUpload>>>;
type Failed = { ok: false; error: string };

export type VideoFileKind = "audio" | "poster" | "chapter";

/** A file someone started sending. It isn't part of the video until it has arrived. */
export interface PendingFile {
	kind: VideoFileKind;
	locale: string | null;
	/** R2's multipart upload ID, for a large file. */
	multipart: string | null;
	/** What the browser said, which is what the limit was checked against. */
	size?: number;
	at: number;
	/** What the file was called and how long it is, to show which one is there. */
	name?: string;
	durationSec?: number;
}

const PICTURES = ["webp", "png", "jpg", "jpeg"];
/** Files that never arrived are cleared after a day. */
const ABANDONED_AFTER = 24 * 3_600_000;

const editable = (upload: Upload) => upload.status === "ready" || upload.status === "published";

const lessonOf = (db: Db, uploadId: string) =>
	db.select({ id: lessons.id }).from(lessons).where(eq(lessons.uploadId, uploadId)).get();

/**
 * Changes the manifest and its file list in one go, so two people editing can't undo each other.
 * Paths into the JSON are ours, never someone's input.
 */
async function changeManifest(
	db: Db,
	id: string,
	change: {
		set?: Record<string, unknown>;
		unset?: string[];
		/** Files that are gone. */
		drop?: string[];
		add?: FolderFile;
	},
): Promise<void> {
	const set = Object.entries({
		...change.set,
		...(change.add ? { "$.files[#]": change.add } : {}),
	});
	const unset = (change.unset ?? []).map((p) => `, '${p}'`).join("");
	const values = set.map(([p], i) => `, '${p}', json(?${i + 3})`).join("");
	const { $client: d1 } = db;
	await d1.batch([
		d1
			.prepare(
				`UPDATE uploads SET manifest = json_set(json_remove(manifest${unset}),
					'$.files', json((SELECT json_group_array(json(value)) FROM json_each(manifest, '$.files')
						WHERE json_extract(value, '$.path') NOT IN (SELECT value FROM json_each(?2))))${values}),
					updated_at = ?${set.length + 3}
				WHERE id = ?1`,
			)
			.bind(
				id,
				JSON.stringify(change.drop ?? []),
				...set.map(([, v]) => JSON.stringify(v)),
				Date.now(),
			),
		d1
			.prepare(
				`UPDATE uploads SET manifest = json_set(manifest,
					'$.fileCount', json_array_length(manifest, '$.files'),
					'$.totalBytes', (SELECT COALESCE(SUM(json_extract(value, '$.size')), 0) FROM json_each(manifest, '$.files')))
				WHERE id = ?1`,
			)
			.bind(id),
	]);
}

const pendingPath = (path: string) => `$.pending."${path}"`;

/** Says where to send a new file. finishFile() then makes it part of the video. */
export async function startFile(
	env: AppEnv,
	db: Db,
	upload: Upload,
	input: {
		kind: VideoFileKind;
		locale?: string | null;
		name: string;
		size: number;
		/** The name to show, when the browser made this file from another one. */
		label?: string;
		durationSec?: number;
	},
): Promise<{ ok: true; target: UploadTarget } | Failed> {
	if (!editable(upload)) return { ok: false, error: "not_found" };
	const mode = uploadMode(env);
	if (mode === "off") return { ok: false, error: "uploads_off" };
	if (!(input.size > 0)) return { ok: false, error: "empty_file" };
	if (input.size > MAX_FILE_BYTES) return { ok: false, error: "too_large" };
	const dot = input.name.lastIndexOf(".");
	const ext = input.name.slice(dot + 1).toLowerCase();
	const unique = crypto.randomUUID().slice(0, 8);
	let path: string;
	if (input.kind === "audio") {
		if (!isLocale(input.locale)) return { ok: false, error: "invalid_language" };
		// The original language's sound is the video's own.
		if (input.locale === upload.originalLocale)
			return { ok: false, error: "original_language" };
		if (ext !== "m4a") return { ok: false, error: "wrong_type" };
		path = `audio/${input.locale}-${unique}.m4a`;
	} else {
		if (!PICTURES.includes(ext)) return { ok: false, error: "wrong_type" };
		path =
			input.kind === "poster"
				? `poster-${unique}.${ext}`
				: `chapters/${slugify(input.name.slice(0, dot))}-${unique}.${ext}`;
	}
	const target = await uploadTarget(env, mode, upload.id, { path, size: input.size });
	const old = Object.entries(upload.manifest.pending ?? {})
		.filter(([, p]) => Date.now() - p.at > ABANDONED_AFTER)
		.map(([p]) => p);
	if (old.length) await env.FILES.delete(old.map((p) => fileKey(upload.id, p)));
	const pending: PendingFile = {
		kind: input.kind,
		locale: input.kind === "audio" ? input.locale! : null,
		multipart: target.multipart?.uploadId ?? null,
		size: input.size,
		at: Date.now(),
		name: (input.label || input.name).slice(0, 120),
		...(input.durationSec && input.durationSec > 0 ? { durationSec: input.durationSec } : {}),
	};
	await changeManifest(db, upload.id, {
		unset: old.map(pendingPath),
		set: { [pendingPath(path)]: pending },
	});
	return { ok: true, target };
}

/** The file has arrived: the video, and its lesson if there is one, use it from now on. */
export async function finishFile(
	env: AppEnv,
	db: Db,
	upload: Upload,
	path: string,
	parts?: { partNumber: number; etag: string }[],
): Promise<{ ok: true; path: string; kind: VideoFileKind; locale: string | null } | Failed> {
	const m = upload.manifest;
	const pending = Object.hasOwn(m.pending ?? {}, path) ? m.pending![path] : null;
	if (!pending || !editable(upload)) return { ok: false, error: "not_found" };
	const key = fileKey(upload.id, path);
	if (pending.multipart) {
		if (!parts?.length) return { ok: false, error: "missing_parts" };
		try {
			await completeMultipartUpload(env, key, pending.multipart, parts);
		} catch (error) {
			console.error("Couldn't finish the upload", error);
			return { ok: false, error: "multipart_failed" };
		}
	}
	const head = await env.FILES.head(key);
	if (!head?.size) return { ok: false, error: "files_missing" };
	if (head.size > (pending.size ?? MAX_FILE_BYTES)) {
		await env.FILES.delete(key);
		await changeManifest(db, upload.id, { unset: [pendingPath(path)] });
		return { ok: false, error: "too_large" };
	}

	const { kind, locale } = pending;
	const old = kind === "audio" ? m.audio[locale!] : kind === "poster" ? m.poster : null;
	await changeManifest(db, upload.id, {
		unset: [pendingPath(path)],
		drop: old ? [old] : [],
		add: { path, size: head.size, name: pending.name, durationSec: pending.durationSec },
		set:
			kind === "audio"
				? { [`$.audio."${locale}"`]: path }
				: kind === "poster"
					? { "$.poster": path }
					: { "$.chapters[#]": path },
	});
	const lesson = await lessonOf(db, upload.id);
	if (lesson && kind === "audio")
		await setLessonMedia(db, lesson.id, "audio", locale!, key, head.size);
	if (lesson && kind === "poster")
		await db.update(lessons).set({ posterKey: key }).where(eq(lessons.id, lesson.id));
	if (old) await env.FILES.delete(fileKey(upload.id, old));
	return { ok: true, path, kind, locale };
}

/** Takes one language's audio or captions, or the cover, out of the video and its lesson. */
export async function removeFile(
	env: AppEnv,
	db: Db,
	upload: Upload,
	kind: "audio" | "captions" | "poster",
	locale?: string,
): Promise<{ ok: true } | Failed> {
	const m = upload.manifest;
	if (!editable(upload)) return { ok: false, error: "not_found" };
	if (kind !== "poster" && !isLocale(locale)) return { ok: false, error: "invalid_language" };
	// A video needs its own language's captions. They can be changed, not removed.
	if (kind === "captions" && locale === upload.originalLocale)
		return { ok: false, error: "original_language" };
	const path = kind === "poster" ? m.poster : m[kind][locale!];
	if (!path) return { ok: false, error: "not_found" };
	await changeManifest(db, upload.id, {
		drop: [path],
		...(kind === "poster"
			? { set: { "$.poster": null } }
			: { unset: [`$.${kind}."${locale}"`] }),
	});
	const lesson = await lessonOf(db, upload.id);
	if (lesson && kind === "poster")
		await db.update(lessons).set({ posterKey: null }).where(eq(lessons.id, lesson.id));
	if (lesson && kind !== "poster") await removeLessonMedia(db, lesson.id, locale!, [kind]);
	if (lesson && kind === "captions")
		await db
			.update(lessonTranslations)
			.set({ transcript: null })
			.where(
				and(
					eq(lessonTranslations.lessonId, lesson.id),
					eq(lessonTranslations.locale, locale!),
				),
			);
	await env.FILES.delete(fileKey(upload.id, path));
	return { ok: true };
}

/** Takes a whole language out: its audio, captions, title, description and chapter titles. */
export async function removeLanguage(
	env: AppEnv,
	db: Db,
	upload: Upload,
	locale: string,
): Promise<{ ok: true } | Failed> {
	const m = upload.manifest;
	if (!editable(upload)) return { ok: false, error: "not_found" };
	if (!isLocale(locale)) return { ok: false, error: "invalid_language" };
	if (locale === upload.originalLocale) return { ok: false, error: "original_language" };
	const files = [m.audio[locale], m.captions[locale]].filter(Boolean);
	await changeManifest(db, upload.id, {
		drop: files,
		unset: [`$.audio."${locale}"`, `$.captions."${locale}"`],
		// lesson.json still has its titles: this is how publishing knows to leave them out.
		set: { "$.dropped": [...new Set([...(m.dropped ?? []), locale])] },
	});
	const lesson = await lessonOf(db, upload.id);
	if (lesson) {
		await removeLessonMedia(db, lesson.id, locale, ["audio", "captions"]);
		await removeLessonTexts(db, lesson.id, locale);
	}
	if (files.length) await env.FILES.delete(files.map((p) => fileKey(upload.id, p)));
	return { ok: true };
}

async function removeLessonMedia(
	db: Db,
	lessonId: string,
	locale: string,
	kinds: ("audio" | "captions")[],
) {
	await db
		.delete(lessonMedia)
		.where(
			and(
				eq(lessonMedia.lessonId, lessonId),
				eq(lessonMedia.locale, locale),
				inArray(lessonMedia.kind, kinds),
			),
		);
}

async function removeLessonTexts(db: Db, lessonId: string, locale: string) {
	await db.batch([
		db
			.delete(lessonTranslations)
			.where(
				and(
					eq(lessonTranslations.lessonId, lessonId),
					eq(lessonTranslations.locale, locale),
				),
			),
		db
			.delete(chapterTranslations)
			.where(
				and(
					eq(chapterTranslations.locale, locale),
					inArray(
						chapterTranslations.chapterId,
						db
							.select({ id: chapters.id })
							.from(chapters)
							.where(eq(chapters.lessonId, lessonId)),
					),
				),
			),
	]);
}
