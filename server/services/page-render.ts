/**
 * What sections need at request time: course cards, learning paths, video links (signed, so they
 * expire), the tutor and the theme's variables for sandboxed components.
 */

import { eq } from "drizzle-orm";
import { exams } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { signMediaUrl } from "../lib/media";
import type { RenderSection } from "../lib/page-resolve";
import { hiddenByDate } from "../lib/sandbox";
import type { SessionUser } from "../lib/session";
import { getSetting } from "../lib/settings";
import { frameVars, type Theme } from "../lib/theme";
import { watchGate } from "./access";
import { getCourse, getLesson, listCourses, listPaths } from "./catalog";

export interface CourseCard {
	id: string;
	slug: string;
	title: string;
	label: string | null;
	summary: string | null;
	pathSlug: string | null;
	lessons: number;
	durationSec: number;
	languages: string[];
	first: string | null;
	posterUrl: string | null;
	hasExam: boolean;
}

export interface PageExtras {
	courses: CourseCard[];
	paths: {
		id: string;
		slug: string;
		title: string;
		description: string | null;
		courses: number;
	}[];
	videos: Record<
		string,
		{
			title: string;
			courseSlug: string;
			lessonSlug: string;
			videoUrl: string | null;
			posterUrl: string | null;
			captionsUrl: string | null;
			captionsLang: string | null;
		}
	>;
	tutor: boolean;
	frameVars: string;
	scripts: boolean;
}

const NEEDS_COURSES = new Set([
	"courses",
	"home.courses",
	"cert",
	"home.hero",
	"paths",
	"home.paths",
]);

export async function courseCards(
	env: AppEnv,
	db: Db,
	locale: string,
	locales: readonly string[],
): Promise<CourseCard[]> {
	const [list, examRows] = await Promise.all([
		listCourses(db, locale, { publicOnly: true }),
		db.select({ courseId: exams.courseId }).from(exams).where(eq(exams.enabled, true)).all(),
	]);
	const withExam = new Set(examRows.map((e) => e.courseId));
	return Promise.all(
		list.map(async (c) => {
			// The course's own cover, or its first video's.
			let cover = c.coverKey;
			if (!cover && c.firstLessonSlug) {
				const detail = await getCourse(db, { id: c.id }, locale);
				const first = detail?.lessons.find((l) => l.slug === c.firstLessonSlug);
				cover = first?.posterKey ?? null;
			}
			return {
				id: c.id,
				slug: c.slug,
				title: c.title,
				label: c.label,
				summary: c.summary,
				pathSlug: c.pathSlug,
				lessons: c.publishedCount,
				durationSec: c.durationSec,
				languages: c.languages.map((l) => l.code).filter((code) => locales.includes(code)),
				first: c.firstLessonSlug,
				posterUrl: cover ? await signMediaUrl(env, db, cover) : null,
				hasExam: withExam.has(c.id),
			};
		}),
	);
}

export async function pageExtras(
	env: AppEnv,
	db: Db,
	opts: {
		sections: RenderSection[];
		locale: string;
		locales: readonly string[];
		theme: Theme;
		/** Courses already loaded by the page (the home page). */
		courses?: CourseCard[];
		/** The builder's preview: every course and path, any section may be added. */
		preview?: boolean;
		/** Who's looking: a video plays here only where the lesson page would play it. */
		viewer?: { user: SessionUser | null; staff: boolean };
	},
): Promise<PageExtras> {
	const viewer = opts.viewer ?? { user: null, staff: false };
	const team = viewer.staff || Boolean(opts.preview);
	const types = new Set(opts.sections.map((s) => s.type));
	const needCourses = opts.preview || opts.sections.some((s) => NEEDS_COURSES.has(s.type));
	const [cards, paths, tutor, scripts] = await Promise.all([
		opts.courses
			? Promise.resolve(opts.courses)
			: needCourses
				? courseCards(env, db, opts.locale, opts.locales)
				: [],
		opts.preview || types.has("paths") || types.has("home.paths")
			? listPaths(db, opts.locale)
			: [],
		getSetting(db, "tutor"),
		getSetting(db, "components.scripts"),
	]);
	const gated = !team && !!(await watchGate(db, viewer.user));
	const videos: PageExtras["videos"] = {};
	for (const s of opts.sections) {
		const id = s.type === "video" ? String(s.values.lessonId ?? "") : "";
		if (!id || videos[id]) continue;
		const lesson = await getLesson(db, id, opts.locale);
		if (lesson?.lesson.status !== "published") continue;
		const card = cards.find((c) => c.id === lesson.lesson.courseId);
		const course = card
			? { slug: card.slug, visibility: "public" as const }
			: (await getCourse(db, { id: lesson.lesson.courseId }, opts.locale))?.course;
		// A hidden course's videos stay hidden here too, as on its lesson pages.
		if (!course || (course.visibility === "hidden" && !team)) continue;
		const courseSlug = course.slug;
		const capLang =
			[opts.locale, lesson.lesson.originalLocale].find(
				(code) => opts.locales.includes(code) && lesson.captions[code],
			) ?? null;
		videos[id] = {
			title: lesson.title,
			courseSlug,
			lessonSlug: lesson.lesson.slug,
			// People who can't watch get the poster and a link to the lesson page (which says why),
			// not the video itself.
			videoUrl:
				lesson.lesson.videoKey && !gated
					? await signMediaUrl(env, db, lesson.lesson.videoKey)
					: null,
			posterUrl: lesson.lesson.posterKey
				? await signMediaUrl(env, db, lesson.lesson.posterKey)
				: null,
			captionsUrl:
				capLang && !gated ? await signMediaUrl(env, db, lesson.captions[capLang]) : null,
			captionsLang: capLang,
		};
	}
	return {
		courses: cards,
		paths: paths.map((p) => ({
			id: p.id,
			slug: p.slug,
			title: p.title,
			description: p.description,
			courses: cards.filter((c) => c.pathSlug === p.slug).length,
		})),
		videos,
		tutor: Boolean(tutor.widgetId),
		frameVars: frameVars(opts.theme),
		scripts,
	};
}

/** Drops what this visitor shouldn't see: signed-in-only sections and expired components. */
export function visibleSections(sections: RenderSection[], signedIn: boolean): RenderSection[] {
	return sections.filter(
		(s) => (signedIn || !s.show?.signedIn) && !(s.code && hiddenByDate(s.values)),
	);
}
