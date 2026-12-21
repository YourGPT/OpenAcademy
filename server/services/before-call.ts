/**
 * The "Before your call" page: the primer course's videos with what this visitor has watched, the
 * booked meeting (for a personal link), what the call covers, and the form for the host.
 */
import { and, eq, inArray } from "drizzle-orm";
import { progress } from "../../db/schema";
import { type Locale, translate } from "../../locales";
import type { Db } from "../db";
import { getSetting } from "../lib/settings";
import { getCourse, listCourses, resolveLanguages } from "./catalog";
import type { ShareLink } from "./share-links";

export async function beforeCallData(
	db: Db,
	opts: { locale: Locale; viewerId: string | null; link: ShareLink | null },
) {
	const [conf, mode, academy] = await Promise.all([
		getSetting(db, "beforeCall"),
		getSetting(db, "languages.fallback"),
		getSetting(db, "academy"),
	]);
	const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
		translate(opts.locale, key, vars);
	const detail = conf.courseId ? await getCourse(db, { id: conf.courseId }, opts.locale) : null;
	const lessons = (detail?.lessons ?? []).filter(
		(l) => l.status === "published" && !resolveLanguages(l, opts.locale, mode).hidden,
	);
	const done = new Set<string>();
	if (opts.viewerId && lessons.length) {
		const rows = await db
			.select({ id: progress.lessonId, completedAt: progress.completedAt })
			.from(progress)
			.where(
				and(
					eq(progress.userId, opts.viewerId),
					inArray(
						progress.lessonId,
						lessons.map((l) => l.id),
					),
				),
			)
			.all();
		for (const r of rows) if (r.completedAt) done.add(r.id);
	}
	let summary: string | null = null;
	let languages: string[] = [];
	if (detail) {
		const list = await listCourses(db, opts.locale);
		const course = list.find((c) => c.id === detail.course.id);
		languages = (course?.languages ?? []).filter((l) => l.every).map((l) => l.code);
		summary = detail.summary;
	}
	const minutes = Math.max(
		1,
		Math.round(lessons.reduce((s, l) => s + (l.durationSec ?? 0), 0) / 60),
	);
	const next = lessons.find((l) => !done.has(l.id)) ?? lessons[0] ?? null;
	const link = opts.link;
	const personal = link?.kind === "personal";
	return {
		academy: academy.name,
		headline: conf.headline[opts.locale] || t("beforeCall.headline"),
		intro: conf.intro[opts.locale] || t("beforeCall.intro", { count: lessons.length, minutes }),
		courseSlug: detail?.course.slug ?? null,
		courseTitle: detail?.title ?? null,
		courseSummary: summary,
		languages,
		minutes,
		videos: lessons.map((l, i) => ({
			n: i + 1,
			slug: l.slug,
			title: l.title,
			durationSec: l.durationSec,
			watched: done.has(l.id),
		})),
		watched: done.size,
		nextSlug: next?.slug ?? null,
		started: done.size > 0,
		topics: conf.topics,
		agenda: conf.agenda,
		hostName: (personal ? link?.meeting?.hostName : null) || conf.hostName || null,
		hostRole: conf.hostRole || null,
		showTutor: link ? link.showTutor : true,
		personal: personal
			? {
					slug: link!.slug,
					name: link!.recipientName,
					meeting: link!.meeting,
					cancelled: !!link!.cancelledAt,
					focusSent: !!link!.focus,
				}
			: null,
	};
}

export type BeforeCallData = Awaited<ReturnType<typeof beforeCallData>>;
