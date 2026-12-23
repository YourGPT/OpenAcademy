/**
 * What the page builder and component editor need: components with their fields, and the
 * courses and videos to pick from.
 */
import type { Db } from "../db";
import type { ComponentInfo } from "../lib/page-resolve";
import { getCourse, listCourses } from "./catalog";
import { componentLookup } from "./components";

export async function builderData(db: Db, locale: string) {
	const [lookup, courses] = await Promise.all([componentLookup(db), listCourses(db, locale)]);
	const lessons: { id: string; title: string; course: string }[] = [];
	for (const c of courses) {
		const detail = await getCourse(db, { id: c.id }, locale);
		for (const l of detail?.lessons ?? [])
			if (l.status === "published")
				lessons.push({ id: l.id, title: l.title, course: c.title });
	}
	return {
		components: Object.values(lookup) as ComponentInfo[],
		pickers: { courses: courses.map((c) => ({ id: c.id, title: c.title })), lessons },
	};
}
