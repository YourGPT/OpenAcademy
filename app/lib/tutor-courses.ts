import type { TutorCourseInfo } from "@server/services/tutor-courses";
import { useCallback } from "react";
import { useParams } from "react-router";
import { api } from "./api";
import { useLocale, useRootData } from "./i18n";
import { localizedPath } from "./paths";
import type { TutorCourse } from "./tutor-actions";

/** Reads the courses with links and the learner's progress in them, when the tutor asks. */
export function useTutorCourses(): () => Promise<TutorCourse[]> {
	const locale = useLocale();
	const { defaultLocale } = useRootData().site;
	const { courseSlug: open = "" } = useParams();
	return useCallback(async () => {
		const url = (path: string) =>
			`${window.location.origin}${localizedPath(path, locale, defaultLocale)}`;
		// Without the list, the tutor can still answer about the page.
		const { courses } = await api<{ courses: TutorCourseInfo[] }>(
			`/tutor/courses?${new URLSearchParams({ locale, open })}`,
		).catch(() => ({ courses: [] }));
		return courses.map((c) => ({
			...c,
			open: c.slug === open,
			url: url(`/courses/${c.slug}`),
			lessons: c.lessons.map((l) => ({ ...l, url: url(`/courses/${c.slug}/${l.slug}`) })),
			exam: c.exam && {
				...c.exam,
				url: url(`/courses/${c.slug}/exam`),
				certificate: c.exam.certificate && {
					...c.exam.certificate,
					url: url(`/certificates/${c.exam.certificate.id}`),
				},
			},
		}));
	}, [locale, defaultLocale, open]);
}
