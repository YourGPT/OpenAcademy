/**
 * The built-in emails: texts from locales/emails/*.json, laid out as blocks. Kept out of the
 * learner site's bundle: only the Worker imports it, and the editor gets the result from its loader.
 */
import type { Locale } from "../../locales";
import en from "../../locales/emails/en.json";
import es from "../../locales/emails/es.json";
import he from "../../locales/emails/he.json";
import hi from "../../locales/emails/hi.json";
import { type EmailBlock, type EmailDoc, type EmailKind, emailDef } from "./email-model";
import type { Role } from "./permissions";

export const EMAIL_TEXTS = { en, es, hi, he } satisfies Record<Locale, typeof en | unknown>;

type Texts = Record<string, string>;
const textsOf = (locale: Locale, kind: EmailKind) =>
	(EMAIL_TEXTS[locale].emails as Record<EmailKind, Texts>)[kind];

export function roleText(locale: Locale, role: Role): string {
	return EMAIL_TEXTS[locale].roles[role];
}

export function defaultEmail(kind: EmailKind): EmailDoc {
	const locales = Object.keys(EMAIL_TEXTS) as Locale[];
	const has = textsOf("en", kind);
	const per = (key: string, as: string) =>
		Object.fromEntries(locales.map((l) => [l, { [as]: textsOf(l, kind)[key] }]));
	const block = (
		type: EmailBlock["type"],
		id: string,
		data: Record<string, string> = {},
		text: EmailBlock["text"] = {},
	): EmailBlock => ({ id, type, align: "start", data, text });
	const blocks = [block("logo", "logo")];
	if (has.heading) blocks.push(block("heading", "heading", {}, per("heading", "text")));
	if (has.body) blocks.push(block("text", "body", { size: "normal" }, per("body", "text")));
	if (emailDef(kind).needs === "code") blocks.push(block("code", "code"));
	if (has.quote) blocks.push(block("quote", "quote", {}, per("quote", "text")));
	if (has.button)
		blocks.push(block("button", "button", { url: "{link}" }, per("button", "label")));
	if (has.note) blocks.push(block("text", "note", { size: "small" }, per("note", "text")));
	return {
		subject: Object.fromEntries(locales.map((l) => [l, textsOf(l, kind).subject])),
		preheader: {},
		blocks,
	};
}
