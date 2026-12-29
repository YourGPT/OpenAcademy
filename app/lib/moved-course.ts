import type { Locale } from "@locales/index";
import type { getAppContext } from "@server/context";
import { movedCourse } from "@server/services/course-address";
import { data, redirect } from "react-router";
import { localizedPath } from "@/lib/paths";

/**
 * What a loader throws when no course is at `slug`: a redirect to the course that had this address
 * before, with the rest of the path, else "not found".
 */
export async function courseNotHere(
	{ db, site }: Pick<ReturnType<typeof getAppContext>, "db" | "site">,
	request: Request,
	slug: string,
	locale: Locale,
	rest = "",
) {
	const moved = await movedCourse(db, slug);
	if (!moved) return data(null, { status: 404 });
	const path = localizedPath(`/courses/${moved}${rest}`, locale, site.defaultLocale);
	return redirect(`${path}${new URL(request.url).search}`);
}
