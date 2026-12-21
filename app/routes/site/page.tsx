import { getAppContext } from "@server/context";
import { loadPageView } from "@server/services/page-view";
import { data } from "react-router";
import { CustomPage, customPageMeta } from "@/components/custom-page";
import type { RootData } from "@/root";
import type { Route } from "./+types/page";

/** A page made in the page builder, in a language other than the default (/es/webinar). */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const locale = params.lang ?? ctx.site.defaultLocale;
	const view = await loadPageView(ctx, request, params.pageSlug, locale);
	if (!view) throw data(null, { status: 404 });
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
