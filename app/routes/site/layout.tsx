import { courses, pages } from "@db/schema";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { refCookie } from "@server/lib/visitor";
import { movedTo, publishedPage } from "@server/services/pages";
import { browserLocale, findLink, linkStatus, recordVisit } from "@server/services/share-links";
import { eq } from "drizzle-orm";
import { data, Outlet, redirect, useMatches } from "react-router";
import { ChatBubble } from "@/components/chat-bubble";
import { SignInProvider } from "@/components/sign-in/sign-in-provider";
import { SiteFooter } from "@/components/site-footer";
import { localizedPath, ownPath, pagePath } from "@/lib/paths";
import type { Route } from "./+types/layout";

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { site, db, session, env } = getAppContext(context);
	if (!site.setupComplete) {
		// The setup wizard shows the Owner the real home page in each template.
		const preview =
			new URL(request.url).searchParams.has("preview") &&
			can(session?.user.role ?? null, "admin.access");
		if (!preview) throw redirect("/setup");
	}
	const lang = params.lang;
	if (lang) {
		// The default language lives at the root: /en/sign-in → /sign-in.
		if (lang === site.defaultLocale) {
			const url = new URL(request.url);
			const rest = pagePath(url.pathname).slice(lang.length + 1);
			throw redirect(`${ownPath(rest)}${url.search}`, 301);
		}
		if (!(site.locales as string[]).includes(lang)) {
			// Not a language: maybe a share link, such as /webinar-dec.
			const url = new URL(request.url);
			const path = pagePath(url.pathname);
			if (path === `/${lang}`) {
				await openShareLink(lang, request, { db, session, site });
				// Maybe a page made in the page builder, such as /webinar.
				const preview =
					url.searchParams.has("preview") &&
					can(session?.user.role ?? null, "pages.edit");
				if (
					preview &&
					(await db
						.select({ id: pages.id })
						.from(pages)
						.where(eq(pages.slug, lang))
						.get())
				)
					return null;
				if (await publishedPage(env, db, lang, site.defaultLocale)) return null;
				const moved = await movedTo(db, lang);
				if (moved) throw redirect(`/${moved}${url.search}`);
			}
			throw data(null, { status: 404 });
		}
	}
	return null;
}

/** Counts the visit and sends the visitor on, in the link's language (or their browser's). */
async function openShareLink(
	slug: string,
	request: Request,
	ctx: Pick<ReturnType<typeof getAppContext>, "db" | "session" | "site">,
): Promise<void> {
	const link = await findLink(ctx.db, slug);
	if (!link) return;
	const status = linkStatus(link);
	if (status === "off") return;
	if (status === "expired") throw data({ reason: "expired" }, { status: 410 });
	const offered = ctx.site.locales as string[];
	const locale = (
		link.locale && offered.includes(link.locale)
			? link.locale
			: browserLocale(request, offered, ctx.site.defaultLocale)
	) as typeof ctx.site.defaultLocale;
	let target = localizedPath(
		`/before-your-call?via=${encodeURIComponent(link.slug)}`,
		locale,
		ctx.site.defaultLocale,
	);
	if (link.target === "course") {
		const course = link.courseId
			? await ctx.db
					.select({ slug: courses.slug })
					.from(courses)
					.where(eq(courses.id, link.courseId))
					.get()
			: undefined;
		if (!course) return;
		target = localizedPath(`/courses/${course.slug}`, locale, ctx.site.defaultLocale);
	}
	await recordVisit(ctx.db, link, ctx.session?.user.id ?? null);
	const headers = new Headers({ "set-cookie": refCookie(request, link.id) });
	if (link.requireEmail && !ctx.session) {
		const signIn = localizedPath("/sign-in", locale, ctx.site.defaultLocale);
		throw redirect(`${signIn}?next=${encodeURIComponent(target)}`, { headers });
	}
	throw redirect(target, { headers });
}

export default function SiteLayout() {
	const matches = useMatches();
	// Full-screen pages (the player, the exam, sign-in) set handle.footer to false. They have no chat
	// bubble either: the player has the tutor beside the video, and an exam is taken without it.
	const footer = !matches.some(
		(m) => (m.handle as { footer?: boolean } | undefined)?.footer === false,
	);
	return (
		<SignInProvider>
			<Outlet />
			{footer ? <SiteFooter /> : null}
			{footer ? <ChatBubble /> : null}
		</SignInProvider>
	);
}
