import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { getCourse, listCourses } from "@server/services/catalog";
import { sitemapPages } from "@server/services/pages";
import { localizedPath } from "@/lib/paths";
import type { Route } from "./+types/sitemap";

/** The home page, all courses, public courses and their published lessons, and published pages, in every language. */
export async function loader({ request, context }: Route.LoaderArgs) {
	const { env, db, site } = getAppContext(context);
	const origin = siteOrigin(env, request);
	const pages = ["/", "/courses", ...(await sitemapPages(db))];
	for (const course of await listCourses(db, site.defaultLocale, { publicOnly: true })) {
		pages.push(`/courses/${course.slug}`);
		const detail = await getCourse(db, { id: course.id }, site.defaultLocale);
		for (const lesson of detail?.lessons ?? []) {
			if (lesson.status === "published") pages.push(`/courses/${course.slug}/${lesson.slug}`);
		}
	}
	const urls = pages
		.map((path) => {
			const alternates = site.locales
				.map(
					(l) =>
						`<xhtml:link rel="alternate" hreflang="${l}" href="${origin}${localizedPath(path, l, site.defaultLocale)}"/>`,
				)
				.join("");
			return site.locales
				.map(
					(l) =>
						`<url><loc>${origin}${localizedPath(path, l, site.defaultLocale)}</loc>${alternates}</url>`,
				)
				.join("\n");
		})
		.join("\n");
	const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls}
</urlset>
`;
	return new Response(
		site.setupComplete
			? body
			: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`,
		{
			headers: { "content-type": "application/xml; charset=utf-8" },
		},
	);
}
