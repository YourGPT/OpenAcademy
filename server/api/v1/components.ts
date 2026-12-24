/**
 * The components library, for an API key: saved sections, and code components (Owners and Admins).
 * Whether code components may run scripts is the Owner's switch in the admin, and isn't here.
 */
import { or, sql } from "drizzle-orm";
import { pages } from "../../../db/schema";
import { siteOrigin } from "../../env";
import { COMPONENT_FIELD_TYPES, type SectionDoc } from "../../lib/page-model";
import { componentIds } from "../../lib/page-resolve";
import { can } from "../../lib/permissions";
import { cleanFields } from "../../lib/repo-components";
import { getComponent, listLibrary } from "../../services/components";
import { docOf, enabledLocales } from "../../services/pages";
import { notKept } from "./kept";
import {
	answered,
	choice,
	flag,
	iso,
	needed,
	type Operation,
	type OperationContext,
	OperationError,
	PAGES,
	pageOf,
	refuse,
	text,
	without,
} from "./kit";
import type { Fields } from "./schema";
import { buildSections, componentId, sectionField } from "./sections";

const theId = componentId("Component ID, from list_components.");

const codeFields: Fields = {
	html: text(
		"Code components: the HTML. {{ key }} shows a field. It's drawn in a sandbox, and scripts run only if the Owner allowed them.",
		100_000,
	),
	css: text(
		"Code components: the CSS. It can use the academy's variables, such as var(--border).",
		100_000,
	),
	fields: {
		type: "array",
		description: "Code components: what editors fill in on each page.",
		maxItems: 24,
		items: {
			type: "object",
			properties: {
				key: {
					type: "string",
					description: "Its name in the HTML.",
					pattern: "^[a-zA-Z_][a-zA-Z0-9_]{0,40}$",
				},
				label: text("Its name in the editor.", 60),
				type: choice(COMPONENT_FIELD_TYPES, "What it takes."),
				perLanguage: flag("Written per language. For text, longtext, image and link."),
				required: flag("Whether it must be filled in."),
			},
			required: ["key", "type"],
		},
	},
};

/** The admin leaves out fields it can't use. */
function checkFields(fields: { key: string }[] | undefined) {
	if (!fields) return;
	const keys = fields.map((f) => f.key);
	const issues =
		new Set(keys).size < keys.length
			? ["fields: two have the same key."]
			: notKept(fields, cleanFields(fields), "fields");
	refuse(issues);
}

async function buildSection(ctx: OperationContext, sent: Record<string, any>, old?: SectionDoc) {
	if (sent.type === "component") refuse(["section: a component can't hold another component."]);
	const [section] = await buildSections(
		ctx,
		[old ? { ...sent, id: old.id } : sent],
		old ? [old] : [],
		(await enabledLocales(ctx.db)).locales,
		() => "section",
	);
	return section;
}

function onlyFor(kind: "section" | "code", input: Record<string, any>) {
	const wrong = (kind === "code" ? ["section"] : ["html", "css", "fields", "copyFrom"]).filter(
		(k) => input[k] !== undefined,
	);
	const what = kind === "code" ? "code component" : "saved section";
	refuse(wrong.map((k) => `${k} isn't for a ${what}.`));
}

async function usedOn({ db }: OperationContext, id: string) {
	// Not LIKE: D1 allows its patterns 50 bytes, and an ID alone has 36.
	const uses = `"componentId":"${id}"`;
	const rows = await db
		.select()
		.from(pages)
		.where(or(sql`instr(${pages.draft}, ${uses})`, sql`instr(${pages.published}, ${uses})`))
		.all();
	const has = (doc: unknown) => componentIds(docOf(doc)).includes(id);
	return rows
		.filter((p) => has(p.draft) || has(p.published))
		.map((p) => ({
			pageId: p.id,
			name: p.name || p.slug,
			// Live pages change as soon as the component does; the others when they're published.
			live: p.status === "published" && has(p.published),
		}));
}

async function componentData(ctx: OperationContext, id: string) {
	const [c, used] = await Promise.all([getComponent(ctx.db, id), usedOn(ctx, id)]);
	if (!c) throw new OperationError(404, "not_found");
	const repo = id.startsWith("repo:");
	return {
		id: c.id,
		name: c.name,
		kind: repo ? "repo" : c.kind,
		...(c.kind === "code"
			? { html: c.html, css: c.css, fields: c.fields }
			: { section: c.section }),
		usedOn: used,
		editUrl: repo ? null : `${siteOrigin(ctx.env)}/admin/components/${id}`,
	};
}

/** A component that can be changed, by someone who may. */
async function needComponent(ctx: OperationContext, id: string) {
	const c = await getComponent(ctx.db, id);
	if (!c) throw new OperationError(404, "not_found");
	if (id.startsWith("repo:")) throw new OperationError(409, "repo_component");
	if (c.kind === "code" && !can(ctx.user.role, "components.edit"))
		throw new OperationError(403, "forbidden");
	return c;
}

export const COMPONENT_OPERATIONS: Operation[] = [
	{
		name: "list_components",
		title: "List components",
		description:
			"Reusable parts of pages. section: a section saved from a page. code: HTML and CSS with fields to fill in. repo: a code component that ships with the academy, to use or copy.",
		method: "GET",
		path: "/components",
		access: "read",
		permission: "pages.edit",
		input: { ...PAGES },
		async run({ db }, input) {
			return pageOf(
				(await listLibrary(db)).map((c) => ({
					...without(c, "html", "css", "usedOn"),
					pages: c.usedOn,
					updatedAt: iso(c.updatedAt),
				})),
				input,
			);
		},
	},
	{
		name: "get_component",
		title: "Get a component",
		description:
			"One component: its section, or its HTML, CSS and fields, and the pages that use it. Live ones change as soon as the component does.",
		method: "GET",
		path: "/components/{componentId}",
		access: "read",
		permission: "pages.edit",
		input: { componentId: theId },
		run: async (ctx, input) => ({ data: await componentData(ctx, input.componentId) }),
	},
	{
		name: "create_component",
		title: "Create a component",
		description:
			"Saves a section for reuse, or makes a code component (Owners and Admins). Put it on a page with a section of type component.",
		method: "POST",
		path: "/components",
		access: "write",
		permission: "pages.edit",
		input: {
			name: needed("Name.", 60),
			kind: choice(["section", "code"], "What it is."),
			section: sectionField("Saved sections: the section, as on a page."),
			...codeFields,
			copyFrom: componentId(
				"Code components: one to copy, such as a repo one. What you send replaces its parts.",
			),
		},
		required: ["name", "kind"],
		async run(ctx, input) {
			onlyFor(input.kind, input);
			const body: Record<string, unknown> = { name: input.name, kind: input.kind };
			if (input.kind === "code") {
				if (!can(ctx.user.role, "components.edit"))
					throw new OperationError(403, "forbidden");
				checkFields(input.fields);
				if (input.copyFrom) {
					const source = await getComponent(ctx.db, input.copyFrom);
					if (!source) throw new OperationError(404, "component_not_found");
					if (source.kind !== "code") throw new OperationError(422, "component_not_code");
				} else if (input.html === undefined) refuse(["html or copyFrom is required."]);
				const { html, css, fields } = input;
				Object.assign(body, { from: input.copyFrom, html, css, fields });
			} else {
				if (!input.section) refuse(["section is required."]);
				body.section = await buildSection(ctx, input.section);
			}
			const { id } = await ctx.admin("POST", "/components", body);
			return { data: await componentData(ctx, id) };
		},
	},
	{
		name: "update_component",
		title: "Edit a component",
		description:
			"Changes only the fields you send. There is no draft: every published page that uses it changes at once. get_component lists them, so check with the person first.",
		method: "PATCH",
		path: "/components/{componentId}",
		access: "write",
		permission: "pages.edit",
		destructive: true,
		input: {
			componentId: theId,
			name: needed("Name.", 60),
			section: sectionField("Saved sections: the fields of the section that change."),
			...codeFields,
		},
		async run(ctx, input) {
			const old = await needComponent(ctx, input.componentId);
			onlyFor(old.kind, input);
			checkFields(input.fields);
			const body = without(input, "componentId", "section");
			if (input.section)
				body.section = await buildSection(ctx, input.section, old.section ?? undefined);
			const { pagesUpdated } = await ctx.admin("PUT", `/components/${old.id}`, body);
			return { data: { ...(await componentData(ctx, old.id)), pagesUpdated } };
		},
	},
	{
		name: "delete_component",
		title: "Delete a component",
		description:
			"Deletes a component no page uses. One in use is refused. This can't be undone.",
		method: "DELETE",
		path: "/components/{componentId}",
		access: "write",
		permission: "pages.edit",
		destructive: true,
		input: { componentId: theId },
		async run(ctx, input) {
			const { id } = await needComponent(ctx, input.componentId);
			return answered(await ctx.admin("DELETE", `/components/${id}`));
		},
	},
];
