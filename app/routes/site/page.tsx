import type { Locale } from "@locales/index";
import { getAppContext } from "@server/context";
import { loadPageView } from "@server/services/page-view";
import { movedTo } from "@server/services/pages";
import { data, redirect } from "react-router";
import { CustomPage, customPageMeta } from "@/components/custom-page";
import { localizedPath } from "@/lib/paths";
import type { RootData } from "@/root";
import type { Route } from "./+types/page";

/** A page made in the page builder, in a language other than the default (/es/webinar). */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const locale = params.lang ?? ctx.site.defaultLocale;
	const view = await loadPageView(ctx, request, params.pageSlug, locale);
	if (!view) {
		const moved = await movedTo(ctx.db, params.pageSlug);
		if (!moved) throw data(null, { status: 404 });
		const path = localizedPath(`/${moved}`, locale as Locale, ctx.site.defaultLocale);
		throw redirect(`${path}${new URL(request.url).search}`);
	}
	return { view };
}

export function meta({ matches, loaderData }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root || !loaderData) return [];
	return customPageMeta(root, loaderData.view);
}

export default function Page({ loaderData }: Route.ComponentProps) {
	return <CustomPage view={loaderData.view} />;
}
