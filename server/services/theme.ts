/**
 * The published theme. Pages read it from KV (it can take up to a minute to reach every region
 * after a change); the admin's editor and preview read the database directly.
 */
import { and, eq, inArray } from "drizzle-orm";
import { assets } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { assetKeysIn, assetUrl } from "../lib/asset-model";
import { getSettings, setSetting, type Template } from "../lib/settings";
import {
	BASE_TEMPLATES,
	linksToPages,
	normalizeTheme,
	pickText,
	relinkPages,
	type Theme,
	templateInfo,
} from "../lib/theme";
import { audit } from "./accounts";
import { withCurrentAddresses } from "./asset-addresses";

const KV_KEY = "theme:v2";

/** The published theme from the database (no cache). */
export async function readTheme(db: Db): Promise<Theme> {
	const s = await getSettings(db, ["appearance.theme", "appearance.template"]);
	return normalizeTheme(s["appearance.theme"], s["appearance.template"]);
}

/** The published theme for pages: KV first, then the database. */
export async function loadTheme(env: AppEnv, db: Db): Promise<Theme> {
	const cached = await env.KV.get<Theme>(KV_KEY, "json").catch(() => null);
	if (cached?.template) return normalizeTheme(cached);
	const theme = await readTheme(db);
	await env.KV.put(KV_KEY, JSON.stringify(theme)).catch(() => undefined);
	return theme;
}

export async function clearThemeCache(env: AppEnv): Promise<void> {
	await env.KV.delete(KV_KEY).catch(() => undefined);
}

/** What changed, in words for Team activity. */
export function describeThemeChange(before: Theme, after: Theme): string {
	const parts: string[] = [];
	if (before.template !== after.template)
		parts.push(`switched the template to ${templateInfo(after.template).name}`);
	const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
	const areas: string[] = [];
	if (
		before.template === after.template &&
		(before.preset !== after.preset ||
			before.mode !== after.mode ||
			before.radius !== after.radius)
	)
		areas.push("the colors");
	if (
		before.template === after.template &&
		(before.font !== after.font || changed(before.fonts, after.fonts))
	)
		areas.push("the fonts");
	if (changed(before.header, after.header)) areas.push("the header");
	if (changed(before.footer, after.footer)) areas.push("the footer");
	if (changed(before.menu, after.menu)) areas.push("the menu");
	if (changed(before.tagline, after.tagline)) areas.push("the tagline");
	if (before.css !== after.css || before.head !== after.head) areas.push("the custom code");
	if (areas.length) {
		const list = new Intl.ListFormat("en", { type: "conjunction" }).format(areas);
		parts.push(`changed ${list}`);
	}
	return parts.length ? parts.join(" and ") : "published the appearance";
}

/** The theme with its fonts as the library has them now, and without the ones it doesn't have. */
export async function withLibraryFonts(db: Db, theme: Theme): Promise<Theme> {
	const keyOf = (font: Theme["fonts"]["body"]) => assetKeysIn(font?.url ?? "")[0];
	const keys = [keyOf(theme.fonts.heading), keyOf(theme.fonts.body)].filter(Boolean);
	if (!keys.length) return theme;
	const rows = await db
		.select()
		.from(assets)
		.where(and(eq(assets.kind, "font"), inArray(assets.key, keys)))
		.all();
	const fresh = (font: Theme["fonts"]["body"]) => {
		const row = rows.find((r) => r.key === keyOf(font));
		return row ? { url: assetUrl(row), name: row.name, variable: row.variable } : null;
	};
	return {
		...theme,
		fonts: { heading: fresh(theme.fonts.heading), body: fresh(theme.fonts.body) },
	};
}

/**
 * Puts a theme on the live site. Code for <head> runs on every learner page with the visitor's own
 * session, so only the Owner may change it. Unless `headCode` is set, the current code stays.
 */
export async function publishTheme(
	env: AppEnv,
	db: Db,
	raw: unknown,
	actorId: string,
	{ headCode = false }: { headCode?: boolean } = {},
): Promise<Theme> {
	const before = await readTheme(db);
	const sent = await withCurrentAddresses(db, normalizeTheme(raw, before.template));
	const theme = await withLibraryFonts(db, sent);
	if (!headCode) theme.head = before.head;
	await setSetting(db, "appearance.theme", theme, actorId);
	const base = templateInfo(theme.template).base;
	if ((BASE_TEMPLATES as readonly string[]).includes(theme.template))
		await setSetting(db, "appearance.template", theme.template as Template, actorId);
	else await setSetting(db, "appearance.template", base, actorId);
	await env.KV.put(KV_KEY, JSON.stringify(theme)).catch(() => undefined);
	await audit(db, actorId, "appearance.publish", null, {
		text: describeThemeChange(before, theme),
		template: theme.template,
	});
	return theme;
}

/** After a page moves (or, with `to` null, goes away), updates the header and footer links to it. */
export async function relinkTheme(
	env: AppEnv,
	db: Db,
	slugs: string[],
	to: string | null,
	actorId: string,
): Promise<number> {
	const theme = await readTheme(db);
	const links = linksToPages(theme, slugs, "en").length;
	if (!links) return 0;
	const next = relinkPages(theme, slugs, to);
	await setSetting(db, "appearance.theme", next, actorId);
	await env.KV.put(KV_KEY, JSON.stringify(next)).catch(() => undefined);
	return links;
}

/** The menu labels and texts in one language, for the header and footer. */
export function themeText(theme: Theme, locale: string, defaultLocale: string) {
	return {
		tagline: pickText(theme.tagline, locale, defaultLocale),
		announcement: pickText(theme.header.announcementText, locale, defaultLocale),
		button: pickText(theme.header.buttonText, locale, defaultLocale),
		copyright: pickText(theme.footer.copyright, locale, defaultLocale),
	};
}
