import type { PageView } from "@server/services/page-view";
import { PageSections } from "@/components/page-sections";
import { SiteHeader } from "@/components/site-header";
import { useT } from "@/lib/i18n";
import type { RootData } from "@/root";

/** A page made in the page builder: the theme's header, its sections, the footer (from the layout). */
export function CustomPage({ view }: { view: PageView }) {
	const t = useT();
	return (
		<>
			<a
				href="#main"
				className="sr-only focus:not-sr-only focus:absolute focus:m-2 focus:rounded focus:bg-white focus:p-2"
			>
				{t("common.skipToContent")}
			</a>
			<SiteHeader />
			<main id="main">
				<PageSections pageId={view.pageId} sections={view.sections} extras={view.extras} />
				{!view.sections.length && view.preview ? (
					<p className="mx-auto max-w-[720px] px-8 py-24 text-center text-muted-foreground">
						Add a section on the left.
					</p>
				) : null}
			</main>
		</>
	);
}

export function customPageMeta(root: RootData, view: PageView) {
	const title = view.title ? `${view.title} · ${root.site.name}` : root.site.name;
	return [
		{ title },
		...(view.description ? [{ name: "description", content: view.description }] : []),
		{ property: "og:title", content: view.title || root.site.name },
		...(view.description ? [{ property: "og:description", content: view.description }] : []),
		{ property: "og:type", content: "website" },
		...(view.preview ? [{ name: "robots", content: "noindex" }] : []),
	];
}
