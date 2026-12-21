/** Everything an admin translates by hand: course, video and chapter titles, per language. */
import { asc } from "drizzle-orm";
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
	// Every lesson and chapter is in the table, so these read whole tables: an ID list would pass
	// D1's 100-value limit once the academy has 100 chapters.
	const [ct, lt, chapterRows, media, cht] = await Promise.all([
		db.select().from(courseTranslations).all(),
		db
			.select({
				lessonId: lessonTranslations.lessonId,
				locale: lessonTranslations.locale,
				title: lessonTranslations.title,
				description: lessonTranslations.description,
			})
			.from(lessonTranslations)
			.all(),
		db.select().from(chapters).orderBy(asc(chapters.position)).all(),
		db
			.select({
				lessonId: lessonMedia.lessonId,
				kind: lessonMedia.kind,
				locale: lessonMedia.locale,
			})
			.from(lessonMedia)
			.all(),
		db.select().from(chapterTranslations).all(),
	]);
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
