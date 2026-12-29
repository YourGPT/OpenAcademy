/**
 * The academy's look: a template plus the changes made in Settings › Appearance. Shared by the
 * Worker and the browser (no server-only imports). The three built-in templates live here; more
 * come from folders in the repo's themes/ directory (themes/<slug>/theme.json) and from theme
 * files imported in the admin.
 */

export const BASE_TEMPLATES = ["classic", "editorial", "studio"] as const;
export type BaseTemplate = (typeof BASE_TEMPLATES)[number];

export const PRESETS = {
	default: { name: "Default", primary: "#18181B", accent: "#2563EB", onDark: "#60A5FA" },
	forest: { name: "Forest", primary: "#14532D", accent: "#16A34A", onDark: "#4ADE80" },
	sunset: { name: "Sunset", primary: "#9A3412", accent: "#EA580C", onDark: "#FB923C" },
	ocean: { name: "Ocean", primary: "#0C4A6E", accent: "#0284C7", onDark: "#38BDF8" },
	violet: { name: "Violet", primary: "#4C1D95", accent: "#7C3AED", onDark: "#A78BFA" },
} as const;
export type PresetId = keyof typeof PRESETS;

export const MODES = ["light", "warm", "dark", "auto"] as const;
export type Mode = (typeof MODES)[number];
export const RADII = ["sharp", "soft", "round"] as const;
export type Radius = (typeof RADII)[number];
export const FONTS = ["geist", "inter", "serif"] as const;
export type FontId = (typeof FONTS)[number];
export const HEADER_LAYOUTS = ["classic", "centered", "minimal"] as const;
export type HeaderLayout = (typeof HEADER_LAYOUTS)[number];
export const FOOTER_LAYOUTS = ["simple", "columns"] as const;
export type FooterLayout = (typeof FOOTER_LAYOUTS)[number];

/** Text in each language, keyed by locale code. A missing language shows the default language. */
export type Text = Record<string, string>;

export interface MenuItem {
	id: string;
	label: Text;
	href: string;
}

export interface FooterColumn {
	id: string;
	title: Text;
	links: MenuItem[];
}

export interface SocialLinks {
	linkedin: string;
	x: string;
	youtube: string;
	github: string;
}

/** A font from the asset library. */
export interface ThemeFont {
	url: string;
	name: string;
	/** One file has every weight. */
	variable: boolean;
}

export interface Theme {
	/** A built-in template ("classic", "editorial", "studio") or a repo theme's slug. */
	template: string;
	preset: PresetId;
	mode: Mode;
	radius: Radius;
	font: FontId;
	/** The academy's own fonts, in place of `font`. */
	fonts: { heading: ThemeFont | null; body: ThemeFont | null };
	tagline: Text;
	header: {
		layout: HeaderLayout;
		sticky: boolean;
		announcement: boolean;
		search: boolean;
		language: boolean;
		signIn: boolean;
		button: boolean;
		announcementText: Text;
		announcementLink: string;
		buttonText: Text;
		buttonLink: string;
	};
	footer: {
		layout: FooterLayout;
		/** A dark band, as in the Editorial template. */
		dark: boolean;
		social: boolean;
		language: boolean;
		powered: boolean;
		columns: FooterColumn[];
		socialLinks: SocialLinks;
		copyright: Text;
	};
	/** The header menu. */
	menu: MenuItem[];
	/** Custom CSS, added after the theme's own. */
	css: string;
	/** Code for <head>: analytics or verification tags. */
	head: string;
}

/** What a template sets. Switching templates changes only these and keeps everything else. */
export type TemplateLook = Pick<Theme, "preset" | "mode" | "radius" | "font"> & {
	headerLayout: HeaderLayout;
	footerLayout: FooterLayout;
	footerDark: boolean;
};

export interface TemplateInfo {
	id: string;
	name: string;
	description: string;
	/** Which built-in page layout it uses for the home page, header and footer. */
	base: BaseTemplate;
	look: TemplateLook;
	/** Extra colors a repo theme may set; presets cover the built-in ones. */
	colors?: Partial<Record<"primary" | "accent" | "background" | "foreground", string>>;
	/** CSS that ships with a repo theme. */
	css?: string;
	source: "builtin" | "repo";
}

export const BUILTIN_TEMPLATES: TemplateInfo[] = [
	{
		id: "classic",
		name: "Classic",
		description: "Clean product look. Light, neutral, logo on the left, footer in columns.",
		base: "classic",
		look: {
			preset: "default",
			mode: "light",
			radius: "soft",
			font: "geist",
			headerLayout: "classic",
			footerLayout: "columns",
			footerDark: false,
		},
		source: "builtin",
	},
	{
		id: "editorial",
		name: "Editorial",
		description:
			"Warm and calm. Serif headings, centered header, rounded buttons, dark footer.",
		base: "editorial",
		look: {
			preset: "forest",
			mode: "warm",
			radius: "round",
			font: "serif",
			headerLayout: "centered",
			footerLayout: "columns",
			footerDark: true,
		},
		source: "builtin",
	},
	{
		id: "studio",
		name: "Studio",
		description: "Dark and video first. Big player on top, minimal header, one-line footer.",
		base: "studio",
		look: {
			preset: "violet",
			mode: "dark",
			radius: "soft",
			font: "inter",
			headerLayout: "minimal",
			footerLayout: "simple",
			footerDark: false,
		},
		source: "builtin",
	},
];

// Repo themes: themes/<slug>/theme.json. Read at build time, so a fork's own folders show up.
const repoFiles = import.meta.glob<Record<string, unknown>>("../../themes/*/theme.json", {
	eager: true,
	import: "default",
});

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === "string" && (allowed as readonly string[]).includes(value)
		? (value as T)
		: fallback;
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Reads a theme.json from the repo. Returns null when it isn't a theme. */
export function parseRepoTheme(slug: string, raw: unknown): TemplateInfo | null {
	if (!raw || typeof raw !== "object" || !/^[a-z0-9-]{1,40}$/.test(slug)) return null;
	const r = raw as Record<string, unknown>;
	const base = pick(r.base, BASE_TEMPLATES, "classic");
	const from = BUILTIN_TEMPLATES.find((t) => t.id === base)!.look;
	const colors: TemplateInfo["colors"] = {};
	if (r.colors && typeof r.colors === "object") {
		for (const k of ["primary", "accent", "background", "foreground"] as const) {
			const v = (r.colors as Record<string, unknown>)[k];
			if (typeof v === "string" && HEX.test(v)) colors[k] = v;
		}
	}
	return {
		id: slug,
		name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 40) : slug,
		description: typeof r.description === "string" ? r.description.slice(0, 160) : "",
		base,
		look: {
			preset: pick(r.preset, Object.keys(PRESETS) as PresetId[], from.preset),
			mode: pick(r.mode, MODES, from.mode),
			radius: pick(r.radius, RADII, from.radius),
			font: pick(r.font, FONTS, from.font),
			headerLayout: pick(r.headerLayout, HEADER_LAYOUTS, from.headerLayout),
			footerLayout: pick(r.footerLayout, FOOTER_LAYOUTS, from.footerLayout),
			footerDark: typeof r.footerDark === "boolean" ? r.footerDark : from.footerDark,
		},
		colors: Object.keys(colors).length ? colors : undefined,
		css: typeof r.css === "string" ? r.css.slice(0, 20_000) : undefined,
		source: "repo",
	};
}

export const REPO_TEMPLATES: TemplateInfo[] = Object.entries(repoFiles)
	.map(([path, raw]) => parseRepoTheme(path.split("/").at(-2) ?? "", raw))
	.filter((t): t is TemplateInfo => Boolean(t))
	.filter((t) => !BUILTIN_TEMPLATES.some((b) => b.id === t.id));

export const TEMPLATES: TemplateInfo[] = [...BUILTIN_TEMPLATES, ...REPO_TEMPLATES];

export function templateInfo(id: string): TemplateInfo {
	return TEMPLATES.find((t) => t.id === id) ?? BUILTIN_TEMPLATES[0];
}

const uid = () => Math.random().toString(36).slice(2, 10);

const link = (en: string, href: string, more: Text = {}): MenuItem => ({
	id: uid(),
	label: { en, ...more },
	href,
});

export function defaultTheme(template = "classic"): Theme {
	const info = templateInfo(template);
	const theme: Theme = {
		template: info.id,
		preset: "default",
		mode: "light",
		radius: "soft",
		font: "geist",
		fonts: { heading: null, body: null },
		tagline: {},
		header: {
			layout: "classic",
			sticky: true,
			announcement: false,
			search: true,
			language: true,
			signIn: true,
			button: false,
			announcementText: {},
			announcementLink: "",
			buttonText: {},
			buttonLink: "",
		},
		footer: {
			layout: "columns",
			dark: false,
			social: false,
			language: true,
			powered: true,
			columns: [
				{
					id: uid(),
					title: { en: "Learn", es: "Aprende", hi: "सीखें", he: "למידה" },
					links: [
						link("Courses", "/courses", {
							es: "Cursos",
							hi: "कोर्स",
							he: "קורסים",
						}),
						link("Certificates", "/my-learning", {
							es: "Certificados",
							hi: "प्रमाणपत्र",
							he: "תעודות",
						}),
						link("Before your call", "/before-your-call", {
							es: "Antes de tu llamada",
							hi: "आपकी कॉल से पहले",
							he: "לפני השיחה",
						}),
					],
				},
			],
			socialLinks: { linkedin: "", x: "", youtube: "", github: "" },
			copyright: {},
		},
		menu: [
			link("Courses", "/courses", { es: "Cursos", hi: "कोर्स", he: "קורסים" }),
			link("Learning paths", "/#paths", {
				es: "Rutas de aprendizaje",
				hi: "लर्निंग पाथ",
				he: "מסלולי למידה",
			}),
			link("Before your call", "/before-your-call", {
				es: "Antes de tu llamada",
				hi: "आपकी कॉल से पहले",
				he: "לפני השיחה",
			}),
		],
		css: "",
		head: "",
	};
	return applyTemplate(theme, info.id);
}

/** Switches the template: changes its look and keeps the logo, texts, menus and pages. */
export function applyTemplate(theme: Theme, template: string): Theme {
	const info = templateInfo(template);
	const l = info.look;
	return {
		...theme,
		template: info.id,
		preset: l.preset,
		mode: l.mode,
		radius: l.radius,
		font: l.font,
		fonts: { heading: null, body: null },
		header: { ...theme.header, layout: l.headerLayout },
		footer: { ...theme.footer, layout: l.footerLayout, dark: l.footerDark },
	};
}

/** Whether the theme still looks as its template was designed. */
export function isAsDesigned(theme: Theme): boolean {
	const l = templateInfo(theme.template).look;
	return (
		theme.preset === l.preset &&
		theme.mode === l.mode &&
		theme.radius === l.radius &&
		theme.font === l.font &&
		!theme.fonts.heading &&
		!theme.fonts.body &&
		theme.header.layout === l.headerLayout &&
		theme.footer.layout === l.footerLayout &&
		theme.footer.dark === l.footerDark
	);
}

function text(value: unknown, max = 300): Text {
	const out: Text = {};
	if (!value || typeof value !== "object") return out;
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (/^[a-z]{2}(-[A-Z]{2})?$/.test(k) && typeof v === "string" && v.trim())
			out[k] = v.slice(0, max);
	}
	return out;
}

/** Links can go to the academy's own pages, anchors, or http(s) and mailto addresses. */
export function safeHref(value: unknown): string {
	if (typeof value !== "string") return "";
	const v = value.trim().slice(0, 500);
	if (!v) return "";
	if (v.startsWith("/") && !v.startsWith("//")) return v;
	if (v.startsWith("#")) return v;
	if (/^https?:\/\//i.test(v) || /^mailto:/i.test(v)) return v;
	return "";
}

function menu(value: unknown, max = 12): MenuItem[] {
	if (!Array.isArray(value)) return [];
	return value
		.slice(0, max)
		.map((m) => {
			const r = (m ?? {}) as Record<string, unknown>;
			return {
				id: typeof r.id === "string" && r.id ? r.id.slice(0, 40) : uid(),
				label: text(r.label, 60),
				href: safeHref(r.href),
			};
		})
		.filter((m) => Object.keys(m.label).length && m.href);
}

function uploadedFont(value: unknown): ThemeFont | null {
	const r = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	// It goes into the page's CSS, so nothing but a library file's address.
	if (
		typeof r.url !== "string" ||
		!/^\/files\/assets\/[0-9a-f-]{36}\/[\w.-]+(\?v=\w+)?$/.test(r.url)
	)
		return null;
	return {
		url: r.url,
		name: typeof r.name === "string" ? r.name.slice(0, 120) : "",
		variable: r.variable === true,
	};
}

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

/**
 * Whether this is a theme at all: an object with at least one of a theme's own keys. Anything else
 * would come out of normalizeTheme() as the defaults, and replace the academy's design with them.
 */
export const isTheme = (raw: unknown): raw is Record<string, unknown> =>
	!!raw &&
	typeof raw === "object" &&
	Object.keys(defaultTheme()).some((key) => Object.hasOwn(raw, key));

/** Fills in and cleans a stored or imported theme. Unknown values fall back to the defaults. */
export function normalizeTheme(raw: unknown, fallbackTemplate = "classic"): Theme {
	const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const template =
		typeof r.template === "string" && TEMPLATES.some((t) => t.id === r.template)
			? r.template
			: fallbackTemplate;
	const base = defaultTheme(template);
	if (!raw || typeof raw !== "object") return base;
	const h = (r.header && typeof r.header === "object" ? r.header : {}) as Record<string, unknown>;
	const f = (r.footer && typeof r.footer === "object" ? r.footer : {}) as Record<string, unknown>;
	const fonts = (r.fonts && typeof r.fonts === "object" ? r.fonts : {}) as Record<
		string,
		unknown
	>;
	const social = (
		f.socialLinks && typeof f.socialLinks === "object" ? f.socialLinks : {}
	) as Record<string, unknown>;
	const socialUrl = (v: unknown) => {
		const s = safeHref(v);
		return /^https:\/\//i.test(s) ? s : "";
	};
	return {
		template,
		preset: pick(r.preset, Object.keys(PRESETS) as PresetId[], base.preset),
		mode: pick(r.mode, MODES, base.mode),
		radius: pick(r.radius, RADII, base.radius),
		font: pick(r.font, FONTS, base.font),
		fonts: { heading: uploadedFont(fonts.heading), body: uploadedFont(fonts.body) },
		tagline: text(r.tagline, 120),
		header: {
			layout: pick(h.layout, HEADER_LAYOUTS, base.header.layout),
			sticky: bool(h.sticky, base.header.sticky),
			announcement: bool(h.announcement, base.header.announcement),
			search: bool(h.search, base.header.search),
			language: bool(h.language, base.header.language),
			signIn: bool(h.signIn, base.header.signIn),
			button: bool(h.button, base.header.button),
			announcementText: text(h.announcementText, 160),
			announcementLink: safeHref(h.announcementLink),
			buttonText: text(h.buttonText, 40),
			buttonLink: safeHref(h.buttonLink),
		},
		footer: {
			layout: pick(f.layout, FOOTER_LAYOUTS, base.footer.layout),
			dark: bool(f.dark, base.footer.dark),
			social: bool(f.social, base.footer.social),
			language: bool(f.language, base.footer.language),
			powered: bool(f.powered, base.footer.powered),
			columns: Array.isArray(f.columns)
				? f.columns.slice(0, 4).map((c) => {
						const col = (c ?? {}) as Record<string, unknown>;
						return {
							id: typeof col.id === "string" && col.id ? col.id.slice(0, 40) : uid(),
							title: text(col.title, 60),
							links: menu(col.links, 8),
						};
					})
				: base.footer.columns,
			socialLinks: {
				linkedin: socialUrl(social.linkedin),
				x: socialUrl(social.x),
				youtube: socialUrl(social.youtube),
				github: socialUrl(social.github),
			},
			copyright: text(f.copyright, 160),
		},
		menu: Array.isArray(r.menu) ? menu(r.menu) : base.menu,
		css: typeof r.css === "string" ? r.css.slice(0, 50_000) : "",
		head: typeof r.head === "string" ? r.head.slice(0, 20_000) : "",
	};
}

/** The page address a link opens ("webinar" for /webinar, /es/webinar?x=1 or /webinar#faq). */
export function linkedPage(href: string): string | null {
	return href.match(/^\/(?:[a-z]{2}\/)?([a-z0-9-]+)\/?(?=[?#]|$)/)?.[1] ?? null;
}

/** Where the header and footer link to these page addresses, by the text learners see. */
export function linksToPages(theme: Theme, slugs: string[], locale: string): string[] {
	const hit = (href: string) => slugs.includes(linkedPage(href) ?? "");
	const named = (place: string, label: Text) => `${place}: ${pickText(label, locale)}`;
	return [
		...theme.menu.filter((m) => hit(m.href)).map((m) => named("Header menu", m.label)),
		...(hit(theme.header.buttonLink) ? [named("Header button", theme.header.buttonText)] : []),
		...(hit(theme.header.announcementLink)
			? [named("Announcement", theme.header.announcementText)]
			: []),
		...theme.footer.columns.flatMap((c) =>
			c.links.filter((m) => hit(m.href)).map((m) => named("Footer", m.label)),
		),
	];
}

/** Points links at `slugs` to the page's new address or, with `to` null, takes them out. */
export function relinkPages(theme: Theme, slugs: string[], to: string | null): Theme {
	const hit = (href: string) => slugs.includes(linkedPage(href) ?? "");
	const relink = (href: string) =>
		!hit(href)
			? href
			: to
				? href.replace(/^(\/(?:[a-z]{2}\/)?)[a-z0-9-]+/, (_, prefix) => `${prefix}${to}`)
				: "";
	const items = (list: MenuItem[]) =>
		list.map((m) => ({ ...m, href: relink(m.href) })).filter((m) => m.href);
	const { header, footer } = theme;
	const buttonLink = relink(header.buttonLink);
	return {
		...theme,
		menu: items(theme.menu),
		header: {
			...header,
			buttonLink,
			// A button that lost its page would go nowhere.
			button: header.button && (Boolean(buttonLink) || !header.buttonLink),
			announcementLink: relink(header.announcementLink),
		},
		footer: {
			...footer,
			columns: footer.columns.map((c) => ({ ...c, links: items(c.links) })),
		},
	};
}

/** The text for `locale`, else the default language's, else English, else any. */
export function pickText(t: Text | undefined, locale: string, defaultLocale = "en"): string {
	if (!t) return "";
	return t[locale] || t[defaultLocale] || t.en || Object.values(t)[0] || "";
}

/**
 * CSS that stays CSS inside a <style> element, whatever it holds: `<` becomes its CSS escape, which
 * means the same in strings and addresses. One before a space, `=` or a number stays, for
 * `@media (width < 40rem)`: it can't start a tag. Nothing is removed, so no new `<…` can form.
 */
export function safeCss(css: string): string {
	return css.replace(/<(?![\s=\d.])/g, "\\3c ");
}

const DARK_ZINC = {
	50: "#18181B",
	100: "#27272A",
	200: "#3F3F46",
	300: "#52525B",
	400: "#71717A",
	500: "#A1A1AA",
	600: "#A1A1AA",
	700: "#D4D4D8",
	800: "#E4E4E7",
	900: "#F4F4F5",
	950: "#FAFAFA",
};
const WARM_ZINC = {
	50: "#F5F0E8",
	100: "#EFE9DF",
	200: "#E7E5E4",
	300: "#D6D3D1",
	400: "#A8A29E",
	500: "#78716C",
	600: "#57534E",
	700: "#44403C",
	800: "#292524",
	900: "#1C1917",
	950: "#0C0A09",
};

function zinc(map: Record<number, string>): string {
	return Object.entries(map)
		.map(([k, v]) => `--color-zinc-${k}:${v};`)
		.join("");
}

function modeVars(mode: "light" | "warm" | "dark", theme: Theme, info: TemplateInfo): string {
	const p = PRESETS[theme.preset];
	const primary = info.colors?.primary ?? p.primary;
	const accent = info.colors?.accent ?? p.accent;
	if (mode === "dark") {
		return [
			"--background:#09090B;--foreground:#FAFAFA;--card:#18181B;--card-foreground:#FAFAFA;",
			"--popover:#18181B;--popover-foreground:#FAFAFA;--secondary:#27272A;--secondary-foreground:#FAFAFA;",
			"--muted:#27272A;--muted-foreground:#A1A1AA;--accent:#27272A;--accent-foreground:#FAFAFA;",
			"--border:#27272A;--input:#3F3F46;",
			`--primary:${accent};--primary-foreground:#FFFFFF;--ring:${p.onDark};--link:${p.onDark};`,
			"--success-soft:#052E16;--success-line:#14532D;--success:#4ADE80;",
			"--warning-soft:#2A1B06;--warning-line:#78350F;--warning-ink:#FCD34D;",
			"--info-soft:#0B1A3A;--info-line:#1E3A8A;--info:#93C5FD;--info-ink:#BFDBFE;",
			"--color-white:#18181B;--color-blue-50:#0B1A3A;--color-blue-100:#172554;",
			zinc(DARK_ZINC),
			"color-scheme:dark;",
		].join("");
	}
	if (mode === "warm") {
		return [
			`--background:${info.colors?.background ?? "#FAF7F2"};--foreground:${info.colors?.foreground ?? "#1C1917"};`,
			"--card:#FFFFFF;--card-foreground:#1C1917;--popover:#FFFFFF;--popover-foreground:#1C1917;",
			"--secondary:#F5F0E8;--secondary-foreground:#1C1917;--muted:#F5F0E8;--muted-foreground:#78716C;",
			"--accent:#F5F0E8;--accent-foreground:#1C1917;--border:#E7E5E4;--input:#E7E5E4;",
			`--primary:${primary};--primary-foreground:#FFFFFF;--ring:${primary};--link:${accent};`,
			zinc(WARM_ZINC),
		].join("");
	}
	return [
		info.colors?.background ? `--background:${info.colors.background};` : "",
		info.colors?.foreground ? `--foreground:${info.colors.foreground};` : "",
		`--primary:${primary};--primary-foreground:#FFFFFF;--ring:${primary};--link:${accent};`,
	].join("");
}

const RADIUS: Record<Radius, string> = { sharp: "0.25rem", soft: "0.5rem", round: "0.875rem" };
const BUTTON_RADIUS: Record<Radius, string> = { sharp: "0.25rem", soft: "0.5rem", round: "999px" };
export const FONT_STACKS: Record<FontId, { body: string; head: string }> = {
	geist: {
		body: `"Geist Variable", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", ui-sans-serif, system-ui, sans-serif`,
		head: `"Geist Variable", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", ui-sans-serif, system-ui, sans-serif`,
	},
	inter: {
		body: `"Inter Variable", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", ui-sans-serif, system-ui, sans-serif`,
		head: `"Inter Variable", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", ui-sans-serif, system-ui, sans-serif`,
	},
	serif: {
		body: `"Geist Variable", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", ui-sans-serif, system-ui, sans-serif`,
		head: `"Instrument Serif", "Noto Sans Devanagari Variable", "Noto Sans Hebrew Variable", Georgia, serif`,
	},
};

/**
 * The fonts a theme uses. The academy's own come first and the built-in ones stay behind them, for
 * scripts they don't have, such as Hindi or Hebrew.
 */
function fontStacks({ font, fonts }: Theme): { body: string; head: string } {
	const own = (name: string, stack: string) => `"${name}", ${stack}`;
	const { body, head } = FONT_STACKS[font];
	const bodyStack = fonts.body ? own("Academy Body", body) : body;
	// Where headings share the text's font, they share the uploaded one too.
	const headStack = fonts.heading ? head : head === body ? bodyStack : head;
	return { body: bodyStack, head: fonts.heading ? own("Academy Heading", headStack) : headStack };
}

/** Loads the academy's own fonts. The text shows in a built-in font until they arrive. */
function fontFaces({ fonts }: Theme): string {
	const face = (name: string, font: ThemeFont | null, everyWeight: boolean) =>
		font
			? `@font-face{font-family:"${name}";src:url("${font.url}");font-display:swap;font-weight:${everyWeight ? "100 900" : "400"}}`
			: "";
	return (
		// A heading font with one weight is used as it is, not made bolder.
		face("Academy Heading", fonts.heading, true) +
		face("Academy Body", fonts.body, fonts.body?.variable === true)
	);
}

/** Whether the page is dark (for "auto" it depends on the visitor, so it isn't). */
export function isDark(theme: Theme): boolean {
	return theme.mode === "dark";
}

/**
 * The CSS that turns the site into the theme: shadcn color variables, Tailwind's zinc scale (so
 * the pages' neutrals follow light, warm or dark), radius and fonts. Custom CSS goes after it.
 */
export function themeCss(theme: Theme): string {
	const info = templateInfo(theme.template);
	const fonts = fontStacks(theme);
	const common = `--radius:${RADIUS[theme.radius]};--button-radius:${BUTTON_RADIUS[theme.radius]};--font-body:${fonts.body};--font-heading:${fonts.head};`;
	const light = theme.mode === "auto" ? "light" : theme.mode;
	// :root:root outranks the stylesheet's own :root, whichever loads last.
	let css = `${fontFaces(theme)}:root:root{${common}${modeVars(light, theme, info)}}`;
	if (theme.mode === "auto") {
		css += `@media (prefers-color-scheme: dark){:root:root{${modeVars("dark", theme, info)}}}`;
	}
	css += "body{font-family:var(--font-body)}";
	if (theme.fonts.heading) {
		css +=
			"main :is(h1,h2),footer [data-brand],[data-heading]{font-family:var(--font-heading)!important}";
	} else if (theme.font === "serif") {
		css +=
			"main :is(h1,h2),footer [data-brand],[data-heading]{font-family:var(--font-heading)!important;font-weight:400!important;letter-spacing:-0.01em!important}";
	} else if (theme.font === "inter") {
		css += "main :is(h1,h2){font-family:var(--font-heading)}";
	}
	if (info.css) css += safeCss(info.css);
	return css;
}

/**
 * The theme's variables for a sandboxed code component: --primary, --link (the accent),
 * --background, --foreground, --muted-foreground, --border, --radius, --radius-lg and the fonts.
 */
export function frameVars(theme: Theme): string {
	const info = templateInfo(theme.template);
	const fonts = fontStacks(theme);
	const common = `--radius:${RADIUS[theme.radius]};--radius-lg:${RADIUS[theme.radius]};--button-radius:${BUTTON_RADIUS[theme.radius]};--font-body:${fonts.body};--font-heading:${fonts.head};--background:#FFFFFF;--foreground:#09090B;--muted-foreground:#71717A;--border:#E4E4E7;`;
	const light = theme.mode === "auto" ? "light" : theme.mode;
	let css = `${fontFaces(theme)}:root{${common}${modeVars(light, theme, info)}}`;
	if (theme.mode === "auto")
		css += `@media (prefers-color-scheme: dark){:root{${modeVars("dark", theme, info)}}}`;
	return css;
}

/** A theme file: what Export downloads and Import reads. */
export interface ThemeFile {
	format: "yourgpt-academy-theme";
	version: 1;
	exportedAt: string;
	theme: Theme;
}

export function themeFile(theme: Theme): ThemeFile {
	return {
		format: "yourgpt-academy-theme",
		version: 1,
		exportedAt: new Date().toISOString(),
		theme,
	};
}

/** Reads an imported theme file. Returns null when it isn't one. */
export function readThemeFile(raw: unknown): Theme | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (r.format !== "yourgpt-academy-theme" || !isTheme(r.theme)) return null;
	return normalizeTheme(r.theme);
}
