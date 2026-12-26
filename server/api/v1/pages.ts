/**
 * Pages, for an API key. Creating and editing touch only the draft; publish_page makes it public.
 */
import { eq } from "drizzle-orm";
import { pages } from "../../../db/schema";
import { siteOrigin } from "../../env";
import {
	BUILTIN_PAGES,
	builtinDoc,
	builtinName,
	cleanPageDoc,
	isBuiltinSlug,
	type PageDoc,
	type PageProblem,
	pagePath,
	SECTION_TYPES,
	STARTERS,
	sectionType,
} from "../../lib/page-model";
import { type ComponentLookup, componentIds, docProblems, fieldsOf } from "../../lib/page-resolve";
import { can } from "../../lib/permissions";
import { linksToPages } from "../../lib/theme";
import { componentLookup } from "../../services/components";
import {
	docOf,
	enabledLocales,
	hasUnpublishedChanges,
	languageStates,
	listPages,
	oldAddresses,
	type PageRow,
	pageStatus,
} from "../../services/pages";
import { readTheme } from "../../services/theme";
import { merge, notKept, offLanguages } from "./kept";
import {
	answered,
	choice,
	flag,
	id,
	iso,
	isoDate,
	needed,
	type Operation,
	type OperationContext,
	OperationError,
	PAGES,
	pageOf,
	perLocale,
	refuse,
	text,
	without,
} from "./kit";
import type { Fields } from "./schema";
import { buildSections, sectionList } from "./sections";

/** The built-in pages by a fixed ID, such as home for @home: their rows are made on first use. */
const BUILTIN = new Map(Object.keys(BUILTIN_PAGES).map((slug) => [slug.slice(1), slug]));
const builtinId = (slug: string) => (Object.hasOwn(BUILTIN_PAGES, slug) ? slug.slice(1) : null);

const pageId = id("Page ID, from list_pages. Built-in pages are home, courses and before-call.");

const PROBLEMS: Record<PageProblem, string> = {
	placeholder: "It still has starter text to write over.",
	empty: "Its main content, or a field it requires, is empty.",
	video: "No video is picked.",
	image: "No image is picked.",
	embed: "It has no address to embed.",
	button: "A button has no link.",
};

const VALUES: Record<string, string> = {
	text: "One line of text.",
	longtext: "Text, up to 8000 characters. An empty line starts a paragraph.",
	link: "A path such as /courses, an #anchor, or an http(s) or mailto address.",
	image: "An image's address: a url from list_assets or upload_asset, or https://…",
	list: 'A list of texts: ["First", "Second"].',
	faq: 'Up to 40 of { "q": "Question", "a": "Answer" }.',
	stats: 'Up to 6 of { "value": "10", "label": "lessons" }.',
	columns: 'Up to 4 of { "heading": "…", "text": "…" }.',
	buttons: 'One or two of { "text": "…", "link": "/courses", "primary": true }.',
	course: "A course ID, from list_courses.",
	courses: "A list of course IDs. Empty shows every public course.",
	lesson: "A lesson ID, from get_course.",
	number: "A number.",
	date: "A date, as text.",
	bool: "true or false.",
	color: "A colour such as #2563EB.",
	html: "HTML and CSS. It's shown in a sandbox.",
	url: "An https:// address.",
};

async function findPage(ctx: OperationContext, pageId: string): Promise<PageRow | undefined> {
	const slug = BUILTIN.get(pageId);
	return ctx.db
		.select()
		.from(pages)
		.where(slug ? eq(pages.slug, slug) : eq(pages.id, pageId))
		.get();
}

/** The page to change. A built-in one gets its row on first use, as in the admin. */
async function needPage(ctx: OperationContext, pageId: string): Promise<PageRow> {
	let row = await findPage(ctx, pageId);
	if (!row && BUILTIN.has(pageId)) {
		await ctx.admin("POST", "/pages/builtin", { slug: BUILTIN.get(pageId) });
		row = await findPage(ctx, pageId);
	}
	if (!row) throw new OperationError(404, "not_found");
	return row;
}

async function needCustomPage(ctx: OperationContext, pageId: string): Promise<PageRow> {
	const row = BUILTIN.has(pageId) ? null : await findPage(ctx, pageId);
	if (row === undefined) throw new OperationError(404, "not_found");
	if (row?.kind !== "custom") throw new OperationError(409, "builtin_page");
	return row;
}

const problemsOf = (doc: PageDoc, lookup: ComponentLookup) =>
	docProblems(doc, lookup).map(({ section, problem }) => ({
		sectionId: section.id,
		type: section.type,
		problem: PROBLEMS[problem],
	}));

async function pageData(ctx: OperationContext, pageId: string) {
	const [row, { locales, def }] = await Promise.all([
		findPage(ctx, pageId),
		enabledLocales(ctx.db),
	]);
	const slug = row?.slug ?? BUILTIN.get(pageId);
	if (!slug) throw new OperationError(404, "not_found");
	const builtin = isBuiltinSlug(slug);
	const draft = row ? docOf(row.draft) : builtinDoc(slug);
	const [lookup, theme, old] = await Promise.all([
		componentLookup(ctx.db, componentIds(draft)),
		builtin ? null : readTheme(ctx.db),
		builtin ? [] : oldAddresses(ctx.db, row!.id),
	]);
	// As it would be saved again, so what's read here can be sent back.
	const doc = cleanPageDoc(draft, {
		locales,
		allowCode: true,
		componentFields: fieldsOf(lookup),
	});
	return {
		id: builtin ? (builtinId(slug) ?? row!.id) : row!.id,
		name: builtin ? builtinName(slug) : row!.name,
		kind: builtin ? "builtin" : "custom",
		status: row ? pageStatus(row) : "published",
		publishAt: iso(row?.publishAt),
		path: pagePath(slug),
		// A live page's new address waits for the next publish.
		newSlug: draft.slug && draft.slug !== slug ? draft.slug : null,
		unpublishedChanges: row ? hasUnpublishedChanges(row) : false,
		title: doc.title,
		description: doc.description,
		sections: doc.sections,
		languages: languageStates(doc, locales, def),
		problems: problemsOf(doc, lookup),
		menuLinks: theme ? linksToPages(theme, [slug, ...old], def) : [],
		editUrl: row ? `${siteOrigin(ctx.env)}/admin/pages/${row.id}` : null,
	};
}

const pageFields: Fields = {
	title: perLocale(
		"The title in browser tabs and search results, per language.",
		text("Title.", 120),
	),
	description: perLocale(
		"The description for search results, per language.",
		text("Description.", 300),
	),
};
const slugField = needed("Address after the academy's domain, such as webinar.", 60);

/** The draft with the input's changes. Checks everything before anything is saved. */
async function changedDoc(
	ctx: OperationContext,
	input: Record<string, any>,
	old: PageDoc,
	builtin: boolean,
): Promise<PageDoc> {
	const { locales } = await enabledLocales(ctx.db);
	const doc = {
		title: merge(old.title, input.title),
		description: merge(old.description, input.description),
		sections: old.sections,
	};
	const issues = ["title", "description"].flatMap((k) => offLanguages(input[k], locales, k));
	if (!issues.length) {
		const clean = cleanPageDoc({ ...doc, sections: [] }, { locales, allowCode: false });
		for (const k of ["title", "description"] as const)
			issues.push(...notKept(input[k], clean[k], k));
	}
	refuse(issues);
	if (input.sections) {
		doc.sections = await buildSections(ctx, input.sections, old.sections, locales);
		const gone = old.sections.filter(
			(s) =>
				builtin && sectionType(s.type)?.locked && !doc.sections.some((x) => x.id === s.id),
		);
		refuse(
			gone.map(
				(s) =>
					`sections: the built-in ${s.type} block (${s.id}) can't be removed. Send it with hidden: true.`,
			),
		);
	}
	return doc;
}

export const PAGE_OPERATIONS: Operation[] = [
	{
		name: "list_section_types",
		title: "List section types",
		description:
			"What pages are built from: every section type, its fields, and what each kind of field takes. Read it before writing sections.",
		method: "GET",
		path: "/section-types",
		access: "read",
		permission: "pages.edit",
		input: {},
		run: async () => ({
			data: {
				sections: SECTION_TYPES.map((t) => ({
					type: t.type,
					name: t.name,
					description:
						t.type === "component"
							? "A component from list_components. Its fields are in get_component."
							: t.description,
					...(t.locked ? { onlyOnBuiltinPages: true } : {}),
					...(t.codeOnly ? { onlyOwnersAndAdmins: true } : {}),
					fields: t.fields.map((f) => ({
						key: f.key,
						label: f.label,
						in: f.perLanguage ? "text.<language>" : "data",
						takes: f.type,
						...(f.required ? { required: true } : {}),
						...(f.help ? { help: f.help } : {}),
					})),
				})),
				values: VALUES,
				starters: STARTERS,
			},
		}),
	},
	{
		name: "list_pages",
		title: "List pages",
		description:
			"The academy's pages, built-in ones included, with their address, whether each is a draft, scheduled or published, and which languages are written.",
		method: "GET",
		path: "/pages",
		access: "read",
		permission: "pages.edit",
		input: { ...PAGES },
		async run({ db }, input) {
			const [rows, { locales, def }] = await Promise.all([listPages(db), enabledLocales(db)]);
			const unused = [...BUILTIN.values()].filter((s) => !rows.some((r) => r.slug === s));
			return pageOf(
				[
					...unused.map((slug) => {
						const doc = builtinDoc(slug);
						return {
							id: builtinId(slug)!,
							name: builtinName(slug),
							kind: "builtin",
							status: "published",
							publishAt: null,
							path: pagePath(slug),
							sections: doc.sections.filter((s) => !s.hidden).length,
							languages: languageStates(doc, locales, def),
							unpublishedChanges: false,
							updatedBy: null,
							updatedAt: null,
						};
					}),
					...rows.map((r) => ({
						...without(r, "slug", "components"),
						id: builtinId(r.slug) ?? r.id,
						name: r.kind === "builtin" ? builtinName(r.slug) : r.name,
						publishAt: iso(r.publishAt),
						updatedAt: iso(r.updatedAt),
					})),
				],
				input,
			);
		},
	},
	{
		name: "get_page",
		title: "Get a page",
		description:
			"One page's draft: its texts and sections, what isn't finished, whether it has changes that aren't published, and which menus link to it.",
		method: "GET",
		path: "/pages/{pageId}",
		access: "read",
		permission: "pages.edit",
		input: { pageId },
		run: async (ctx, input) => ({ data: await pageData(ctx, input.pageId) }),
	},
	{
		name: "create_page",
		title: "Create a page",
		description:
			"Makes a draft page that only the team can see, from a starter or from your own sections. Use publish_page to make it public.",
		method: "POST",
		path: "/pages",
		access: "write",
		permission: "pages.edit",
		input: {
			name: needed("Name, and the title until you set one.", 60),
			slug: { ...slugField, description: `${slugField.description} Default: from the name.` },
			starter: choice(
				STARTERS.map((s) => s.id),
				"Sections to start from, with English text to write over. Default: blank.",
			),
			...pageFields,
			sections: sectionList(
				"The page's sections, top to bottom, instead of a starter's. See list_section_types.",
			),
		},
		required: ["name"],
		async run(ctx, input) {
			// Checked first, so a mistake doesn't leave an empty page behind.
			const empty = { title: {}, description: {}, sections: [] };
			const wanted = await changedDoc(ctx, input, empty, false);
			const { id } = await ctx.admin("POST", "/pages", {
				name: input.name,
				slug: input.slug,
				starter: input.sections ? "blank" : input.starter,
			});
			if (input.title || input.description || input.sections) {
				const made = docOf((await needPage(ctx, id)).draft);
				await ctx.admin("PUT", `/pages/${id}`, {
					doc: {
						title: { ...made.title, ...wanted.title },
						description: wanted.description,
						sections: input.sections ? wanted.sections : made.sections,
					},
				});
			}
			return { data: await pageData(ctx, id) };
		},
	},
	{
		name: "update_page",
		title: "Edit a page's draft",
		description:
			"Changes only the fields you send, and only in the draft: visitors see it after publish_page. A draft page's address changes at once; a live one's waits for publish_page.",
		method: "PATCH",
		path: "/pages/{pageId}",
		access: "write",
		permission: "pages.edit",
		input: {
			pageId,
			name: needed("Name in the admin.", 60),
			slug: slugField,
			...pageFields,
			sections: sectionList(
				"Every section the page should have, top to bottom: ones left out are removed. Send { id } alone to keep a section as it is, or { id } with the fields that change. A section without a known ID is new.",
			),
		},
		async run(ctx, input) {
			const row = await needPage(ctx, input.pageId);
			const builtin = row.kind === "builtin";
			if (builtin && (input.name !== undefined || input.slug !== undefined))
				throw new OperationError(409, "builtin_page");
			await ctx.admin("PUT", `/pages/${row.id}`, {
				doc: await changedDoc(ctx, input, docOf(row.draft), builtin),
				name: input.name,
				slug: input.slug,
			});
			return { data: await pageData(ctx, input.pageId) };
		},
	},
	{
		name: "duplicate_page",
		title: "Duplicate a page",
		description: "Copies a page's draft to a new draft page, at an address ending in -copy.",
		method: "POST",
		path: "/pages/{pageId}/duplicate",
		access: "write",
		permission: "pages.edit",
		input: { pageId },
		async run(ctx, input) {
			const row = await needCustomPage(ctx, input.pageId);
			const { id } = await ctx.admin("POST", `/pages/${row.id}/duplicate`);
			return { data: await pageData(ctx, id) };
		},
	},
	{
		name: "publish_page",
		title: "Publish or schedule a page",
		description:
			"Makes the draft public, replacing the version visitors see now. With publishAt in the future it goes live then, and until then a page that was live is offline. If sections aren't finished it's refused and says which. Check with the person first.",
		method: "POST",
		path: "/pages/{pageId}/publish",
		access: "write",
		permission: "pages.edit",
		destructive: true,
		input: {
			pageId,
			publishAt: isoDate("When it goes live. Leave out to publish now."),
			publishAnyway: flag("Publish even with sections that aren't finished."),
		},
		async run(ctx, input) {
			if (input.publishAt && !Number.isFinite(Date.parse(input.publishAt)))
				throw new OperationError(400, "invalid_date");
			const row = await needPage(ctx, input.pageId);
			if (input.publishAt && row.kind === "builtin")
				throw new OperationError(409, "builtin_page");
			const draft = docOf(row.draft);
			const problems = problemsOf(draft, await componentLookup(ctx.db, componentIds(draft)));
			if (problems.length && !input.publishAnyway)
				throw new OperationError(409, "page_unfinished", { problems });
			const { menuLinks } = await ctx.admin("POST", `/pages/${row.id}/publish`, {
				publishAt: input.publishAt ?? null,
			});
			const [now, { locales, def }] = await Promise.all([
				needPage(ctx, input.pageId),
				enabledLocales(ctx.db),
			]);
			return {
				data: {
					id: builtinId(now.slug) ?? now.id,
					status: pageStatus(now),
					publishAt: iso(now.publishAt),
					path: pagePath(now.slug),
					languages: languageStates(docOf(now.draft), locales, def),
					// Header and footer links that moved to the page's new address.
					menuLinksMoved: menuLinks ?? 0,
				},
			};
		},
	},
	{
		name: "unpublish_page",
		title: "Take a page offline",
		description:
			"Visitors can't open the page any more. The draft stays, so publish_page brings it back.",
		method: "POST",
		path: "/pages/{pageId}/unpublish",
		access: "write",
		permission: "pages.edit",
		destructive: true,
		input: { pageId },
		async run(ctx, input) {
			const row = await needCustomPage(ctx, input.pageId);
			return answered(await ctx.admin("POST", `/pages/${row.id}/unpublish`));
		},
	},
	{
		name: "delete_page",
		title: "Delete a page",
		description:
			"Deletes a page, live or not, in every language. This can't be undone. get_page lists the menu links to it, which stay unless you remove them too.",
		method: "DELETE",
		path: "/pages/{pageId}",
		access: "write",
		permission: "pages.edit",
		destructive: true,
		input: {
			pageId,
			removeMenuLinks: flag(
				"Also take the links to it out of the header and footer. Owners and Admins only.",
			),
		},
		async run(ctx, input) {
			const row = await needCustomPage(ctx, input.pageId);
			if (input.removeMenuLinks && !can(ctx.user.role, "settings.edit"))
				throw new OperationError(403, "forbidden");
			const query = input.removeMenuLinks ? "?links=remove" : "";
			return answered(await ctx.admin("DELETE", `/pages/${row.id}${query}`));
		},
	},
];
