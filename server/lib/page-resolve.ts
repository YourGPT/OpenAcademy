/**
 * Turns a page's sections into what learners get in one language, with components filled in.
 * Runs in the Worker when a page is published and in the builder's preview. Shared code.
 */

import { assetKeysIn } from "./asset-model";
import {
	type ComponentField,
	DEFAULT_SHOW,
	type FieldDef,
	fieldsFor,
	type PageDoc,
	type ResolvedSection,
	resolveSection,
	type SectionDoc,
	sectionProblems,
} from "./page-model";
import { fillTemplate } from "./sandbox";
import { pickText, type Text } from "./theme";

/** A component as pages need it. Repo components have IDs "repo:<slug>". */
export interface ComponentInfo {
	id: string;
	kind: "section" | "code";
	name: string;
	html: string;
	css: string;
	fields: ComponentField[];
	section: SectionDoc | null;
}

export type ComponentLookup = Record<string, ComponentInfo>;

/** What the library's images show, by the file's key. */
export type AltLookup = Record<string, Text>;

/** A section's values, with "<field>.alt" for each image picked from the library. */
function withAlts(
	values: Record<string, unknown>,
	fields: FieldDef[],
	alts: AltLookup,
	locale: string,
	defaultLocale: string,
): Record<string, unknown> {
	const out = { ...values };
	for (const f of fields) {
		const [key] = f.type === "image" ? assetKeysIn(String(values[f.key] ?? "")) : [];
		const alt = key ? pickText(alts[key], locale, defaultLocale) : "";
		if (alt) out[`${f.key}.alt`] = alt;
	}
	return out;
}

export interface RenderSection extends ResolvedSection {
	/** For a code component or custom HTML: the filled-in HTML and its CSS. */
	code?: { html: string; css: string; name: string } | null;
	/** For a section component: its name, so the builder can say it's shared. */
	componentName?: string;
}

export interface ResolvedPage {
	title: string;
	description: string;
	sections: RenderSection[];
}

export function resolveDocSection(
	section: SectionDoc,
	locale: string,
	defaultLocale: string,
	components: ComponentLookup,
	alts: AltLookup = {},
): RenderSection | null {
	if (section.type === "component") {
		const comp = section.componentId ? components[section.componentId] : undefined;
		if (!comp) return null;
		if (comp.kind === "section") {
			if (!comp.section) return null;
			const inner = resolveDocSection(
				{ ...comp.section, id: section.id, show: section.show ?? DEFAULT_SHOW },
				locale,
				defaultLocale,
				components,
				alts,
			);
			return inner ? { ...inner, componentId: comp.id, componentName: comp.name } : null;
		}
		const fields = fieldsFor(section, comp);
		const r = resolveSection(section, locale, defaultLocale, fields);
		const values = withAlts(r.values, fields, alts, locale, defaultLocale);
		return {
			...r,
			code: {
				html: fillTemplate(comp.html, values, comp.fields),
				css: comp.css,
				name: comp.name,
			},
		};
	}
	const fields = fieldsFor(section);
	const r = resolveSection(section, locale, defaultLocale, fields);
	if (section.type === "html") {
		return { ...r, code: { html: String(r.values.html ?? ""), css: "", name: "Custom HTML" } };
	}
	return { ...r, values: withAlts(r.values, fields, alts, locale, defaultLocale) };
}

export function resolvePage(
	doc: PageDoc,
	locale: string,
	defaultLocale: string,
	components: ComponentLookup,
	opts: { includeHidden?: boolean; alts?: AltLookup } = {},
): ResolvedPage {
	return {
		title: pickText(doc.title, locale, defaultLocale),
		description: pickText(doc.description, locale, defaultLocale),
		sections: doc.sections
			.filter((s) => opts.includeHidden || !s.hidden)
			.map((s) => resolveDocSection(s, locale, defaultLocale, components, opts.alts))
			.filter((s): s is RenderSection => Boolean(s)),
	};
}

/** The component IDs a page uses. */
export function componentIds(doc: PageDoc | null | undefined): string[] {
	return [
		...new Set(
			(doc?.sections ?? [])
				.filter((s) => s.type === "component" && s.componentId)
				.map((s) => s.componentId!),
		),
	];
}

/** A component's own fields, or null when it's gone. */
export const fieldsOf =
	(components: ComponentLookup) =>
	(componentId: string): FieldDef[] | null =>
		Object.hasOwn(components, componentId)
			? fieldsFor({ type: "component" }, components[componentId])
			: null;

/** What the page's visible sections still lack. A shared component's text is in the component. */
export function docProblems(doc: PageDoc, components: ComponentLookup) {
	return doc.sections.flatMap((section) => {
		const component = section.componentId ? components[section.componentId] : null;
		const shared = component?.section;
		return sectionProblems(
			shared ? { ...shared, hidden: section.hidden } : section,
			component?.kind === "code" ? component.fields : [],
		).map((problem) => ({ section, problem }));
	});
}
