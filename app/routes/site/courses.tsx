import { isLocale, type Locale, translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { templateInfo } from "@server/lib/theme";
import { listPaths } from "@server/services/catalog";
import { courseCards } from "@server/services/page-render";
import { loadPageView } from "@server/services/page-view";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { CourseCards } from "@/components/course-cards";
import { PageSections } from "@/components/page-sections";
import { SiteHeader } from "@/components/site-header";
import { useT } from "@/lib/i18n";
import { useSiteTheme } from "@/lib/site-theme";
import { cn } from "@/lib/utils";
import type { RootData } from "@/root";
import type { Route } from "./+types/courses";

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { env, db, site } = ctx;
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const [courses, paths] = await Promise.all([
		courseCards(env, db, locale, site.locales),
		listPaths(db, locale),
	]);
	const view = await loadPageView(ctx, request, "@courses", locale, { courses });
	return {
		courses,
		paths: paths.filter((p) => courses.some((c) => c.pathSlug === p.slug)),
		view: view!,
	};
}

export function meta({ matches }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root) return [];
	const title = `${translate(root.locale, "site.coursesTitle")} · ${root.site.name}`;
	return [
		{ title },
		{ name: "description", content: translate(root.locale, "home.coursesSub") },
		{ property: "og:title", content: title },
	];
}

/** Every public course, with sections above and below from the page builder. */
export default function Courses({ loaderData: d }: Route.ComponentProps) {
	const t = useT();
	const theme = useSiteTheme();
	const base = templateInfo(theme.template).base;
	const [params] = useSearchParams();
	const [filter, setFilter] = useState(params.get("path") ?? "all");
	const shown = filter === "all" ? d.courses : d.courses.filter((c) => c.pathSlug === filter);
	return (
		<>
			<SiteHeader />
			<main id="main">
				<PageSections
					pageId={d.view.pageId}
					sections={d.view.sections}
					extras={d.view.extras}
					builtins={{
						builtin: () => (
							<section className="mx-auto flex max-w-[1200px] flex-col gap-6 px-8 pb-16 pt-12 max-sm:px-4">
								<div className="flex flex-wrap items-end justify-between gap-4">
									<div className="flex flex-col gap-1.5">
										<h1 className="m-0 text-[32px] font-semibold tracking-[-0.025em]">
											{t("site.coursesTitle")}
										</h1>
										<p className="m-0 text-muted-foreground">
											{t("home.coursesSub")}
										</p>
									</div>
									{d.paths.length ? (
										<div
											role="tablist"
											aria-label={t("site.coursesTitle")}
											className="flex gap-0.5 rounded-[var(--button-radius)] border bg-zinc-100 p-[3px]"
										>
											{[
												{ slug: "all", title: t("home.filterAll") },
												...d.paths,
											].map((p) => (
												<button
													key={p.slug}
													type="button"
													role="tab"
													aria-selected={filter === p.slug}
													onClick={() => setFilter(p.slug)}
													className={cn(
														"h-8 rounded-[var(--button-radius)] px-3 text-sm font-medium",
														filter === p.slug
															? "bg-background shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
															: "text-zinc-500",
													)}
												>
													{p.title}
												</button>
											))}
										</div>
									) : null}
								</div>
								<CourseCards courses={shown} base={base} />
							</section>
						),
					}}
				/>
			</main>
		</>
	);
}
