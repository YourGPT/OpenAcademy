/** Everything an admin translates by hand: course, video and chapter titles, per language. */
import { asc, inArray } from "drizzle-orm";
import {
	chapters,
	chapterTranslations,
	courses,
	courseTranslations,
	lessonMedia,
	lessons,
	lessonTranslations,
} from "../../db/schema";
import type { Db } from "../db";

export async function translationTable(db: Db) {
	const courseRows = await db.select().from(courses).orderBy(asc(courses.position)).all();
	const lessonRows = await db.select().from(lessons).orderBy(asc(lessons.position)).all();
	const lessonIds = lessonRows.map((l) => l.id);
	const [ct, lt, chapterRows, media] = await Promise.all([
		db.select().from(courseTranslations).all(),
		lessonIds.length
			? db
					.select({
						lessonId: lessonTranslations.lessonId,
						locale: lessonTranslations.locale,
						title: lessonTranslations.title,
						description: lessonTranslations.description,
					})
					.from(lessonTranslations)
					.where(inArray(lessonTranslations.lessonId, lessonIds))
					.all()
			: Promise.resolve([]),
		lessonIds.length
			? db
					.select()
					.from(chapters)
					.where(inArray(chapters.lessonId, lessonIds))
					.orderBy(asc(chapters.position))
					.all()
			: Promise.resolve([]),
		lessonIds.length
			? db
					.select({
						lessonId: lessonMedia.lessonId,
						kind: lessonMedia.kind,
						locale: lessonMedia.locale,
					})
					.from(lessonMedia)
					.where(inArray(lessonMedia.lessonId, lessonIds))
					.all()
			: Promise.resolve([]),
	]);
	const chapterIds = chapterRows.map((c) => c.id);
	const cht = chapterIds.length
		? await db
				.select()
				.from(chapterTranslations)
				.where(inArray(chapterTranslations.chapterId, chapterIds))
				.all()
		: [];
	const byLocale = <T extends { locale: string }>(rows: T[]) =>
		Object.fromEntries(rows.map((r) => [r.locale, r]));
	return courseRows.map((c) => ({
		id: c.id,
		originalLocale: c.originalLocale,
		titles: byLocale(ct.filter((t) => t.courseId === c.id)),
		lessons: lessonRows
			.filter((l) => l.courseId === c.id)
			.map((l) => ({
				id: l.id,
				status: l.status,
				folder: l.folder,
				originalLocale: l.originalLocale,
				titles: byLocale(lt.filter((t) => t.lessonId === l.id)),
				audio: media
					.filter((m) => m.lessonId === l.id && m.kind === "audio")
					.map((m) => m.locale!),
				captions: media
					.filter((m) => m.lessonId === l.id && m.kind === "captions")
					.map((m) => m.locale!),
				chapters: chapterRows
					.filter((ch) => ch.lessonId === l.id)
					.map((ch) => ({
						id: ch.id,
						titles: byLocale(cht.filter((t) => t.chapterId === ch.id)),
					})),
			})),
	}));
}

export type TranslationTable = Awaited<ReturnType<typeof translationTable>>;
