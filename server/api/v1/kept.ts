/**
 * The admin's editors only send what they can make, so its routes quietly leave out anything else.
 * A key can send anything, and has to be told. This compares what was sent with what the same
 * cleaning keeps, and puts each difference in words.
 */
import { LOCALES } from "../../../locales";

type Values = Record<string, unknown>;

const record = (v: unknown): Values =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Values) : {};

const squash = (v: string) => v.replace(/[\s\p{Cc}]+/gu, " ").trim();

/** `extra`: how much past its limit the cleaning leaves a long text (emails keep one character). */
export function notKept(sent: unknown, kept: unknown, at: string, extra = 0): string[] {
	if (sent === null || sent === undefined || sent === "") return [];
	if (Array.isArray(sent)) {
		if (!Array.isArray(kept)) return [`${at} isn't valid.`];
		if (sent.length > kept.length)
			return [`${at} has items that can't be used, or more than it can hold.`];
		return sent.flatMap((v, i) => notKept(v, kept[i], `${at}[${i}]`, extra));
	}
	if (typeof sent === "object") {
		const own = record(kept);
		return Object.entries(sent).flatMap(([k, v]) =>
			Object.hasOwn(own, k) || (v && typeof v === "object")
				? notKept(v, Object.hasOwn(own, k) ? own[k] : undefined, `${at}.${k}`, extra)
				: v === null || v === "" || v === false
					? []
					: [`${at}.${k} isn't a field here.`],
		);
	}
	if (typeof sent === "string") {
		if (squash(sent) === squash(String(kept ?? ""))) return [];
		if (typeof kept === "string" && kept.trim() && squash(sent).startsWith(squash(kept)))
			return [`${at} is too long: ${kept.length - extra} characters at most.`];
	}
	return Object.is(sent, kept) ? [] : [`${at} isn't valid.`];
}

/** Languages in `texts` the academy has turned off. The cleaning drops them. */
export function offLanguages(texts: unknown, locales: string[], at: string): string[] {
	return Object.keys(record(texts))
		.filter((l) => (LOCALES as readonly string[]).includes(l) && !locales.includes(l))
		.map((l) => `${at}.${l}: this language is turned off in the academy.`);
}

/** Objects change field by field; lists and plain values are replaced. */
export function merge<T>(old: T, sent: unknown): T {
	const out: Values = { ...(old as Values) };
	for (const [k, v] of Object.entries(record(sent)))
		out[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(record(out[k]), v) : v;
	return out as T;
}

/** A list as sent: an item with a known ID changes only in the fields it has, the rest are new. */
export const mergeList = (old: { id: string }[], sent: Values[]): Values[] =>
	sent.map((s) => {
		const same = old.find((o) => o.id === s.id);
		return same ? merge(same as unknown as Values, s) : s;
	});
