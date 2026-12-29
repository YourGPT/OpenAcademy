/**
 * A person's name as they typed it, on one line, without control and invisible characters: those
 * can turn the text around, so it reads differently from place to place. Zero-width joiners inside
 * a name stay, because Hindi, Persian and others are written with them.
 */
export const plainName = (name: string): string =>
	name
		.replace(/\s+/g, " ")
		.replace(/[\p{Cc}\p{Cf}]/gu, (ch) => (ch === "\u200c" || ch === "\u200d" ? ch : ""))
		.replace(/^[\s\u200c\u200d]+/, "")
		.trim();
