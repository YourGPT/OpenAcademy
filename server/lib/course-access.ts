/**
 * Editors can be limited to some courses ("Their courses" in the Team grid). Owners and admins
 * reach every course; an editor with no list reaches every course too. Shared code.
 */
import type { Role } from "./permissions";

export interface CourseScoped {
	role: Role | null;
	courseAccess?: string[] | null;
}

/** The course IDs this person may change, or null for all. */
export function courseScope(user: CourseScoped | null | undefined): string[] | null {
	if (user?.role !== "editor") return null;
	return user.courseAccess ?? null;
}

export function canReachCourse(user: CourseScoped | null | undefined, courseId: string): boolean {
	const scope = courseScope(user);
	return scope === null || scope.includes(courseId);
}

/** Keeps the items in this person's courses. */
export function inScope<T>(
	user: CourseScoped | null | undefined,
	items: T[],
	courseIdOf: (item: T) => string | null | undefined,
): T[] {
	const scope = courseScope(user);
	if (scope === null) return items;
	return items.filter((item) => {
		const id = courseIdOf(item);
		return Boolean(id && scope.includes(id));
	});
}
