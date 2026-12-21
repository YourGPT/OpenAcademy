/**
 * A certificate design: which template, its color and fonts, what it shows, its text in each
 * language and its signatures. The academy has one; a course can have its own.
 */
import { codeTemplates } from "../../certificates";
import { isLocale, LOCALES, type Locale } from "../../locales";

export const TEMPLATES = ["classic", "modern", "badge", "minimal", "custom"] as const;
/** A built-in template, or `code:<name>` for one from the certificates/ folder. */
export type TemplateId = (typeof TEMPLATES)[number] | `code:${string}`;

export const TEMPLATE_INFO: Record<(typeof TEMPLATES)[number], { name: string; blurb: string }> = {
	classic: { name: "Classic", blurb: "Engraved border, a seal and two signature lines." },
	modern: { name: "Modern", blurb: "A color panel for the course, details beside it." },
	badge: { name: "Badge", blurb: "Dark, made to share on LinkedIn." },
	minimal: { name: "Minimal", blurb: "Big type, nothing extra." },
	custom: { name: "Your design", blurb: "Your uploaded artwork, with the fields placed on top." },
};

/** [main, dark, light] for each accent. */
export const ACCENTS = {
	theme: { label: "Blue", colors: ["#1D4ED8", "#172554", "#93C5FD"] },
	black: { label: "Black", colors: ["#27272A", "#09090B", "#D4D4D8"] },
	green: { label: "Green", colors: ["#15803D", "#052E16", "#86EFAC"] },
	violet: { label: "Violet", colors: ["#6D28D9", "#2E1065", "#C4B5FD"] },
	amber: { label: "Amber", colors: ["#B45309", "#451A03", "#FCD34D"] },
} as const;
export type AccentId = keyof typeof ACCENTS;

export const SLOT_NAMES = ["name", "course", "date", "id", "score", "qr"] as const;
export type SlotName = (typeof SLOT_NAMES)[number];

export interface Slot {
	/** Position and size, in percent of the page. */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Font size in percent of the page width. */
	size: number;
	color: string;
	font: "serif" | "sans";
	align: "left" | "center" | "right";
}

export interface CertificateText {
	title?: string;
	intro?: string;
	completed?: string;
	desc?: string;
	badge?: string;
	skills?: string[];
}

export interface Signer {
	name: string;
	title: string;
	imageKey: string | null;
}

export interface CertificateDesign {
	template: TemplateId;
	accent: AccentId;
	nameFont: "serif" | "sans";
	layout: "landscape" | "portrait";
	show: {
		logo: boolean;
		seal: boolean;
		score: boolean;
		id: boolean;
		qr: boolean;
		skills: boolean;
	};
	/** Text that replaces the built-in wording, per language. */
	text: Partial<Record<Locale, CertificateText>>;
	signers: Signer[];
	custom: { backgroundKey: string | null; slots: Partial<Record<SlotName, Slot>> };
	/** How long a certificate stays valid. */
	expiry: "never" | "1y" | "2y";
}

export const DEFAULT_SLOTS: Record<SlotName, Slot> = {
	name: {
		x: 15,
		y: 38,
		w: 70,
		h: 12,
		size: 5.5,
		color: "#09090B",
		font: "serif",
		align: "center",
	},
	course: {
		x: 15,
		y: 52,
		w: 70,
		h: 6,
		size: 2.2,
		color: "#27272A",
		font: "sans",
		align: "center",
	},
	score: {
		x: 35,
		y: 60,
		w: 30,
		h: 4,
		size: 1.3,
		color: "#52525B",
		font: "sans",
		align: "center",
	},
	date: { x: 8, y: 80, w: 25, h: 5, size: 1.3, color: "#27272A", font: "sans", align: "left" },
	id: { x: 67, y: 80, w: 25, h: 5, size: 1.3, color: "#27272A", font: "sans", align: "right" },
	qr: { x: 86, y: 6, w: 8, h: 11.3, size: 1, color: "#09090B", font: "sans", align: "center" },
};

export const DEFAULT_DESIGN: CertificateDesign = {
	template: "classic",
	accent: "theme",
	nameFont: "serif",
	layout: "landscape",
	show: { logo: true, seal: true, score: false, id: true, qr: true, skills: false },
	text: {},
	signers: [],
	custom: {
		backgroundKey: null,
		slots: {
			name: DEFAULT_SLOTS.name,
			course: DEFAULT_SLOTS.course,
			date: DEFAULT_SLOTS.date,
			id: DEFAULT_SLOTS.id,
			qr: DEFAULT_SLOTS.qr,
		},
	},
	expiry: "never",
};

export function isTemplate(value: unknown): value is TemplateId {
	if (typeof value !== "string") return false;
	if (value.startsWith("code:")) return value.slice(5) in codeTemplates;
	return (TEMPLATES as readonly string[]).includes(value);
}

/** Built-in templates, then any from the certificates/ folder. */
export function templateChoices(): { id: TemplateId; name: string; blurb: string }[] {
	return [
		...TEMPLATES.map((id) => ({ id, ...TEMPLATE_INFO[id] })),
		...Object.entries(codeTemplates).map(([id, t]) => ({
			id: `code:${id}` as TemplateId,
			name: t.name,
			blurb: t.blurb,
		})),
	];
}

const clampPct = (n: unknown, d: number) =>
	Number.isFinite(Number(n)) ? Math.min(100, Math.max(0, Number(n))) : d;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : d);

/** Fills in defaults and drops anything that isn't valid. Safe for designs from the API. */
export function normalizeDesign(input: unknown): CertificateDesign {
	const d = (input && typeof input === "object" ? input : {}) as Partial<CertificateDesign>;
	const show = { ...DEFAULT_DESIGN.show };
	for (const key of Object.keys(show) as (keyof typeof show)[]) {
		if (typeof d.show?.[key] === "boolean") show[key] = d.show[key];
	}
	const text: CertificateDesign["text"] = {};
	for (const [locale, value] of Object.entries(d.text ?? {})) {
		if (!isLocale(locale) || !value || typeof value !== "object") continue;
		const v = value as CertificateText;
		const t: CertificateText = {};
		for (const k of ["title", "intro", "completed", "desc", "badge"] as const) {
			const s = str(v[k], k === "desc" ? 400 : 120);
			if (s) t[k] = s;
		}
		const skills = Array.isArray(v.skills)
			? v.skills
					.map((x) => str(x, 60))
					.filter(Boolean)
					.slice(0, 4)
			: [];
		if (skills.length) t.skills = skills;
		text[locale] = t;
	}
	const slots: CertificateDesign["custom"]["slots"] = {};
	for (const name of SLOT_NAMES) {
		const s = d.custom?.slots?.[name];
		if (!s) continue;
		const def = DEFAULT_SLOTS[name];
		slots[name] = {
			x: clampPct(s.x, def.x),
			y: clampPct(s.y, def.y),
			w: clampPct(s.w, def.w),
			h: clampPct(s.h, def.h),
			size: Math.min(15, Math.max(0.4, Number(s.size) || def.size)),
			color: hex(s.color, def.color),
			font: s.font === "sans" ? "sans" : s.font === "serif" ? "serif" : def.font,
			align:
				s.align === "left" || s.align === "right" || s.align === "center"
					? s.align
					: def.align,
		};
	}
	return {
		template: isTemplate(d.template) ? d.template : DEFAULT_DESIGN.template,
		accent: d.accent && d.accent in ACCENTS ? d.accent : DEFAULT_DESIGN.accent,
		nameFont: d.nameFont === "sans" ? "sans" : "serif",
		layout: d.layout === "portrait" ? "portrait" : "landscape",
		show,
		text,
		signers: (Array.isArray(d.signers) ? d.signers : [])
			.map((s) => ({
				name: str(s?.name, 80),
				title: str(s?.title, 100),
				imageKey:
					typeof s?.imageKey === "string" && s.imageKey.startsWith("certificates/")
						? s.imageKey
						: null,
			}))
			.filter((s) => s.name)
			.slice(0, 2),
		custom: {
			backgroundKey:
				typeof d.custom?.backgroundKey === "string" &&
				d.custom.backgroundKey.startsWith("certificates/")
					? d.custom.backgroundKey
					: null,
			slots: Object.keys(slots).length ? slots : DEFAULT_DESIGN.custom.slots,
		},
		expiry: d.expiry === "1y" || d.expiry === "2y" ? d.expiry : "never",
	};
}

export function expiryDate(design: CertificateDesign, issued: Date): Date | null {
	if (design.expiry === "never") return null;
	const d = new Date(issued);
	d.setFullYear(d.getFullYear() + (design.expiry === "1y" ? 1 : 2));
	return d;
}

export { LOCALES };
