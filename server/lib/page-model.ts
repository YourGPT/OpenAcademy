/**
 * Pages built from sections. Shared by the Worker and the browser (no server-only imports).
 *
 * A page is a list of sections. Each section has a type, a style, who sees it, values that are
 * the same in every language (`data`: links, images, picked courses) and text per language
 * (`text.en`, `text.es`…). A language with no text for a section shows the default language's.
 * Built-in pages have slugs starting with "@" and a locked block for their own content.
 */
import { pickText, safeHref, type Text } from "./theme";

export type FieldType =
	| "text"
	| "longtext"
	| "link"
	| "image"
	| "list"
	| "faq"
	| "stats"
	| "columns"
	| "buttons"
	| "course"
	| "courses"
	| "lesson"
	| "select"
	| "number"
	| "date"
	| "bool"
	| "color"
	| "html"
	| "url";

export interface FieldDef {
	key: string;
	label: string;
	type: FieldType;
	/** Written per language. Otherwise the same in every language. */
	perLanguage: boolean;
	required?: boolean;
	placeholder?: string;
	help?: string;
	options?: { value: string; label: string }[];
}

export type SectionGroup = "Basic" | "Academy" | "Marketing" | "Advanced" | "Built in";

export interface SectionTypeDef {
	type: string;
	name: string;
	description: string;
	group: SectionGroup;
	fields: FieldDef[];
	/** Only roles that may edit code components may add or change it. */
	codeOnly?: boolean;
	/** Built-in blocks can be hidden but not removed or duplicated. */
	locked?: boolean;
	defaultStyle?: Partial<SectionStyle>;
}

const T = (key: string, label: string, extra: Partial<FieldDef> = {}): FieldDef => ({
	key,
	label,
	type: "text",
	perLanguage: true,
	...extra,
});
const LONG = (key: string, label: string, extra: Partial<FieldDef> = {}): FieldDef =>
	T(key, label, { type: "longtext", ...extra });
const LINK = (key: string, label: string): FieldDef => ({
	key,
	label,
	type: "link",
	perLanguage: false,
	placeholder: "/courses or https://…",
});

export const SECTION_TYPES: SectionTypeDef[] = [
	{
		type: "text",
		name: "Text",
		description: "Heading, paragraph, list",
		group: "Basic",
		fields: [
			T("heading", "Heading"),
			LONG("body", "Text"),
			T("list", "List", { type: "list" }),
		],
	},
	{
		type: "image",
		name: "Image",
		description: "With caption",
		group: "Basic",
		fields: [
			{ key: "image", label: "Image", type: "image", perLanguage: false, required: true },
			T("alt", "Describe the image", {
				help: "Read aloud by screen readers. Empty: the description in Assets.",
			}),
			T("caption", "Caption"),
		],
	},
	{
		type: "video",
		name: "Video",
		description: "From your courses",
		group: "Basic",
		fields: [
			T("heading", "Title"),
			{ key: "lessonId", label: "Video", type: "lesson", perLanguage: false, required: true },
		],
	},
	{
		type: "buttons",
		name: "Buttons",
		description: "One or two links",
		group: "Basic",
		fields: [T("buttons", "Buttons", { type: "buttons" })],
	},
	{
		type: "columns",
		name: "Columns",
		description: "2 to 4, side by side",
		group: "Basic",
		fields: [T("heading", "Heading"), T("columns", "Columns", { type: "columns" })],
	},
	{
		type: "quote",
		name: "Quote",
		description: "Pull quote",
		group: "Basic",
		fields: [LONG("quote", "Quote"), T("author", "Who said it"), T("role", "Their role")],
		defaultStyle: { align: "center" },
	},
	{
		type: "courses",
		name: "Course list",
		description: "Pick courses to show",
		group: "Academy",
		fields: [
			T("heading", "Heading"),
			{
				key: "courseIds",
				label: "Courses",
				type: "courses",
				perLanguage: false,
				help: "None picked shows every public course.",
			},
		],
	},
	{
		type: "paths",
		name: "Learning paths",
		description: "By role",
		group: "Academy",
		fields: [T("heading", "Heading"), T("text", "Text")],
	},
	{
		type: "tutor",
		name: "Tutor chat",
		description: "Your chatbot, inline",
		group: "Academy",
		fields: [T("heading", "Heading"), T("starters", "Starter questions", { type: "list" })],
	},
	{
		type: "cert",
		name: "Certificate showcase",
		description: "How to get certified",
		group: "Academy",
		fields: [
			T("heading", "Heading"),
			LONG("text", "Text"),
			{ key: "courseId", label: "Course", type: "course", perLanguage: false },
		],
	},
	{
		type: "hero",
		name: "Hero",
		description: "Big heading and button",
		group: "Marketing",
		fields: [
			T("kicker", "Small heading"),
			T("heading", "Heading", { required: true }),
			LONG("text", "Text"),
			T("buttonText", "Button text"),
			LINK("buttonLink", "Button link"),
			{ key: "image", label: "Image", type: "image", perLanguage: false },
		],
		defaultStyle: { bg: "soft", spacing: "l", align: "center" },
	},
	{
		type: "faq",
		name: "FAQ",
		description: "Questions that open",
		group: "Marketing",
		fields: [T("heading", "Heading"), T("items", "Questions", { type: "faq" })],
	},
	{
		type: "stats",
		name: "Numbers",
		description: "3 or 4 figures",
		group: "Marketing",
		fields: [T("heading", "Heading"), T("items", "Figures", { type: "stats" })],
		defaultStyle: { align: "center" },
	},
	{
		type: "cta",
		name: "Call to action",
		description: "Band with a button",
		group: "Marketing",
		fields: [
			T("heading", "Heading", { required: true }),
			T("text", "Text"),
			T("buttonText", "Button text"),
			LINK("buttonLink", "Button link"),
		],
		defaultStyle: { bg: "dark", align: "center" },
	},
	{
		type: "html",
		name: "Custom HTML",
		description: "Admins only, sandboxed",
		group: "Advanced",
		codeOnly: true,
		fields: [
			{
				key: "html",
				label: "HTML and CSS",
				type: "html",
				perLanguage: true,
				help: "Runs in a sandbox: it can't read learner data, sessions or the admin.",
			},
		],
	},
	{
		type: "embed",
		name: "Embed",
		description: "A form, map or calendar by URL",
		group: "Advanced",
		fields: [
			T("title", "Title", { help: "Read by screen readers." }),
			{
				key: "url",
				label: "Address",
				type: "url",
				perLanguage: false,
				required: true,
				placeholder: "https://…",
			},
			{
				key: "height",
				label: "Height in pixels",
				type: "number",
				perLanguage: false,
				placeholder: "480",
			},
		],
	},
	// Built-in blocks of the academy's own pages.
	{
		type: "home.hero",
		name: "Hero",
		description: "Your template's hero",
		group: "Built in",
		locked: true,
		fields: [
			T("kicker", "Small heading"),
			T("heading", "Heading", { help: "Empty shows the built-in wording, translated." }),
			LONG("text", "Text"),
		],
	},
	{
		type: "home.paths",
		name: "Learning paths",
		description: "Support, Sales, Operations",
		group: "Built in",
		locked: true,
		fields: [T("heading", "Heading"), T("text", "Text")],
	},
	{
		type: "home.courses",
		name: "All courses",
		description: "Every public course",
		group: "Built in",
		locked: true,
		fields: [T("heading", "Heading"), T("text", "Text")],
	},
	{
		type: "home.cta",
		name: "Call to action",
		description: "A band at the end",
		group: "Built in",
		locked: true,
		fields: [
			T("heading", "Heading"),
			T("text", "Text"),
			T("buttonText", "Button text"),
			LINK("buttonLink", "Button link"),
		],
	},
	{
		type: "builtin",
		name: "Page content",
		description: "The page's own content",
		group: "Built in",
		locked: true,
		fields: [],
	},
	{
		type: "component",
		name: "Component",
		description: "From your library",
		group: "Basic",
		fields: [],
	},
];

export function sectionType(type: string): SectionTypeDef | undefined {
	return SECTION_TYPES.find((t) => t.type === type);
}

export interface SectionStyle {
	bg: "none" | "soft" | "accent" | "dark";
	width: "normal" | "wide" | "full";
	spacing: "s" | "m" | "l";
	align: "left" | "center";
}

export interface SectionShow {
	desktop: boolean;
	phone: boolean;
	signedIn: boolean;
}

export interface SectionDoc {
	id: string;
	type: string;
	/** type "component": the component it shows. */
	componentId?: string;
	hidden?: boolean;
	style: SectionStyle;
	show: SectionShow;
	data: Record<string, unknown>;
	text: Record<string, Record<string, unknown>>;
}

export interface PageDoc {
	title: Text;
	description: Text;
	sections: SectionDoc[];
	/** In a live page's draft: the new address, which takes over at the next publish. */
	slug?: string;
}

export const DEFAULT_STYLE: SectionStyle = {
	bg: "none",
	width: "normal",
	spacing: "m",
	align: "left",
};
export const DEFAULT_SHOW: SectionShow = { desktop: true, phone: true, signedIn: false };

export const sectionId = () => `s${Math.random().toString(36).slice(2, 9)}`;

export function newSection(
	type: string,
	opts: { text?: Record<string, unknown>; data?: Record<string, unknown>; locale?: string } = {},
): SectionDoc {
	const def = sectionType(type);
	return {
		id: sectionId(),
		type,
		style: { ...DEFAULT_STYLE, ...(def?.defaultStyle ?? {}) },
		show: { ...DEFAULT_SHOW },
		data: opts.data ?? {},
		text: opts.text ? { [opts.locale ?? "en"]: opts.text } : {},
	};
}

/** A code component's fields; editors fill them in like a section's. */
export interface ComponentField {
	key: string;
	label: string;
	type: "text" | "longtext" | "image" | "link" | "date" | "number" | "bool" | "course" | "color";
	perLanguage: boolean;
	required: boolean;
}

export const COMPONENT_FIELD_TYPES: ComponentField["type"][] = [
	"text",
	"longtext",
	"image",
	"link",
	"date",
	"number",
	"bool",
	"course",
	"color",
];

/** The fields a section shows in its settings, for a component: its own. */
export function fieldsFor(
	section: Pick<SectionDoc, "type">,
	component?: { kind: string; fields?: ComponentField[] | null } | null,
): FieldDef[] {
	if (section.type === "component") {
		if (component?.kind !== "code") return [];
		return (component.fields ?? []).map((f) => ({
			key: f.key,
			label: f.label,
			type: f.type === "course" ? "course" : f.type === "bool" ? "bool" : f.type,
			perLanguage: f.perLanguage,
			required: f.required,
		}));
	}
	return sectionType(section.type)?.fields ?? [];
}

function isEmpty(v: unknown): boolean {
	if (v == null) return true;
	if (typeof v === "string") return !v.trim();
	if (Array.isArray(v)) return v.length === 0;
	return false;
}

/** Whether `locale` is missing text the default language has (the builder marks it with a dot). */
export function missingText(
	section: SectionDoc,
	locale: string,
	defaultLocale: string,
	fields: FieldDef[],
): boolean {
	if (locale === defaultLocale) return false;
	const def = section.text[defaultLocale] ?? {};
	const mine = section.text[locale] ?? {};
	return fields.some((f) => f.perLanguage && !isEmpty(def[f.key]) && isEmpty(mine[f.key]));
}

/** A section as learners see it in one language: text merged, with the default language filling gaps. */
export interface ResolvedSection {
	id: string;
	type: string;
	componentId?: string;
	style: SectionStyle;
	show: SectionShow;
	values: Record<string, unknown>;
	/** Some text shows in the default language. */
	fallback: boolean;
}

export function resolveSection(
	section: SectionDoc,
	locale: string,
	defaultLocale: string,
	fields: FieldDef[],
): ResolvedSection {
	const def = section.text[defaultLocale] ?? section.text.en ?? {};
	const mine = section.text[locale] ?? {};
	const values: Record<string, unknown> = { ...section.data };
	let fallback = false;
	const keys = new Set([...Object.keys(def), ...Object.keys(mine), ...fields.map((f) => f.key)]);
	for (const key of keys) {
		const field = fields.find((f) => f.key === key);
		if (field && !field.perLanguage) continue;
		if (!isEmpty(mine[key])) values[key] = mine[key];
		else if (!isEmpty(def[key])) {
			values[key] = def[key];
			if (locale !== defaultLocale) fallback = true;
		}
	}
	return {
		id: section.id,
		type: section.type,
		componentId: section.componentId,
		style: section.style,
		show: section.show,
		values,
		fallback,
	};
}

export function pageTitle(doc: PageDoc, locale: string, defaultLocale: string): string {
	return pickText(doc.title, locale, defaultLocale);
}

// ---------------------------------------------------------------------------
// Cleaning what the builder sends
// ---------------------------------------------------------------------------

export const STYLE_KEYS = {
	bg: ["none", "soft", "accent", "dark"],
	width: ["normal", "wide", "full"],
	spacing: ["s", "m", "l"],
	align: ["left", "center"],
} as const;

function cleanValue(type: FieldType | undefined, v: unknown): unknown {
	const str = (x: unknown, max: number) => (typeof x === "string" ? x.slice(0, max) : "");
	switch (type) {
		case "link":
			return safeHref(v);
		case "url": {
			const s = str(v, 1000).trim();
			return /^https:\/\//i.test(s) ? s : "";
		}
		case "number":
			return typeof v === "number" && Number.isFinite(v)
				? v
				: typeof v === "string" && v.trim() && Number.isFinite(Number(v))
					? Number(v)
					: null;
		case "bool":
			return v === true;
		case "courses":
			return Array.isArray(v)
				? v.filter((x): x is string => typeof x === "string").slice(0, 24)
				: [];
		case "list":
			return Array.isArray(v) ? v.map((x) => str(x, 300)).slice(0, 30) : [];
		case "faq":
			return Array.isArray(v)
				? v.slice(0, 40).map((x) => {
						const r = (x ?? {}) as Record<string, unknown>;
						return { q: str(r.q, 300), a: str(r.a, 4000) };
					})
				: [];
		case "stats":
			return Array.isArray(v)
				? v.slice(0, 6).map((x) => {
						const r = (x ?? {}) as Record<string, unknown>;
						return { value: str(r.value, 30), label: str(r.label, 120) };
					})
				: [];
		case "columns":
			return Array.isArray(v)
				? v.slice(0, 4).map((x) => {
						const r = (x ?? {}) as Record<string, unknown>;
						return { heading: str(r.heading, 200), text: str(r.text, 2000) };
					})
				: [];
		case "buttons":
			return Array.isArray(v)
				? v.slice(0, 2).map((x) => {
						const r = (x ?? {}) as Record<string, unknown>;
						return {
							text: str(r.text, 60),
							link: safeHref(r.link),
							primary: r.primary !== false,
						};
					})
				: [];
		case "html":
			return str(v, 50_000);
		case "longtext":
			return str(v, 8000);
		case "color": {
			const s = str(v, 20);
			return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : "";
		}
		default:
			return str(v, 2000);
	}
}

function cleanRecord(raw: unknown, fields: FieldDef[] | null): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/.test(k)) continue;
		const field = fields?.find((f) => f.key === k);
		if (fields && !field) continue;
		out[k] = cleanValue(field?.type, v);
	}
	return out;
}

/**
 * Cleans one section from the builder. `componentFields` gives a code component's fields;
 * `allowCode` is false for roles that may not write custom HTML.
 */
export function cleanSection(
	raw: unknown,
	opts: {
		locales: string[];
		componentFields?: (componentId: string) => FieldDef[] | null;
		allowCode: boolean;
		/** The page as saved. A role that may not write code keeps its custom HTML unchanged. */
		existing?: SectionDoc[];
	},
): SectionDoc | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const type = typeof r.type === "string" ? r.type : "";
	const def = sectionType(type);
	if (!def) return null;
	if (def.codeOnly && !opts.allowCode) {
		const kept = opts.existing?.find((s) => s.id === r.id && s.type === type);
		return kept ? { ...kept, hidden: r.hidden === true ? true : undefined } : null;
	}
	const componentId =
		type === "component" && typeof r.componentId === "string" ? r.componentId : undefined;
	if (type === "component" && !componentId) return null;
	const fields =
		type === "component"
			? (opts.componentFields?.(componentId!) ?? [])
			: def.fields.length
				? def.fields
				: [];
	const style = { ...DEFAULT_STYLE };
	const rs = (r.style ?? {}) as Record<string, unknown>;
	for (const [k, allowed] of Object.entries(STYLE_KEYS)) {
		const v = rs[k];
		if (typeof v === "string" && (allowed as readonly string[]).includes(v))
			(style as Record<string, string>)[k] = v;
	}
	const rv = (r.show ?? {}) as Record<string, unknown>;
	const show: SectionShow = {
		desktop: rv.desktop !== false,
		phone: rv.phone !== false,
		signedIn: rv.signedIn === true,
	};
	const dataFields = fields.filter((f) => !f.perLanguage);
	const textFields = fields.filter((f) => f.perLanguage);
	const text: SectionDoc["text"] = {};
	const rt = (r.text ?? {}) as Record<string, unknown>;
	for (const locale of opts.locales) {
		const cleaned = cleanRecord(rt[locale], textFields);
		if (Object.keys(cleaned).length) text[locale] = cleaned;
	}
	return {
		id: typeof r.id === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(r.id) ? r.id : sectionId(),
		type,
		...(componentId ? { componentId } : {}),
		...(r.hidden === true ? { hidden: true } : {}),
		style,
		show,
		data: cleanRecord(r.data, dataFields),
		text,
	};
}

export function cleanPageDoc(raw: unknown, opts: Parameters<typeof cleanSection>[1]): PageDoc {
	const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const text = (v: unknown, max: number): Text => {
		const out: Text = {};
		if (!v || typeof v !== "object") return out;
		for (const l of opts.locales) {
			const s = (v as Record<string, unknown>)[l];
			if (typeof s === "string" && s.trim()) out[l] = s.trim().slice(0, max);
		}
		return out;
	};
	const sections = Array.isArray(r.sections)
		? r.sections
				.slice(0, 60)
				.map((s) => cleanSection(s, opts))
				.filter((s): s is SectionDoc => Boolean(s))
		: [];
	return { title: text(r.title, 120), description: text(r.description, 300), sections };
}

// ---------------------------------------------------------------------------
// Built-in pages and starting points
// ---------------------------------------------------------------------------

export const BUILTIN_PAGES = {
	"@home": { name: "Home", path: "/", what: "Sections, in any order" },
	"@courses": {
		name: "All courses",
		path: "/courses",
		what: "Sections above and below the course list",
	},
	"@before-call": {
		name: "Before your call",
		path: "/before-your-call",
		what: "Sections, plus the host card and topics form",
	},
} as const;

export function isBuiltinSlug(slug: string): boolean {
	return slug.startsWith("@");
}

/** The page a built-in slug starts as: its own blocks, all on. */
export function builtinDoc(slug: string): PageDoc {
	if (slug === "@home") {
		return {
			title: {},
			description: {},
			sections: [
				newSection("home.hero"),
				newSection("home.paths"),
				newSection("home.courses"),
				{ ...newSection("home.cta"), hidden: true },
			],
		};
	}
	return { title: {}, description: {}, sections: [newSection("builtin")] };
}

/** Where learners open a page. */
export function pagePath(slug: string): string {
	if (!isBuiltinSlug(slug)) return `/${slug}`;
	return BUILTIN_PAGES[slug as keyof typeof BUILTIN_PAGES]?.path ?? "/";
}

export function builtinName(slug: string, courseTitle?: string): string {
	if (slug.startsWith("@course/")) return `Course page · ${courseTitle ?? "course"}`;
	return BUILTIN_PAGES[slug as keyof typeof BUILTIN_PAGES]?.name ?? slug;
}

export const STARTERS = [
	{ id: "blank", name: "Blank", description: "Add sections yourself" },
	{ id: "landing", name: "Landing page", description: "Hero, video, FAQ, call to action" },
	{ id: "faq", name: "FAQ", description: "Questions in groups" },
	{ id: "about", name: "About us", description: "Story, team, contact" },
	{ id: "course", name: "Course landing", description: "Promote one course" },
] as const;
export type StarterId = (typeof STARTERS)[number]["id"];

/** Starter text that says what to write. A page that still has it isn't finished. */
const TO_WRITE = {
	summary: "Say in one or two sentences what people get from this page.",
	first: "The first thing",
	second: "The second thing",
	third: "The third thing",
	who: "Who we are and why we teach.",
	story: "Tell the story behind the academy.",
	person: "What they do",
	course: "What this course helps people do.",
	length: "47 min",
};

export type PageProblem = "placeholder" | "empty" | "video" | "image" | "embed" | "button";

/** What each section is there for. One without any of it isn't finished. */
const MAIN: Record<string, string[]> = {
	text: ["heading", "body", "list"],
	buttons: ["buttons"],
	columns: ["columns"],
	quote: ["quote"],
	hero: ["heading"],
	faq: ["items"],
	stats: ["items"],
	cta: ["heading"],
	html: ["html"],
};

/** Like `isEmpty`, and a list whose rows are all blank is blank too. */
function isBlank(v: unknown): boolean {
	if (Array.isArray(v)) return v.every(isBlank);
	if (v && typeof v === "object") return Object.values(v).every(isBlank);
	return typeof v === "boolean" || isEmpty(v);
}

/** Whether a section would only leave an empty band, or a quote's marks, on the live page. */
export function nothingToShow(type: string, values: Record<string, unknown>): boolean {
	if (!MAIN[type]) return false;
	if (type === "quote") return isBlank(values.quote);
	return (sectionType(type)?.fields ?? [])
		.filter((f) => f.type !== "link")
		.every((f) => isBlank(values[f.key]));
}

/**
 * What a visible section still lacks: its content, a video, image or address nobody picked, or a
 * button that goes nowhere. Or it still has starter text. `fields`: a code component's own.
 */
export function sectionProblems(section: SectionDoc, fields: FieldDef[] = []): PageProblem[] {
	if (section.hidden) return [];
	const { type, data } = section;
	const texts = Object.values(section.text);
	const out: PageProblem[] = [];
	const starter = new Set(Object.values(TO_WRITE));
	const hasStarter = (v: unknown): boolean =>
		typeof v === "string"
			? starter.has(v.trim())
			: Boolean(v) && typeof v === "object" && Object.values(v as object).some(hasStarter);
	if (texts.some(hasStarter)) out.push("placeholder");
	const blankEverywhere = (key: string) => [data, ...texts].every((t) => isBlank(t[key]));
	if (
		MAIN[type]?.every(blankEverywhere) ||
		fields.some((f) => f.required && f.type !== "bool" && blankEverywhere(f.key))
	)
		out.push("empty");
	if (type === "video" && isEmpty(data.lessonId)) out.push("video");
	if (type === "image" && isEmpty(data.image)) out.push("image");
	if (type === "embed" && isEmpty(data.url)) out.push("embed");
	const rows = [data.buttons, ...texts.map((t) => t.buttons)].flatMap((b) =>
		Array.isArray(b) ? (b as { text?: string; link?: string }[]) : [],
	);
	if (
		// The home page's own band opens the first course when it has no link.
		(type !== "home.cta" &&
			isEmpty(data.buttonLink) &&
			texts.some((t) => !isEmpty(t.buttonText))) ||
		rows.some((b) => b?.text && !b.link)
	)
		out.push("button");
	return out;
}

/** A new page's first sections, with English placeholder text to write over. */
export function starterDoc(starter: StarterId, name: string, locale = "en"): PageDoc {
	const s = (type: string, text: Record<string, unknown>, data: Record<string, unknown> = {}) =>
		newSection(type, { text, data, locale });
	const sections: Record<StarterId, SectionDoc[]> = {
		blank: [],
		landing: [
			s("hero", {
				kicker: "Live webinar",
				heading: name,
				text: TO_WRITE.summary,
				buttonText: "Save my seat",
			}),
			s("video", { heading: "Watch the preview" }),
			s("text", {
				heading: "What you'll learn",
				list: [TO_WRITE.first, TO_WRITE.second, TO_WRITE.third],
			}),
			s("faq", {
				heading: "Questions",
				items: [
					{ q: "Is it free?", a: "Yes." },
					{ q: "Will there be a recording?", a: "Yes. Everyone who signs up gets it." },
				],
			}),
			s(
				"cta",
				{ heading: "Ready to start?", buttonText: "Start learning" },
				{ buttonLink: "/courses" },
			),
		],
		faq: [
			s("text", { heading: name, body: "Answers to what people ask us most." }),
			s("faq", {
				heading: "Getting started",
				items: [
					{ q: "How do I start?", a: "Pick a course and press play." },
					{
						q: "Do I need an account?",
						a: "Only to save your progress and get a certificate.",
					},
				],
			}),
			s("faq", {
				heading: "Certificates",
				items: [{ q: "How do I get certified?", a: "Finish a course and pass its exam." }],
			}),
		],
		about: [
			s("hero", { heading: name, text: TO_WRITE.who }),
			s("text", { heading: "Our story", body: TO_WRITE.story }),
			s("columns", {
				heading: "The team",
				columns: [
					{ heading: "Name", text: TO_WRITE.person },
					{ heading: "Name", text: TO_WRITE.person },
					{ heading: "Name", text: TO_WRITE.person },
				],
			}),
			s("cta", { heading: "Get in touch", buttonText: "Email us" }),
		],
		course: [
			s("hero", {
				heading: name,
				text: TO_WRITE.course,
				buttonText: "Start the course",
			}),
			s("stats", {
				items: [
					{ value: "10", label: "short lessons" },
					{ value: TO_WRITE.length, label: "in all" },
					{ value: "1", label: "certificate" },
				],
			}),
			s("courses", { heading: "The course" }),
			s("cert", {
				heading: "Get certified",
				text: "Pass the exam at the end and share your certificate.",
			}),
		],
	};
	return { title: { [locale]: name }, description: {}, sections: sections[starter] };
}
