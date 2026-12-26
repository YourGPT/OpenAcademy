/**
 * The academy's look, for an API key. There's no draft: each change is on the live site at once.
 *
 * Code for <head> is left out on purpose. It runs on every page with the visitor's own session, so
 * a key that could set it could act as any Owner who opens the site, and get past its own limits.
 */
import {
	FONTS,
	FOOTER_LAYOUTS,
	HEADER_LAYOUTS,
	isAsDesigned,
	MODES,
	normalizeTheme,
	PRESETS,
	RADII,
	readThemeFile,
	TEMPLATES,
	type Theme,
	themeFile,
} from "../../lib/theme";
import { getAsset, toAsset } from "../../services/assets";
import { getSiteInfo } from "../../services/site";
import { readTheme } from "../../services/theme";
import { merge, mergeList, notKept } from "./kept";
import {
	choice,
	flag,
	id,
	type Operation,
	type OperationContext,
	OperationError,
	perLocale,
	refuse,
	text,
	without,
} from "./kit";
import type { Field } from "./schema";

const COPY =
	"It's on the live site at once, with no draft: call get_appearance first and keep its themeFile, which import_theme can bring back. Check with the person first.";

const itemId = text("Its ID, to keep or change it.", 40);
const linkTo = (what: string) =>
	text(`${what} A path such as /courses, an #anchor, or an http(s) or mailto address.`, 500);

const libraryFont = (description: string): Field => ({
	...id(`${description} A font's ID, from list_assets. Null takes it off.`),
	nullable: true,
});

const links = (description: string, maxItems: number): Field => ({
	type: "array",
	description: `${description} Every link it should have, in order: ones left out are removed. Send { id } alone to keep one as it is.`,
	maxItems,
	items: {
		type: "object",
		properties: {
			id: itemId,
			label: perLocale("Text, per language.", text("Text.", 60)),
			href: linkTo("Where it goes."),
		},
	},
});

async function appearanceData({ db }: OperationContext) {
	const [theme, site] = await Promise.all([readTheme(db), getSiteInfo(db)]);
	return {
		themeFile: themeFile(without(theme, "head") as Theme),
		// Whether nothing about the template's look was changed.
		asDesigned: isAsDesigned(theme),
		hasHeadCode: !!theme.head.trim(),
		logoUrl: site.logoUrl,
		logoDarkUrl: site.logoDarkUrl,
		faviconUrl: site.faviconUrl,
	};
}

/** The current theme with the input's changes. A language that isn't sent keeps its text. */
function changedTheme(old: Theme, input: Record<string, any>): Theme {
	const sent = { ...input };
	if (input.menu) sent.menu = mergeList(old.menu, input.menu);
	if (input.footer?.columns) {
		const was = old.footer.columns;
		const columns = input.footer.columns.map((c: Record<string, any>) =>
			c.links
				? { ...c, links: mergeList(was.find((o) => o.id === c.id)?.links ?? [], c.links) }
				: c,
		);
		sent.footer = { ...input.footer, columns: mergeList(was, columns) };
	}
	return merge(old, sent);
}

/** A font from the asset library, or null. */
async function findFont({ db }: OperationContext, assetId: string | null) {
	if (!assetId) return null;
	const font = await getAsset(db, assetId);
	if (font?.kind !== "font") throw new OperationError(422, "font_not_found", { id: assetId });
	const { url, name, variable } = toAsset(font);
	return { url, name, variable };
}

/** Puts a theme on the live site. Code for <head> is always the academy's own. */
const publish = (ctx: OperationContext, theme: Theme, { head }: Theme) =>
	ctx.admin("PUT", "/appearance", { theme: { ...theme, head } });

export const APPEARANCE_OPERATIONS: Operation[] = [
	{
		name: "get_appearance",
		title: "Get the appearance",
		description:
			"The academy's look: its theme as a theme file (colors, font, header, footer, menus, custom CSS), the templates and color presets to pick from, and its logo and favicon. Keep themeFile before a change, to go back with import_theme.",
		method: "GET",
		path: "/appearance",
		access: "read",
		permission: "settings.edit",
		input: {},
		run: async (ctx) => ({
			data: {
				...(await appearanceData(ctx)),
				templates: TEMPLATES.map((t) => ({
					id: t.id,
					name: t.name,
					description: t.description,
					look: t.look,
				})),
				presets: PRESETS,
			},
		}),
	},
	{
		name: "update_appearance",
		title: "Change the appearance",
		description: `Changes only the fields you send: colors, font, header, footer, menus or custom CSS. ${COPY} Use apply_theme_template to switch the template, and update_settings for the academy's name. Logos and code for <head> are set in the admin.`,
		method: "PATCH",
		path: "/appearance",
		access: "write",
		permission: "settings.edit",
		destructive: true,
		input: {
			preset: choice(Object.keys(PRESETS), "Colors, from get_appearance."),
			mode: choice(MODES, "Background. auto: follows the visitor's device."),
			radius: choice(RADII, "Corners."),
			font: choice(FONTS, "Font."),
			headingFont: libraryFont("The academy's own font for headings, in place of font."),
			bodyFont: libraryFont("The academy's own font for text, in place of font."),
			tagline: perLocale("Line under the name in the footer.", text("Text.", 120)),
			menu: links("The header menu.", 12),
			header: {
				type: "object",
				description: "The header.",
				properties: {
					layout: choice(HEADER_LAYOUTS, "Layout."),
					sticky: flag("Stays on top while scrolling."),
					search: flag("Shows search."),
					language: flag("Shows the language menu."),
					signIn: flag("Shows Sign in."),
					button: flag("Shows a button."),
					buttonText: perLocale("The button's text.", text("Text.", 40)),
					buttonLink: linkTo("Where the button goes."),
					announcement: flag("Shows a line above the header."),
					announcementText: perLocale("That line's text.", text("Text.", 160)),
					announcementLink: linkTo("Where that line goes."),
				},
			},
			footer: {
				type: "object",
				description: "The footer.",
				properties: {
					layout: choice(FOOTER_LAYOUTS, "Layout."),
					dark: flag("A dark band."),
					social: flag("Shows the social links."),
					language: flag("Shows the language menu."),
					powered: flag("Shows “Powered by”."),
					copyright: perLocale("Copyright line.", text("Text.", 160)),
					socialLinks: {
						type: "object",
						description: "https:// addresses. Empty: not shown.",
						properties: {
							linkedin: text("LinkedIn.", 500),
							x: text("X.", 500),
							youtube: text("YouTube.", 500),
							github: text("GitHub.", 500),
						},
					},
					columns: {
						type: "array",
						description:
							"Every column it should have, in order: ones left out are removed. Send { id } alone to keep one as it is.",
						maxItems: 4,
						items: {
							type: "object",
							properties: {
								id: itemId,
								title: perLocale("Title, per language.", text("Title.", 60)),
								links: links("Its links.", 8),
							},
						},
					},
				},
			},
			css: text("Custom CSS for the learner site. Replaces what's there.", 50_000),
		},
		async run(ctx, { headingFont, bodyFont, ...input }) {
			const old = await readTheme(ctx.db);
			const theme = changedTheme(old, input);
			theme.fonts = {
				heading:
					headingFont === undefined
						? old.fonts.heading
						: await findFont(ctx, headingFont),
				body: bodyFont === undefined ? old.fonts.body : await findFont(ctx, bodyFont),
			};
			const clean = normalizeTheme(theme);
			refuse(
				Object.entries(input).flatMap(([k, v]) => notKept(v, clean[k as keyof Theme], k)),
			);
			await publish(ctx, theme, old);
			return { data: await appearanceData(ctx) };
		},
	},
	{
		name: "apply_theme_template",
		title: "Switch the template",
		description: `Changes the colors, corners, font, and header and footer layout to a template's, and takes off the academy's own fonts. Texts, menus, the logo and pages stay. ${COPY}`,
		method: "POST",
		path: "/appearance/template",
		access: "write",
		permission: "settings.edit",
		destructive: true,
		input: {
			template: choice(
				TEMPLATES.map((t) => t.id),
				"Which one, from get_appearance.",
			),
		},
		required: ["template"],
		async run(ctx, input) {
			await ctx.admin("POST", "/appearance/template", { template: input.template });
			return { data: await appearanceData(ctx) };
		},
	},
	{
		name: "import_theme",
		title: "Import a theme file",
		description: `Replaces the whole theme, menus and custom CSS included, with a theme file: get_appearance's themeFile, or one exported in Settings › Appearance. What the file leaves out goes back to the default. Its code for <head> is skipped, and the academy's stays. ${COPY}`,
		method: "POST",
		path: "/appearance/import",
		access: "write",
		permission: "settings.edit",
		destructive: true,
		input: {
			themeFile: { type: "object", description: "The theme file's JSON.", open: true },
		},
		required: ["themeFile"],
		async run(ctx, input) {
			const clean = readThemeFile(input.themeFile);
			if (!clean) throw new OperationError(422, "not_a_theme_file");
			refuse(notKept(without(input.themeFile.theme, "head"), clean, "theme"));
			const old = await readTheme(ctx.db);
			await publish(ctx, clean, old);
			const now = await appearanceData(ctx);
			return {
				data: {
					...now,
					headCodeSkipped: !!clean.head.trim() && clean.head !== old.head,
					// Fonts the file names that aren't in this academy's asset library.
					fontsSkipped: (["heading", "body"] as const).flatMap((k) =>
						clean.fonts[k] && !now.themeFile.theme.fonts[k]
							? [clean.fonts[k].name]
							: [],
					),
				},
			};
		},
	},
];
