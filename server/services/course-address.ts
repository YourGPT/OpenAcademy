/** Course addresses (/courses/<slug>). An old address keeps opening its course, as pages do. */
import { and, eq, ne } from "drizzle-orm";
import { courses } from "../../db/schema";
import type { Db } from "../db";
import { getSetting, setSetting } from "../lib/settings";
import { slugify } from "./uploads";

/**
 * A free address from a title or from what someone typed. A title without a letter or number an
 * address can have (in Hindi or Hebrew, for example) gets "course".
 */
export async function freeCourseSlug(db: Db, text: string, exceptId?: string): Promise<string> {
	const base = slugify(text, "course");
	let slug = base;
	for (let i = 2; ; i++) {
		const clash = await db
			.select({ id: courses.id })
			.from(courses)
			.where(eq(courses.slug, slug))
			.get();
		if (!clash || clash.id === exceptId) return slug;
		slug = `${base}-${i}`;
	}
}

/** Remembers a course's old address. The one it has now, or a new course's, leads nowhere else. */
export async function keepOldAddress(
	db: Db,
	courseId: string,
	slug: string,
	old?: string,
): Promise<void> {
	const { [slug]: used, ...rest } = await getSetting(db, "courses.redirects");
	if (!used && !old) return;
	await setSetting(db, "courses.redirects", { ...rest, ...(old ? { [old]: courseId } : {}) });
}

/** The address now of the course that used to be at `slug`. Never a hidden course's. */
export async function movedCourse(db: Db, slug: string): Promise<string | null> {
	const redirects = await getSetting(db, "courses.redirects");
	if (!Object.hasOwn(redirects, slug)) return null;
	const course = await db
		.select({ slug: courses.slug })
		.from(courses)
		.where(and(eq(courses.id, redirects[slug]), ne(courses.visibility, "hidden")))
		.get();
	return course && course.slug !== slug ? course.slug : null;
}
