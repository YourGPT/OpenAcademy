/**
 * Editors limited to some courses can only change those. These middlewares check the course
 * behind a route's :id (a course, a lesson, an upload or an exam question).
 */
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { examQuestions, exams, lessons, uploads } from "../../db/schema";
import { courseScope } from "../lib/course-access";
import { apiError, type HonoEnv } from "./types";

type Lookup = (db: HonoEnv["Variables"]["db"], id: string) => Promise<string | null | undefined>;

function guard(lookup: Lookup): MiddlewareHandler<HonoEnv> {
	return async (c, next) => {
		const scope = courseScope(c.get("session")?.user);
		if (scope) {
			const courseId = await lookup(c.get("db"), c.req.param("id") ?? "");
			if (!courseId || !scope.includes(courseId)) return apiError(c, 403, "not_your_course");
		}
		await next();
	};
}

export const courseParam = guard(async (_db, id) => id);

export const lessonParam = guard(
	async (db, id) =>
		(await db.select({ c: lessons.courseId }).from(lessons).where(eq(lessons.id, id)).get())?.c,
);

export const uploadParam = guard(
	async (db, id) =>
		(await db.select({ c: uploads.courseId }).from(uploads).where(eq(uploads.id, id)).get())?.c,
);

export const questionParam = guard(
	async (db, id) =>
		(
			await db
				.select({ c: exams.courseId })
				.from(examQuestions)
				.innerJoin(exams, eq(exams.id, examQuestions.examId))
				.where(eq(examQuestions.id, id))
				.get()
		)?.c,
);

/** Academy-wide changes (new courses, the shared certificate design) need all courses. */
export const allCourses: MiddlewareHandler<HonoEnv> = async (c, next) => {
	if (courseScope(c.get("session")?.user)) return apiError(c, 403, "not_your_course");
	await next();
};
