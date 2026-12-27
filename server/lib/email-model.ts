/**
 * The emails the academy sends, and the blocks their templates are made of. Shared by the sender
 * and the admin's email editor, so it has no server-only imports.
 *
 * A template is one list of blocks for every language, with text per language, like a page in the
 * page builder. The built-in templates are in server/lib/email-defaults.ts.
 */
import { isLocale } from "../../locales";

export type EmailGroup = "access" | "learners" | "news" | "team";

export interface EmailVar {
	key: string;
	label: string;
	/** Shown in the editor's preview and in test emails. */
	sample: string;
	/** A web address, for a button or a link. */
	url?: boolean;
}

export interface EmailDef {
	id: string;
	name: string;
	/** What sends it. */
	event: string;
	group: EmailGroup;
	/** Access depends on it, so it can't be switched off. */
	locked?: boolean;
	/** Only goes to learners who opted in to course news, with an unsubscribe link. */
	optional?: boolean;
	/** What the template must keep: the code (in the subject too), or a button to {link}. */
	needs?: "code" | "link";
	/** Off until someone turns it on. */
	offByDefault?: boolean;
	vars: EmailVar[];
}

const v = (key: string, label: string, sample: string, url = false): EmailVar => ({
	key,
	label,
	sample,
	...(url ? { url } : {}),
});
const NAME = v("name", "Learner's name", "Ana");
const COURSE = v("course", "Course", "Getting started");
const VIDEO = v("video", "Video", "Set up your workspace");
const link = (label: string, path: string) =>
	v("link", label, `https://academy.example.com${path}`, true);
const CODE = v("code", "The 6-digit code", "482 913");
const CERTIFICATE = v("certificateId", "Certificate ID", "YGA-7K3M-92QD");
const FOLDER = v("folder", "Folder", "what-shipped-2026-12");

export const EMAILS = [
	{
		id: "sign-in-code",
		name: "Sign-in code",
		event: "Someone asks for a code to sign in or finish setup",
		group: "access",
		locked: true,
		needs: "code",
		vars: [CODE],
	},
	{
		id: "test-code",
		name: "Test code",
		event: "The Owner sends a test code from Settings › System",
		group: "access",
		locked: true,
		needs: "code",
		vars: [CODE],
	},
	{
		id: "team-invite",
		name: "Team invite",
		event: "Someone is invited to the team, or the invite is sent again",
		group: "access",
		locked: true,
		needs: "link",
		vars: [
			v("inviter", "Who invited them", "Sam Rivera"),
			v("role", "Role", "an Editor"),
			link("Invite link", "/sign-in?invite=…"),
		],
	},
	{
		id: "learner-invite",
		name: "Learner invite",
		event: "A learner is invited from Learners",
		group: "learners",
		vars: [COURSE, link("Course or home page", "/")],
	},
	{
		id: "welcome",
		name: "Welcome",
		event: "A learner signs in for the first time",
		group: "learners",
		vars: [NAME, link("Home page", "/")],
	},
	{
		id: "course-completed",
		name: "Course completed",
		event: "A learner has watched every video in a course",
		group: "learners",
		vars: [NAME, COURSE, link("The exam, or My learning", "/courses/getting-started/exam")],
	},
	{
		id: "exam-passed",
		name: "Exam passed",
		event: "A learner passes an exam and gets the certificate",
		group: "learners",
		vars: [
			NAME,
			COURSE,
			v("score", "Right answers", "13"),
			v("total", "Questions", "15"),
			CERTIFICATE,
			link("Certificate page", "/certificates/YGA-7K3M-92QD"),
		],
	},
	{
		id: "exam-failed",
		name: "Exam not passed",
		event: "A learner doesn't pass an exam",
		group: "learners",
		vars: [
			NAME,
			COURSE,
			v("score", "Right answers", "9"),
			v("total", "Questions", "15"),
			v("passMark", "Right answers to pass", "12"),
			v("triesLeft", "Tries left", "2"),
			v("retryAt", "When they can try again", "24 December 2026 at 10:30"),
			link("Course page", "/courses/getting-started"),
		],
	},
	{
		id: "certificate-revoked",
		name: "Certificate revoked",
		event: "The team revokes a certificate",
		group: "learners",
		vars: [COURSE, CERTIFICATE, v("reason", "Reason", "Issued by mistake")],
	},
	{
		id: "call-booked",
		name: "Before your call",
		event: "Someone books a call through Calendly or Cal.com",
		group: "learners",
		vars: [NAME, link("Their personal page", "/b/k3m92qd7")],
	},
	{
		id: "new-video",
		name: "New video",
		event: "A video is published in a course the learner has started",
		group: "news",
		optional: true,
		vars: [
			NAME,
			COURSE,
			VIDEO,
			v("description", "Video description", "Connect your data and invite your team."),
			link("The video", "/courses/getting-started/set-up"),
		],
	},
	{
		id: "exam-retry",
		name: "Exam open again",
		event: "The wait after an exam that wasn't passed is over",
		group: "news",
		optional: true,
		vars: [NAME, COURSE, link("The exam", "/courses/getting-started/exam")],
	},
	{
		id: "inactivity",
		name: "Inactivity reminder",
		event: "A learner with an unfinished course hasn't been back for a while",
		group: "news",
		optional: true,
		vars: [NAME, COURSE, VIDEO, link("Where they left off", "/courses/getting-started/set-up")],
	},
	{
		id: "tutor-handoff",
		name: "Talk to a person",
		event: "A learner asks the tutor for a person",
		group: "team",
		vars: [
			v("learner", "Learner's email", "ana@example.com"),
			v("question", "Question", "Can I import my old help center?"),
			v("video", "Video and time", "Set up your workspace (1:23)"),
		],
	},
	{
		id: "call-focus",
		name: "What to cover on a call",
		event: "Someone with a booked call fills in the form for the host",
		group: "team",
		vars: [
			v("guest", "Guest's name", "Ana García"),
			v("guestEmail", "Guest's email", "ana@example.com"),
			v("when", "When the call is", "28 December 2026 at 15:00"),
			v("topics", "Topics", "Pricing, Integrations"),
			v("teamSize", "Team size", "11-50"),
			v("note", "Note", "We're moving from another tool."),
		],
	},
	{
		id: "upload-ready",
		name: "Folder ready for review",
		event: "An uploaded folder finishes checking",
		group: "team",
		vars: [FOLDER, COURSE, link("Review page", "/admin/uploads/…")],
	},
	{
		id: "upload-missing",
		name: "Folder missing a file",
		event: "An uploaded folder is turned down",
		group: "team",
		vars: [
			FOLDER,
			COURSE,
			v("problems", "What's wrong", "There are no captions in English."),
			link("Upload page", "/admin/upload"),
		],
	},
	{
		id: "weekly-summary",
		name: "Weekly summary",
		event: "Every Monday at 8:00, in the academy's time zone",
		group: "team",
		offByDefault: true,
		vars: [
			v("period", "Dates", "14 – 20 December 2026"),
			v("learners", "Active learners", "128"),
			v("videos", "Videos watched", "342"),
			v("questions", "Tutor questions", "57"),
			v("topQuestions", "Top questions", "How do I reset my password?"),
			link("Overview", "/admin"),
		],
	},
] as const satisfies readonly EmailDef[];

export type EmailKind = (typeof EMAILS)[number]["id"];

const BY_ID = new Map<string, EmailDef>(EMAILS.map((e) => [e.id, e]));

export function isEmailKind(value: unknown): value is EmailKind {
	return typeof value === "string" && BY_ID.has(value);
}

export function emailDef(kind: EmailKind): EmailDef {
	return BY_ID.get(kind)!;
}

/** The email's variables, with {academy}, which every email has. */
export function emailVars(kind: EmailKind): EmailVar[] {
	return [v("academy", "Academy's name", "Academy"), ...emailDef(kind).vars];
}

export function sampleVars(kind: EmailKind, academy: string): Record<string, string> {
	return {
		...Object.fromEntries(emailVars(kind).map((x) => [x.key, x.sample])),
		academy,
	};
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export type BlockType =
	| "logo"
	| "heading"
	| "text"
	| "button"
	| "code"
	| "image"
	| "quote"
	| "columns"
	| "divider"
	| "spacer";

export interface EmailBlock {
	id: string;
	type: BlockType;
	align: "start" | "center";
	/** The same in every language. */
	data: Record<string, string>;
	/** Text per language. */
	text: Record<string, Record<string, string>>;
}

export interface EmailDoc {
	subject: Record<string, string>;
	/** The line after the subject in the inbox. */
	preheader: Record<string, string>;
	blocks: EmailBlock[];
}

export interface BlockField {
	key: string;
	label: string;
	kind: "line" | "text" | "url" | "image" | "choice";
	/** Text per language; otherwise the same in all of them. */
	perLanguage?: boolean;
	options?: { value: string; label: string }[];
	help?: string;
}

export interface BlockDef {
	type: BlockType;
	name: string;
	description: string;
	fields: BlockField[];
}

const FORMAT_HELP = "**bold**, *italic* and [a link](https://…). An empty line starts a paragraph.";

export const BLOCKS: BlockDef[] = [
	{
		type: "heading",
		name: "Heading",
		description: "A large title",
		fields: [{ key: "text", label: "Text", kind: "line", perLanguage: true }],
	},
	{
		type: "text",
		name: "Text",
		description: "Paragraphs, with bold and links",
		fields: [
			{ key: "text", label: "Text", kind: "text", perLanguage: true, help: FORMAT_HELP },
			{
				key: "size",
				label: "Size",
				kind: "choice",
				options: [
					{ value: "normal", label: "Normal" },
					{ value: "small", label: "Small" },
				],
			},
		],
	},
	{
		type: "button",
		name: "Button",
		description: "A link that stands out",
		fields: [
			{ key: "label", label: "Label", kind: "line", perLanguage: true },
			{
				key: "url",
				label: "Opens",
				kind: "url",
				help: "{link} is this email's own link. Or write any https:// address.",
			},
		],
	},
	{
		type: "image",
		name: "Image",
		description: "A picture, with an optional link",
		fields: [
			{ key: "src", label: "Image", kind: "image", help: "PNG, JPEG or GIF." },
			{
				key: "alt",
				label: "Description",
				kind: "line",
				perLanguage: true,
				help: "Shown when images are off, and read by screen readers.",
			},
			{ key: "url", label: "Opens (optional)", kind: "url" },
			{
				key: "width",
				label: "Width",
				kind: "choice",
				options: [
					{ value: "25", label: "25%" },
					{ value: "50", label: "50%" },
					{ value: "100", label: "Full" },
				],
			},
		],
	},
	{
		type: "columns",
		name: "Two columns",
		description: "Side by side; stacked on phones",
		fields: [
			{ key: "first", label: "First column", kind: "text", perLanguage: true },
			{ key: "second", label: "Second column", kind: "text", perLanguage: true },
		],
	},
	{
		type: "quote",
		name: "Highlight",
		description: "Text in a shaded box",
		fields: [{ key: "text", label: "Text", kind: "text", perLanguage: true }],
	},
	{ type: "divider", name: "Divider", description: "A thin line", fields: [] },
	{
		type: "spacer",
		name: "Space",
		description: "Room between blocks",
		fields: [
			{
				key: "size",
				label: "Height",
				kind: "choice",
				options: [
					{ value: "s", label: "S" },
					{ value: "m", label: "M" },
					{ value: "l", label: "L" },
				],
			},
		],
	},
	{
		type: "logo",
		name: "Logo",
		description: "The academy's logo, or its name",
		fields: [],
	},
	{
		type: "code",
		name: "Sign-in code",
		description: "The 6 digits, large",
		fields: [],
	},
];

export function blockDef(type: string): BlockDef | undefined {
	return BLOCKS.find((b) => b.type === type);
}

const DEFAULT_DATA: Partial<Record<BlockType, Record<string, string>>> = {
	text: { size: "normal" },
	button: { url: "{link}" },
	image: { src: "", url: "", width: "100" },
	spacer: { size: "m" },
};

export function newBlock(type: BlockType, init: Partial<EmailBlock> = {}): EmailBlock {
	return {
		id: crypto.randomUUID().slice(0, 8),
		type,
		align: "start",
		text: {},
		...init,
		data: { ...DEFAULT_DATA[type], ...init.data },
	};
}

// ---------------------------------------------------------------------------
// Variables, checks and cleaning
// ---------------------------------------------------------------------------

export const VAR_PATTERN = /\{(\w+)\}/g;

/** The names in `text` this email doesn't have. */
export function unknownVars(kind: EmailKind, text: string): string[] {
	const known = new Set(emailVars(kind).map((x) => x.key));
	return [...text.matchAll(VAR_PATTERN)].map((m) => m[1]).filter((k) => !known.has(k));
}

/** http(s) and mailto addresses only. Anything else, such as javascript:, gives null. */
export function safeUrl(value: string): string | null {
	const text = value.trim();
	if (!text || text.length > 2000 || /[\s<>"\p{Cc}]/u.test(text)) return null;
	try {
		const url = new URL(text);
		return ["https:", "http:", "mailto:"].includes(url.protocol) ? text : null;
	} catch {
		return null;
	}
}

/** An address as typed in the editor: a variable, or a safe address with variables in it. */
export function validUrlField(kind: EmailKind, value: string): boolean {
	const whole = /^\{(\w+)\}$/.exec(value.trim());
	if (whole) return emailVars(kind).some((x) => x.key === whole[1] && x.url);
	return safeUrl(value.replace(VAR_PATTERN, "x")) !== null;
}

/** Images from the academy's own files, or from an https address, of a kind that shows in email. */
export function validImage(value: string): boolean {
	if (/\.svg(\?|$)/i.test(value)) return false;
	// An address in the library ends in the file's real type. One from before keeps its first ending.
	if (/^\/files\/(assets\/[^?]+\.(webp|ico)(\?|$)|pages\/[^?]+\.webp$)/i.test(value))
		return false;
	if (/^\/files\/(pages|branding|assets\/[0-9a-f-]{36})\/[\w.-]+(\?v=\w+)?$/.test(value))
		return true;
	return value.startsWith("https://") && safeUrl(value) !== null;
}

export const isColor = (value: unknown): value is string =>
	typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

export interface EmailProblem {
	code:
		| "subject_required"
		| "unknown_variable"
		| "bad_link"
		| "bad_image"
		| "code_required"
		| "code_in_subject"
		| "link_required"
		| "too_long"
		| "too_many_blocks";
	/** The block it's in, if it's in one. */
	blockId?: string;
	/** The variable, address or field at fault, or the language. */
	detail?: string;
	/** For too_long: the language, when the field has one per language. */
	locale?: string;
	/** The limit that was passed. */
	max?: number;
}

/** Characters per field, and blocks per email. */
export const EMAIL_LIMITS = { blocks: 40, line: 300, text: 5000, url: 2000, footer: 1000 };

export const fieldLimit = (kind: BlockField["kind"]): number =>
	kind === "text" ? EMAIL_LIMITS.text : kind === "line" ? EMAIL_LIMITS.line : EMAIL_LIMITS.url;

/** Control characters out. One line stays one line, so nothing typed can add an email header. */
export function oneLine(value: string): string {
	return value
		.replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
		.replace(/ {2,}/g, " ")
		.trim();
}

function multiLine(value: string): string {
	return value.replace(/\r\n?/g, "\n").replace(/\p{Cc}/gu, (ch) => (ch === "\n" ? ch : " "));
}

function cleanTexts(raw: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [locale, value] of Object.entries(raw)) {
		if (!isLocale(locale) || typeof value !== "string") continue;
		const text = oneLine(value).slice(0, EMAIL_LIMITS.line + 1);
		if (text) out[locale] = text;
	}
	return out;
}

/**
 * Keeps only what the editor can make: known blocks, fields and languages. Anything over a limit
 * keeps one more than the limit, so emailProblems still refuses it instead of it being cut quietly.
 */
export function cleanEmailDoc(raw: unknown): EmailDoc {
	const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const blocks: EmailBlock[] = [];
	const ids = new Set<string>();
	for (const item of Array.isArray(src.blocks)
		? src.blocks.slice(0, EMAIL_LIMITS.blocks + 1)
		: []) {
		const b = (item && typeof item === "object" ? item : {}) as Record<string, any>;
		const def = blockDef(String(b.type));
		if (!def) continue;
		let id = typeof b.id === "string" && /^[\w-]{1,40}$/.test(b.id) ? b.id : "";
		if (!id || ids.has(id)) id = crypto.randomUUID().slice(0, 8);
		ids.add(id);
		const block = newBlock(def.type, { id, align: b.align === "center" ? "center" : "start" });
		for (const field of def.fields) {
			if (field.perLanguage) {
				for (const [locale, texts] of Object.entries(b.text ?? {})) {
					const value = (texts as Record<string, unknown> | null)?.[field.key];
					if (!isLocale(locale) || typeof value !== "string") continue;
					const text = (
						field.kind === "text" ? multiLine(value).trim() : oneLine(value)
					).slice(0, fieldLimit(field.kind) + 1);
					if (text) block.text[locale] = { ...block.text[locale], [field.key]: text };
				}
			} else {
				const value = b.data?.[field.key];
				if (typeof value !== "string") continue;
				if (field.kind === "choice") {
					if (field.options!.some((o) => o.value === value))
						block.data[field.key] = value;
				} else block.data[field.key] = oneLine(value).slice(0, fieldLimit(field.kind) + 1);
			}
		}
		blocks.push(block);
	}
	return { subject: cleanTexts(src.subject), preheader: cleanTexts(src.preheader), blocks };
}

const LINK_PATTERN = /\[[^\]\n]+\]\(([^)\s]+)\)/g;

/** What stops a template from being saved. */
export function emailProblems(
	kind: EmailKind,
	doc: EmailDoc,
	defaultLocale: string,
): EmailProblem[] {
	const def = emailDef(kind);
	const out: EmailProblem[] = [];
	const checkVars = (text: string, blockId?: string) => {
		for (const detail of unknownVars(kind, text))
			out.push({ code: "unknown_variable", detail, blockId });
	};
	const checkLength = (
		text: string,
		max: number,
		detail: string,
		where: Partial<EmailProblem>,
	) => {
		if (text.length > max) out.push({ code: "too_long", detail, max, ...where });
	};
	if (doc.blocks.length > EMAIL_LIMITS.blocks)
		out.push({ code: "too_many_blocks", max: EMAIL_LIMITS.blocks });
	if (!doc.subject[defaultLocale]) out.push({ code: "subject_required", detail: defaultLocale });
	for (const [locale, subject] of Object.entries(doc.subject)) {
		checkVars(subject);
		checkLength(subject, EMAIL_LIMITS.line, "Subject", { locale });
		if (def.needs === "code" && !subject.includes("{code}"))
			out.push({ code: "code_in_subject", detail: locale });
	}
	for (const [locale, text] of Object.entries(doc.preheader)) {
		checkVars(text);
		checkLength(text, EMAIL_LIMITS.line, "Preview line", { locale });
	}
	for (const b of doc.blocks) {
		for (const field of blockDef(b.type)?.fields ?? []) {
			const max = fieldLimit(field.kind);
			if (!field.perLanguage)
				checkLength(b.data[field.key] ?? "", max, field.label, { blockId: b.id });
			else
				for (const [locale, texts] of Object.entries(b.text))
					checkLength(texts[field.key] ?? "", max, field.label, {
						blockId: b.id,
						locale,
					});
		}
		for (const texts of Object.values(b.text))
			for (const text of Object.values(texts)) {
				checkVars(text, b.id);
				for (const [, url] of text.matchAll(LINK_PATTERN))
					if (!validUrlField(kind, url))
						out.push({ code: "bad_link", detail: url, blockId: b.id });
			}
		if (b.data.url && !validUrlField(kind, b.data.url))
			out.push({ code: "bad_link", detail: b.data.url, blockId: b.id });
		if (b.type === "button" && !b.data.url)
			out.push({ code: "bad_link", detail: "", blockId: b.id });
		if (b.data.src && !validImage(b.data.src))
			out.push({ code: "bad_image", detail: b.data.src, blockId: b.id });
	}
	if (def.needs === "code" && !doc.blocks.some((b) => b.type === "code"))
		out.push({ code: "code_required" });
	if (
		def.needs === "link" &&
		!doc.blocks.some(
			(b) => b.type === "button" && b.data.url === "{link}" && !!b.text[defaultLocale]?.label,
		)
	)
		out.push({ code: "link_required" });
	return out;
}

// ---------------------------------------------------------------------------
// The look every email shares
// ---------------------------------------------------------------------------

export interface EmailBrand {
	/** Buttons and links. */
	accent: string;
	/** Around the email. */
	background: string;
	/** Off: the academy's name instead. */
	showLogo: boolean;
	/** Small print under every email, such as a postal address. */
	footer: Record<string, string>;
}

export const DEFAULT_BRAND: EmailBrand = {
	accent: "#18181B",
	background: "#FAFAFA",
	showLogo: true,
	footer: {},
};

/** The languages whose footer is over the limit. */
export function longFooters(footer: unknown): string[] {
	if (!footer || typeof footer !== "object") return [];
	return Object.entries(footer)
		.filter(([, x]) => typeof x === "string" && x.trim().length > EMAIL_LIMITS.footer)
		.map(([locale]) => locale);
}

export function cleanBrand(raw: unknown): EmailBrand {
	const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const footer: Record<string, string> = {};
	if (b.footer && typeof b.footer === "object")
		for (const [locale, value] of Object.entries(b.footer))
			if (isLocale(locale) && typeof value === "string" && value.trim())
				footer[locale] = multiLine(value).trim().slice(0, EMAIL_LIMITS.footer);
	return {
		accent: isColor(b.accent) ? b.accent.toUpperCase() : DEFAULT_BRAND.accent,
		background: isColor(b.background) ? b.background.toUpperCase() : DEFAULT_BRAND.background,
		showLogo: b.showLogo !== false,
		footer,
	};
}

export const INACTIVE_DAYS = { min: 3, max: 90, default: 14 };
