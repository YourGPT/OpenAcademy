/**
 * Menus and buttons, one JSON file per language. No i18n library: `{name}` placeholders and
 * plurals from Intl.PluralRules. To add a language, copy en.json and add it below.
 */
import en from "./en.json";
import es from "./es.json";
import he from "./he.json";
import hi from "./hi.json";

export const DICTIONARIES = { en, es, hi, he } as const;

export type Locale = keyof typeof DICTIONARIES;
export const LOCALES = Object.keys(DICTIONARIES) as Locale[];
export const FALLBACK_LOCALE: Locale = "en";

export function isLocale(value: unknown): value is Locale {
	return typeof value === "string" && value in DICTIONARIES;
}

export function localeName(locale: Locale): string {
	return DICTIONARIES[locale].meta.name;
}

export function localeDir(locale: Locale): "ltr" | "rtl" {
	return DICTIONARIES[locale].meta.dir === "rtl" ? "rtl" : "ltr";
}

type Leaves<T, P extends string = ""> = {
	[K in keyof T & string]: T[K] extends string
		? `${P}${K}`
		: T[K] extends { one: string; other: string }
			? `${P}${K}`
			: Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

export type MessageKey = Leaves<typeof en>;
export type Vars = Record<string, string | number>;

function lookup(dict: unknown, key: string): unknown {
	let node: unknown = dict;
	for (const part of key.split(".")) {
		if (node && typeof node === "object" && part in node) {
			node = (node as Record<string, unknown>)[part];
		} else {
			return undefined;
		}
	}
	return node;
}

const pluralRules = new Map<string, Intl.PluralRules>();

function format(template: string, vars?: Vars): string {
	if (!vars) return template;
	return template.replace(/\{(\w+)\}/g, (match, name: string) =>
		name in vars ? String(vars[name]) : match,
	);
}

/** Translates `key` into `locale`, falling back to English when a string is missing. */
export function translate(locale: Locale, key: MessageKey, vars?: Vars): string {
	let value = lookup(DICTIONARIES[locale], key);
	if (value === undefined) value = lookup(DICTIONARIES[FALLBACK_LOCALE], key);
	if (typeof value === "string") return format(value, vars);
	if (value && typeof value === "object") {
		const forms = value as Record<string, string>;
		const count = Number(vars?.count ?? 0);
		let rules = pluralRules.get(locale);
		if (!rules) {
			rules = new Intl.PluralRules(locale);
			pluralRules.set(locale, rules);
		}
		const form = forms[rules.select(count)] ?? forms.other;
		return format(form, vars);
	}
	return key;
}

export function translator(locale: Locale) {
	return (key: MessageKey, vars?: Vars) => translate(locale, key, vars);
}
