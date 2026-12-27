/**
 * Courses, lessons and their languages, as learners and admins see them. Titles fall back from
 * the learner's language to the course's original language, as the design's rules say.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import {
	chapters,
	chapterTranslations,
	courses,
	courseTranslations,
	learningPaths,
	learningPathTranslations,
	lessonMedia,
	lessons,
	lessonTranslations,
	progress,
} from "../../db/schema";
import type { Db } from "../db";
import { inChunks } from "../lib/chunks";

export type LessonStatus = "draft" | "review" | "published";
export type Visibility = "public" | "link" | "hidden";

type Translated = { locale: string; title: string } & Record<string, unknown>;

/** The translation in `locale`, else the original language's, else any, with an empty title skipped. */
export function pick<T extends Translated>(
	rows: T[],
	locale: string,
	original: string,
): T | undefined {
	const usable = rows.filter((r) => r.title);
	return (
		usable.find((r) => r.locale === locale) ??
		usable.find((r) => r.locale === original) ??
		usable[0]
	);
}

export interface LessonLanguages {
	audio: string[];
	captions: string[];
}

export interface CourseSummary {
	id: string;
	slug: string;
	title: string;
	label: string | null;
	summary: string | null;
	description: string | null;
	visibility: Visibility;
	pathSlug: string | null;
	originalLocale: string;
	newestFirst: boolean;
	lessonCount: number;
	publishedCount: number;
	inReview: number;
	durationSec: number;
	/** Languages with audio (or the original) in every published lesson, and in some. */
	languages: { code: string; every: boolean }[];
	firstLessonSlug: string | null;
	translatedLocales: string[];
}

const mediaColumns = {
	lessonId: lessonMedia.lessonId,
	kind: lessonMedia.kind,
	locale: lessonMedia.locale,
};

async function mediaByLesson(db: Db, lessonIds: string[]) {
	const rows = await inChunks(lessonIds, (chunk) =>
		db.select(mediaColumns).from(lessonMedia).where(inArray(lessonMedia.lessonId, chunk)).all(),
	);
	return groupMedia(lessonIds, rows);
}

function groupMedia(
	lessonIds: string[],
	rows: Pick<typeof lessonMedia.$inferSelect, "lessonId" | "kind" | "locale">[],
) {
	const map = new Map<string, LessonLanguages>();
	for (const id of lessonIds) map.set(id, { audio: [], captions: [] });
	for (const r of rows) {
		if (!r.locale) continue;
		const entry = map.get(r.lessonId);
		if (!entry) continue;
		if (r.kind === "audio") entry.audio.push(r.locale);
		if (r.kind === "captions") entry.captions.push(r.locale);
	}
	return map;
}

/** Every course, with counts. `publicOnly` limits it to what the home page lists. */
export async function listCourses(
	db: Db,
	locale: string,
	opts: { publicOnly?: boolean } = {},
): Promise<CourseSummary[]> {
	// Every course is listed, so these read whole tables (no ID list to outgrow D1's limit).
	const [courseRows, tr, lessonRows, paths, mediaRows] = await db.batch([
		db.select().from(courses).orderBy(asc(courses.position), asc(courses.createdAt)),
		db.select().from(courseTranslations),
		db
			.select({
				id: lessons.id,
				courseId: lessons.courseId,
				slug: lessons.slug,
				status: lessons.status,
				position: lessons.position,
				durationSec: lessons.durationSec,
				originalLocale: lessons.originalLocale,
			})
			.from(lessons)
			.orderBy(asc(lessons.position)),
		db.select({ id: learningPaths.id, slug: learningPaths.slug }).from(learningPaths),
		db
			.select(mediaColumns)
			.from(lessonMedia)
			.where(inArray(lessonMedia.kind, ["audio", "captions"]))
			.orderBy(asc(lessonMedia.lessonId), asc(lessonMedia.kind), asc(lessonMedia.locale)),
	]);
	const media = groupMedia(
		lessonRows.filter((l) => l.status === "published").map((l) => l.id),
		mediaRows,
	);
	const out: CourseSummary[] = [];
	for (const c of courseRows) {
		const own = lessonRows.filter((l) => l.courseId === c.id);
		const published = own.filter((l) => l.status === "published");
		if (opts.publicOnly && (c.visibility !== "public" || published.length === 0)) continue;
		const t = pick(
			tr.filter((x) => x.courseId === c.id),
			locale,
			c.originalLocale,
		);
		const counts = new Map<string, number>();
		for (const l of published) {
			const m = media.get(l.id)!;
			const codes = new Set([l.originalLocale, ...m.audio]);
			for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
		}
		const ordered = c.newestFirst ? [...published].reverse() : published;
		out.push({
			id: c.id,
			slug: c.slug,
			title: t?.title ?? c.slug,
			label: (t?.label as string | null) ?? null,
			summary: (t?.summary as string | null) ?? null,
			description: (t?.description as string | null) ?? null,
			visibility: c.visibility,
			pathSlug: paths.find((p) => p.id === c.pathId)?.slug ?? null,
			originalLocale: c.originalLocale,
			newestFirst: c.newestFirst,
			lessonCount: own.length,
			publishedCount: published.length,
			inReview: own.filter((l) => l.status === "review").length,
			durationSec: published.reduce((sum, l) => sum + (l.durationSec ?? 0), 0),
			languages: [...counts.entries()]
				.sort((a, b) => b[1] - a[1])
				.map(([code, n]) => ({ code, every: n === published.length })),
			firstLessonSlug: ordered[0]?.slug ?? null,
			translatedLocales: tr
				.filter((x) => x.courseId === c.id && x.title)
				.map((x) => x.locale),
		});
	}
	return out;
}

export interface LessonSummary {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	status: LessonStatus;
	position: number;
	durationSec: number | null;
	folder: string | null;
	originalLocale: string;
	languages: LessonLanguages;
	chapterCount: number;
	posterKey: string | null;
	uploadId: string | null;
}

/** With no display locale, edit the course and each lesson in their own original language. */
export async function getCourse(db: Db, idOrSlug: { id?: string; slug?: string }, locale?: string) {
	const course = await db
		.select()
		.from(courses)
		.where(idOrSlug.id ? eq(courses.id, idOrSlug.id) : eq(courses.slug, idOrSlug.slug ?? ""))
		.get();
	if (!course) return null;
	const [tr, lessonRows] = await Promise.all([
		db
			.select()
			.from(courseTranslations)
			.where(eq(courseTranslations.courseId, course.id))
			.all(),
		db
			.select()
			.from(lessons)
			.where(eq(lessons.courseId, course.id))
			.orderBy(asc(lessons.position))
			.all(),
	]);
	const ids = lessonRows.map((l) => l.id);
	// Joined on the course, so a course with many lessons doesn't make a long ID list.
	const [ltr, media, chapterRows] = await Promise.all([
		db
			.select({
				lessonId: lessonTranslations.lessonId,
				locale: lessonTranslations.locale,
				title: lessonTranslations.title,
				description: lessonTranslations.description,
			})
			.from(lessonTranslations)
			.innerJoin(lessons, eq(lessons.id, lessonTranslations.lessonId))
			.where(eq(lessons.courseId, course.id))
			.all(),
		mediaByLesson(db, ids),
		db
			.select({ id: chapters.id, lessonId: chapters.lessonId })
			.from(chapters)
			.innerJoin(lessons, eq(lessons.id, chapters.lessonId))
			.where(eq(lessons.courseId, course.id))
			.all(),
	]);
	const t = pick(tr, locale ?? course.originalLocale, course.originalLocale);
	const ordered = course.newestFirst ? [...lessonRows].reverse() : lessonRows;
	const lessonList: LessonSummary[] = ordered.map((l) => {
		const text = pick(
			ltr.filter((x) => x.lessonId === l.id),
			locale ?? l.originalLocale,
			l.originalLocale,
		);
		return {
			id: l.id,
			slug: l.slug,
			title: text?.title ?? l.folder ?? l.slug,
			description: text?.description ?? null,
			status: l.status,
			position: l.position,
			durationSec: l.durationSec,
			folder: l.folder,
			originalLocale: l.originalLocale,
			languages: media.get(l.id) ?? { audio: [], captions: [] },
			chapterCount: chapterRows.filter((c) => c.lessonId === l.id).length,
			posterKey: l.posterKey,
			uploadId: l.uploadId,
		};
	});
	return {
		course,
		title: t?.title ?? course.slug,
		label: t?.label ?? null,
		summary: t?.summary ?? null,
		description: t?.description ?? null,
		translations: tr,
		lessons: lessonList,
	};
}

export type CourseDetail = NonNullable<Awaited<ReturnType<typeof getCourse>>>;

/** Which language a learner gets for a lesson, following the academy's fallback rule. */
export function resolveLanguages(
	lesson: { originalLocale: string; languages: LessonLanguages },
	wanted: string,
	mode: "captions" | "hide" | "original",
): {
	audio: string;
	captions: string | null;
	fallback: "none" | "captions" | "original";
	hidden: boolean;
} {
	const original = lesson.originalLocale;
	const hasAudio = wanted === original || lesson.languages.audio.includes(wanted);
	if (hasAudio) {
		return {
			audio: wanted,
			captions: lesson.languages.captions.includes(wanted) ? wanted : null,
			fallback: "none",
			hidden: false,
		};
	}
	if (mode === "captions" && lesson.languages.captions.includes(wanted)) {
		return { audio: original, captions: wanted, fallback: "captions", hidden: false };
	}
	const englishCaptions = lesson.languages.captions.includes("en") ? "en" : null;
	const originalCaptions = lesson.languages.captions.includes(original)
		? original
		: englishCaptions;
	return {
		audio: original,
		captions: originalCaptions,
		fallback: "original",
		hidden: mode === "hide",
	};
}

/** A lesson with its chapters (titled in `locale`), media keys and transcript. */
export async function getLesson(db: Db, lessonId: string, locale: string) {
	const lesson = await db.select().from(lessons).where(eq(lessons.id, lessonId)).get();
	if (!lesson) return null;
	const [tr, media, chapterRows] = await Promise.all([
		db.select().from(lessonTranslations).where(eq(lessonTranslations.lessonId, lessonId)).all(),
		db.select().from(lessonMedia).where(eq(lessonMedia.lessonId, lessonId)).all(),
		db
			.select()
			.from(chapters)
			.where(eq(chapters.lessonId, lessonId))
			.orderBy(asc(chapters.position))
			.all(),
	]);
	const chapterTitles = chapterRows.length
		? (
				await db
					.select({ t: chapterTranslations })
					.from(chapterTranslations)
					.innerJoin(chapters, eq(chapters.id, chapterTranslations.chapterId))
					.where(eq(chapters.lessonId, lessonId))
					.all()
			).map((r) => r.t)
		: [];
	const t = pick(tr, locale, lesson.originalLocale);
	return {
		lesson,
		title: t?.title ?? lesson.folder ?? lesson.slug,
		description: t?.description ?? null,
		translations: tr,
		audio: Object.fromEntries(
			media.filter((m) => m.kind === "audio" && m.locale).map((m) => [m.locale!, m.key]),
		),
		captions: Object.fromEntries(
			media.filter((m) => m.kind === "captions" && m.locale).map((m) => [m.locale!, m.key]),
		),
		chapters: chapterRows.map((c, i) => ({
			id: c.id,
			position: i,
			startSec: c.startSec,
			imageKey: c.imageKey,
			title:
				pick(
					chapterTitles.filter((x) => x.chapterId === c.id),
					locale,
					lesson.originalLocale,
				)?.title ?? `${i + 1}`,
			titles: Object.fromEntries(
				chapterTitles.filter((x) => x.chapterId === c.id).map((x) => [x.locale, x.title]),
			),
		})),
		transcripts: Object.fromEntries(
			tr.filter((x) => x.transcript).map((x) => [x.locale, x.transcript!]),
		),
		questions: Object.fromEntries(
			tr.filter((x) => x.questions?.length).map((x) => [x.locale, x.questions!]),
		),
	};
}

export type LessonDetail = NonNullable<Awaited<ReturnType<typeof getLesson>>>;

export async function lessonProgress(db: Db, userId: string, lessonIds: string[]) {
	if (!lessonIds.length) return new Map<string, typeof progress.$inferSelect>();
	const rows = await inChunks(lessonIds, (chunk) =>
		db
			.select()
			.from(progress)
			.where(and(eq(progress.userId, userId), inArray(progress.lessonId, chunk)))
			.all(),
	);
	return new Map(rows.map((r) => [r.lessonId, r]));
}

export async function listPaths(db: Db, locale: string) {
	const rows = await db.select().from(learningPaths).orderBy(asc(learningPaths.position)).all();
	if (!rows.length) return [];
	// Every path is listed: read the whole table.
	const tr = await db.select().from(learningPathTranslations).all();
	return rows.map((p) => {
		const t = pick(
			tr.filter((x) => x.pathId === p.id),
			locale,
			"en",
		);
		return {
			id: p.id,
			slug: p.slug,
			title: t?.title ?? p.slug,
			description: t?.description ?? null,
		};
	});
}
