import { pages } from "@db/schema";
import type { Locale } from "@locales/index";
import { getAppContext } from "@server/context";
import { BUILTIN_PAGES, builtinName } from "@server/lib/page-model";
import { can } from "@server/lib/permissions";
import { builderData } from "@server/services/builder";
import { docOf, pageStatus } from "@server/services/pages";
import { eq } from "drizzle-orm";
import { data } from "react-router";
import { PageBuilder } from "@/components/admin/page-builder";
import type { Route } from "./+types/page-builder";

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { db, session, site, env } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "pages.edit")) throw data(null, { status: 403 });
	const row = await db.select().from(pages).where(eq(pages.id, params.pageId)).get();
	if (!row) throw data(null, { status: 404 });
	const extra = await builderData(db, site.defaultLocale);
	let host = "";
	try {
		host = new URL(env.SITE_URL).host;
	} catch {
		host = new URL(request.url).host;
	}
	const builtin = row.kind === "builtin";
	return {
		target: {
			mode: "page" as const,
			id: row.id,
			kind: row.kind,
			name: builtin ? builtinName(row.slug) : row.name,
			slug: row.slug,
			path: builtin
				? (BUILTIN_PAGES[row.slug as keyof typeof BUILTIN_PAGES]?.path ?? "/")
				: `/${row.slug}`,
			status: pageStatus(row),
			publishAt: row.publishAt?.getTime() ?? null,
			unpublishedChanges: JSON.stringify(row.draft) !== JSON.stringify(row.published),
			host,
		},
		doc: docOf(row.draft),
		locales: site.locales as Locale[],
		defaultLocale: site.defaultLocale as Locale,
		canCode: can(role, "components.edit"),
		...extra,
	};
}

export function meta({ loaderData }: Route.MetaArgs) {
	return [
		{ title: `${loaderData?.target.name ?? "Page"} · Page builder` },
		{ name: "robots", content: "noindex" },
	];
}

export default function PageBuilderRoute({ loaderData: d }: Route.ComponentProps) {
	return (
		<PageBuilder
			key={d.target.id}
			target={d.target}
			doc={d.doc}
			locales={d.locales}
			defaultLocale={d.defaultLocale}
			components={d.components}
			pickers={d.pickers}
			canCode={d.canCode}
		/>
	);
}
