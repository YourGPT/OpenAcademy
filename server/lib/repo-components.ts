/**
 * Code components that ship in the repo: components/<slug>/component.json, component.html and
 * component.css. Read at build time. They can be used on pages as they are (ID "repo:<slug>")
 * or copied into the library to change. Shared by the Worker and the browser.
 */
import { COMPONENT_FIELD_TYPES, type ComponentField } from "./page-model";

const meta = import.meta.glob<Record<string, unknown>>("../../components/*/component.json", {
	eager: true,
	import: "default",
});
const htmlFiles = import.meta.glob<string>("../../components/*/component.html", {
	eager: true,
	query: "?raw",
	import: "default",
});
const cssFiles = import.meta.glob<string>("../../components/*/component.css", {
	eager: true,
	query: "?raw",
	import: "default",
});

export interface CodeComponent {
	id: string;
	name: string;
	description: string;
	html: string;
	css: string;
	fields: ComponentField[];
}

export function cleanFields(raw: unknown): ComponentField[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: ComponentField[] = [];
	for (const item of raw.slice(0, 24)) {
		const r = (item ?? {}) as Record<string, unknown>;
		const key = typeof r.key === "string" ? r.key.trim() : "";
		if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/.test(key) || seen.has(key)) continue;
		seen.add(key);
		const type = COMPONENT_FIELD_TYPES.includes(r.type as ComponentField["type"])
			? (r.type as ComponentField["type"])
			: "text";
		out.push({
			key,
			label:
				typeof r.label === "string" && r.label.trim() ? r.label.trim().slice(0, 60) : key,
			type,
			perLanguage:
				r.perLanguage === true && ["text", "longtext", "image", "link"].includes(type),
			required: r.required === true,
		});
	}
	return out;
}

const slugOf = (path: string) => path.split("/").at(-2) ?? "";

export const REPO_COMPONENTS: CodeComponent[] = Object.entries(meta)
	.map(([path, raw]) => {
		const slug = slugOf(path);
		const dir = path.slice(0, path.lastIndexOf("/"));
		const html = htmlFiles[`${dir}/component.html`];
		if (!/^[a-z0-9-]{1,40}$/.test(slug) || typeof html !== "string") return null;
		const r = (raw ?? {}) as Record<string, unknown>;
		return {
			id: `repo:${slug}`,
			name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 60) : slug,
			description: typeof r.description === "string" ? r.description.slice(0, 200) : "",
			html,
			css: cssFiles[`${dir}/component.css`] ?? "",
			fields: cleanFields(r.fields),
		};
	})
	.filter((c): c is CodeComponent => Boolean(c));

export function repoComponent(id: string): CodeComponent | undefined {
	return REPO_COMPONENTS.find((c) => c.id === id);
}
