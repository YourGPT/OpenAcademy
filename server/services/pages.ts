/**
 * Pages: the builder's working copy (draft), what's published, and the published page resolved
 * per language in page_contents, cached in KV. The admin reads the database directly.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { assets, courses, languages, pageContents, pages, users } from "../../db/schema";
import { isLocale, LOCALES } from "../../locales";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { assetKeysIn } from "../lib/asset-model";
import { inChunks } from "../lib/chunks";
import {
	builtinDoc,
	cleanPageDoc,
	fieldsFor,
	missingText,
	type PageDoc,
	pagePath,
	type StarterId,
	sectionType,
	starterDoc,
} from "../lib/page-model";
import {
	type AltLookup,
	componentIds,
	fieldsOf,
	type RenderSection,
	resolvePage,
} from "../lib/page-resolve";
import { getSetting, setSetting } from "../lib/settings";
import { audit } from "./accounts";
import { withCurrentAddresses } from "./asset-addresses";
import { componentLookup } from "./components";
import { relinkTheme } from "./theme";

export type PageRow = typeof pages.$inferSelect;

export function cleanPageSlug(raw: unknown): string {
	return String(raw ?? "")
		.toLowerCase()
		.trim()
		.replace(/^\/+/, "")
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);
}

export async function enabledLocales(db: Db): Promise<{ locales: string[]; def: string }> {
	const rows = await db.select().from(languages).orderBy(asc(languages.position)).all();
	const on = rows.filter((l) => l.enabled && isLocale(l.code));
	const def = on.find((l) => l.isDefault)?.code ?? "en";
	const locales = on.length ? [def, ...on.map((l) => l.code).filter((c) => c !== def)] : ["en"];
	return { locales, def };
}

export function docOf(raw: unknown): PageDoc {
	const r = (raw ?? {}) as Partial<PageDoc>;
	return {
		title: r.title ?? {},
		description: r.description ?? {},
		sections: Array.isArray(r.sections) ? r.sections : [],
		...(typeof r.slug === "string" && r.slug ? { slug: r.slug } : {}),
	};
}

/** A built-in page's row, made on first use with its own blocks. */
export async function ensureBuiltinPage(db: Db, slug: string): Promise<PageRow> {
	const found = await db.select().from(pages).where(eq(pages.slug, slug)).get();
	if (found) return found;
	const doc = builtinDoc(slug);
	await db
		.insert(pages)
		.values({
			slug,
			kind: "builtin",
			name: slug,
			status: "published",
			draft: doc,
			published: doc,
			publishedAt: new Date(),
		})
		.onConflictDoNothing();
	return (await db.select().from(pages).where(eq(pages.slug, slug)).get())!;
}

export interface PageListItem {
	id: string;
	slug: string;
	path: string;
	name: string;
	kind: "custom" | "builtin";
	status: "draft" | "published" | "scheduled";
	publishAt: number | null;
	sections: number;
	components: number;
	/** Per language: "full" (every section written), "partial" or "none". */
	languages: { code: string; state: "full" | "partial" | "none" }[];
	unpublishedChanges: boolean;
	updatedBy: string | null;
	updatedAt: number;
}

export function pageStatus(row: Pick<PageRow, "status" | "publishAt">): PageListItem["status"] {
	if (row.status !== "published") return "draft";
	return row.publishAt && row.publishAt.getTime() > Date.now() ? "scheduled" : "published";
}

export const hasUnpublishedChanges = (row: Pick<PageRow, "draft" | "published">) =>
	JSON.stringify(row.draft) !== JSON.stringify(row.published);

export function languageStates(doc: PageDoc, locales: string[], def: string) {
	return locales.map((code) => {
		if (code === def) return { code, state: "full" as const };
		const withText = doc.sections.filter((s) => fieldsFor(s).some((f) => f.perLanguage));
		const written = withText.filter((s) => Object.keys(s.text[code] ?? {}).length);
		const missing = doc.sections.some((s) => missingText(s, code, def, fieldsFor(s)));
		const titleMissing = Boolean(doc.title[def]) && !doc.title[code];
		return {
			code,
			state:
				!written.length && withText.length
					? ("none" as const)
					: missing || titleMissing
						? ("partial" as const)
						: ("full" as const),
		};
	});
}

export async function listPages(db: Db): Promise<PageListItem[]> {
	const [{ locales, def }, rows] = await Promise.all([
		enabledLocales(db),
		db
			.select({ p: pages, who: users.name, email: users.email })
			.from(pages)
			.leftJoin(users, eq(users.id, pages.updatedBy))
			.orderBy(asc(pages.createdAt))
			.all(),
	]);
	return rows.map(({ p, who, email }) => {
		const doc = docOf(p.draft);
		return {
			id: p.id,
			slug: p.slug,
			path: pagePath(p.slug),
			name: p.name || p.slug,
			kind: p.kind,
			status: pageStatus(p),
			publishAt: p.publishAt?.getTime() ?? null,
			sections: doc.sections.filter((s) => !s.hidden).length,
			components: doc.sections.filter((s) => s.type === "component").length,
			languages: languageStates(doc, locales, def),
			unpublishedChanges: hasUnpublishedChanges(p),
			updatedBy: who ?? email ?? null,
			updatedAt: p.updatedAt.getTime(),
		};
	});
}

export async function createPage(
	db: Db,
	input: { name: string; slug: string; starter: StarterId },
	actorId: string,
): Promise<PageRow> {
	const { def } = await enabledLocales(db);
	const doc = starterDoc(input.starter, input.name, def);
	const row = (await db
		.insert(pages)
		.values({
			slug: input.slug,
			kind: "custom",
			name: input.name,
			status: "draft",
			draft: doc,
			updatedBy: actorId,
		})
		.returning()
		.get())!;
	await dropRedirect(db, row.slug);
	await audit(db, actorId, "page.create", row.id, { text: `created the page ${input.name}` });
	return row;
}

export async function saveDraft(
	db: Db,
	page: PageRow,
	raw: unknown,
	opts: { allowCode: boolean; actorId: string; name?: string; slug?: string },
): Promise<PageDoc> {
	const { locales } = await enabledLocales(db);
	const existing = docOf(page.draft);
	const rawIds = componentIds(raw as PageDoc);
	const lookup = await componentLookup(db, rawIds);
	const doc = cleanPageDoc(raw, {
		locales,
		allowCode: opts.allowCode,
		existing: existing.sections,
		componentFields: fieldsOf(lookup),
	});
	// Built-in blocks can be hidden or moved but not removed.
	if (page.kind === "builtin") {
		for (const s of existing.sections) {
			if (sectionType(s.type)?.locked && !doc.sections.some((x) => x.id === s.id))
				doc.sections.push(s);
		}
	}
	doc.sections = doc.sections.filter(
		(s) => s.type !== "component" || (s.componentId && lookup[s.componentId]),
	);
	// A live page keeps its address until the next publish. A draft's changes at once.
	const live = page.status === "published";
	const slug = opts.slug ?? (live ? existing.slug : undefined) ?? page.slug;
	if (live && slug !== page.slug) doc.slug = slug;
	const draft = await withCurrentAddresses(db, doc);
	await db
		.update(pages)
		.set({
			...(live ? {} : { slug }),
			draft,
			updatedBy: opts.actorId,
			...(opts.name ? { name: opts.name } : {}),
		})
		.where(eq(pages.id, page.id));
	if (!live && slug !== page.slug) await dropRedirect(db, slug);
	return draft;
}

const kvKey = (slug: string, locale: string) => `page:${slug}:${locale}`;

/** Clears the cached page at an address, in every language (also those since turned off). */
async function clearCached(env: AppEnv, slug: string) {
	await Promise.all(LOCALES.map((l) => env.KV.delete(kvKey(slug, l)).catch(() => undefined)));
}

/** The addresses a page had before. */
export async function oldAddresses(db: Db, pageId: string): Promise<string[]> {
	const redirects = await getSetting(db, "pages.redirects");
	return Object.keys(redirects).filter((slug) => redirects[slug] === pageId);
}

/** An address that's used again no longer leads to the page that had it before. */
async function dropRedirect(db: Db, slug: string) {
	const { [slug]: old, ...rest } = await getSetting(db, "pages.redirects");
	if (old) await setSetting(db, "pages.redirects", rest);
}

/** The address of the live page that used to be at `slug`. */
export async function movedTo(db: Db, slug: string): Promise<string | null> {
	const redirects = await getSetting(db, "pages.redirects");
	if (!Object.hasOwn(redirects, slug)) return null;
	const page = await db.select().from(pages).where(eq(pages.id, redirects[slug])).get();
	return page && page.slug !== slug && pageStatus(page) === "published" ? page.slug : null;
}

export interface PublishedPage {
	pageId: string;
	title: string;
	description: string;
	sections: RenderSection[];
	publishAt: number | null;
}

/** What the images in `content` show, as the asset library says. */
async function imageAlts(db: Db, content: unknown): Promise<AltLookup> {
	const rows = await inChunks(assetKeysIn(JSON.stringify(content)), (keys) =>
		db
			.select({ key: assets.key, alt: assets.alt })
			.from(assets)
			.where(inArray(assets.key, keys))
			.all(),
	);
	return Object.fromEntries(rows.map((r) => [r.key, r.alt]));
}

/** Writes the published page, resolved per language, and refreshes the cache. */
export async function writeContents(env: AppEnv, db: Db, page: PageRow, doc: PageDoc) {
	const { locales, def } = await enabledLocales(db);
	const lookup = await componentLookup(db, componentIds(doc));
	const alts = await imageAlts(db, [doc, lookup]);
	const contents = locales.map((locale) => {
		const resolved = resolvePage(doc, locale, def, lookup, { alts });
		return db.insert(pageContents).values({
			pageId: page.id,
			locale,
			title: resolved.title || page.name,
			description: resolved.description || null,
			sections: resolved.sections,
		});
	});
	// At once: two changes at the same moment would both add the page's rows.
	await db.batch([db.delete(pageContents).where(eq(pageContents.pageId, page.id)), ...contents]);
	await clearCached(env, page.slug);
}

/** Publishes the draft, at its new address if that changed. Returns how many menu links moved. */
export async function publishPage(
	env: AppEnv,
	db: Db,
	page: PageRow,
	opts: { publishAt: Date | null; actorId: string },
): Promise<{ slug: string; menuLinks: number }> {
	const { slug = page.slug, ...doc } = await withCurrentAddresses(db, docOf(page.draft));
	const moved = slug !== page.slug;
	await db
		.update(pages)
		.set({
			slug,
			status: "published",
			draft: doc,
			published: doc,
			publishAt: opts.publishAt,
			publishedAt: new Date(),
			updatedBy: opts.actorId,
		})
		.where(eq(pages.id, page.id));
	await writeContents(env, db, { ...page, slug, published: doc }, doc);
	let menuLinks = 0;
	if (moved) {
		await clearCached(env, page.slug);
		const { [slug]: _, ...redirects } = await getSetting(db, "pages.redirects");
		await setSetting(db, "pages.redirects", { ...redirects, [page.slug]: page.id });
		const old = (await oldAddresses(db, page.id)).filter((s) => s !== slug);
		menuLinks = await relinkTheme(env, db, old, slug, opts.actorId);
	}
	await audit(db, opts.actorId, "page.publish", page.id, {
		text:
			opts.publishAt && opts.publishAt.getTime() > Date.now()
				? `scheduled ${page.name || page.slug} to go live`
				: `published ${page.name || slug}${moved ? ` at /${slug}` : ""}`,
	});
	return { slug, menuLinks };
}

export async function unpublishPage(env: AppEnv, db: Db, page: PageRow, actorId: string) {
	await db
		.update(pages)
		.set({ status: "draft", published: null, publishAt: null, updatedBy: actorId })
		.where(eq(pages.id, page.id));
	await db.delete(pageContents).where(eq(pageContents.pageId, page.id));
	await clearCached(env, page.slug);
	await audit(db, actorId, "page.unpublish", page.id, { text: `took ${page.name} offline` });
}

export async function deletePage(
	env: AppEnv,
	db: Db,
	page: PageRow,
	actorId: string,
	opts: { removeLinks?: boolean } = {},
) {
	const old = await oldAddresses(db, page.id);
	if (opts.removeLinks) await relinkTheme(env, db, [page.slug, ...old], null, actorId);
	await unpublishPage(env, db, page, actorId);
	await db.delete(pages).where(eq(pages.id, page.id));
	if (old.length) {
		const redirects = Object.entries(await getSetting(db, "pages.redirects"));
		await setSetting(
			db,
			"pages.redirects",
			Object.fromEntries(redirects.filter(([, id]) => id !== page.id)),
		);
	}
	await audit(db, actorId, "page.delete", page.id, { text: `deleted the page ${page.name}` });
}

/** After a component changes, the published pages that use it get the new version. */
export async function refreshPagesUsing(env: AppEnv, db: Db, componentId: string): Promise<number> {
	const rows = await db.select().from(pages).where(eq(pages.status, "published")).all();
	let n = 0;
	for (const row of rows) {
		const doc = row.published ? docOf(row.published) : null;
		if (doc && componentIds(doc).includes(componentId)) {
			await writeContents(env, db, row, doc);
			n++;
		}
	}
	return n;
}

/** Resolves these published pages again, after something they show has changed. */
export async function refreshPages(env: AppEnv, db: Db, ids: string[]): Promise<void> {
	const rows = await inChunks(ids, (chunk) =>
		db.select().from(pages).where(inArray(pages.id, chunk)).all(),
	);
	for (const row of rows)
		if (row.published) await writeContents(env, db, row, docOf(row.published));
}

/** After languages change, every published page is resolved again. */
export async function refreshAllPages(env: AppEnv, db: Db): Promise<void> {
	const rows = await db.select().from(pages).where(eq(pages.status, "published")).all();
	for (const row of rows)
		if (row.published) await writeContents(env, db, row, docOf(row.published));
}

/**
 * The published page for learners: KV first, then the database. Built-in pages that were never
 * edited have no row; they return null and the page shows its own blocks.
 */
export async function publishedPage(
	env: AppEnv,
	db: Db,
	slug: string,
	locale: string,
): Promise<PublishedPage | null> {
	const cached = await env.KV.get<PublishedPage | { none: true }>(
		kvKey(slug, locale),
		"json",
	).catch(() => null);
	let page: PublishedPage | null = cached && !("none" in cached) ? cached : null;
	if (!page) {
		const row = await db
			.select({ p: pages, c: pageContents })
			.from(pages)
			.innerJoin(
				pageContents,
				and(eq(pageContents.pageId, pages.id), eq(pageContents.locale, locale)),
			)
			.where(and(eq(pages.slug, slug), eq(pages.status, "published")))
			.get();
		page = row
			? {
					pageId: row.p.id,
					title: row.c.title,
					description: row.c.description ?? "",
					sections: row.c.sections as RenderSection[],
					publishAt: row.p.publishAt?.getTime() ?? null,
				}
			: null;
		// Only pages are cached: addresses with no page (bots try many) cost a database read, not a KV write.
		if (page)
			await env.KV.put(kvKey(slug, locale), JSON.stringify(page), {
				expirationTtl: 60 * 60 * 24,
			}).catch(() => undefined);
	}
	if (page?.publishAt && page.publishAt > Date.now()) return null;
	return page;
}

/** Published custom pages, for the sitemap. */
export async function sitemapPages(db: Db): Promise<string[]> {
	const rows = await db
		.select({ slug: pages.slug, publishAt: pages.publishAt })
		.from(pages)
		.where(and(eq(pages.status, "published"), eq(pages.kind, "custom")))
		.all();
	return rows
		.filter((r) => !r.publishAt || r.publishAt.getTime() <= Date.now())
		.map((r) => `/${r.slug}`);
}

export async function courseTitles(db: Db, ids: string[]) {
	if (!ids.length) return [];
	return db
		.select({ id: courses.id, slug: courses.slug })
		.from(courses)
		.where(inArray(courses.id, ids))
		.all();
}
