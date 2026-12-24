/**
 * A page's sections for a learner page's loader: the published version (KV, then D1), or for
 * the team's builder preview (?preview) the saved draft straight from the database.
 */
import { eq } from "drizzle-orm";
import { pages } from "../../db/schema";
import type { AppContext } from "../context";
import { builtinDoc, isBuiltinSlug } from "../lib/page-model";
import { type ComponentLookup, type RenderSection, resolvePage } from "../lib/page-resolve";
import { can } from "../lib/permissions";
import { componentLookup } from "./components";
import { type CourseCard, type PageExtras, pageExtras, visibleSections } from "./page-render";
import { docOf, ensureBuiltinPage, publishedPage } from "./pages";

export interface PageView {
	pageId: string | null;
	title: string;
	description: string;
	sections: RenderSection[];
	extras: PageExtras & { components: ComponentLookup | null };
	preview: boolean;
}

export async function loadPageView(
	ctx: AppContext,
	request: Request,
	slug: string,
	locale: string,
	opts: { courses?: CourseCard[] } = {},
): Promise<PageView | null> {
	const { env, db, session, site, theme } = ctx;
	const preview =
		new URL(request.url).searchParams.has("preview") &&
		can(session?.user.role ?? null, "pages.edit");
	let pageId: string | null = null;
	let title = "";
	let description = "";
	let sections: RenderSection[] = [];
	let components: ComponentLookup | null = null;
	if (preview) {
		const row = isBuiltinSlug(slug)
			? await ensureBuiltinPage(db, slug)
			: await db.select().from(pages).where(eq(pages.slug, slug)).get();
		if (!row) return null;
		components = await componentLookup(db);
		const resolved = resolvePage(docOf(row.draft), locale, site.defaultLocale, components);
		pageId = row.id;
		title = resolved.title || row.name;
		description = resolved.description;
		sections = resolved.sections;
	} else {
		const published =
			(await publishedPage(env, db, slug, locale)) ??
			(locale !== site.defaultLocale
				? await publishedPage(env, db, slug, site.defaultLocale)
				: null);
		if (published) {
			pageId = published.pageId;
			title = published.title;
			description = published.description;
			sections = visibleSections(published.sections, Boolean(session));
		} else if (isBuiltinSlug(slug)) {
			sections = resolvePage(builtinDoc(slug), locale, site.defaultLocale, {}).sections;
		} else return null;
	}
	const extras = await pageExtras(env, db, {
		sections,
		locale,
		locales: site.locales,
		theme,
		courses: opts.courses,
		preview,
		viewer: {
			user: session?.user ?? null,
			staff: can(session?.user.role ?? null, "admin.access"),
		},
	});
	return { pageId, title, description, sections, extras: { ...extras, components }, preview };
}
