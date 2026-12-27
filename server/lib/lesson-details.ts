/**
 * lesson.json, an optional file in a video folder: what the file names can't say.
 *
 *   {
 *     "title": { "en": "What shipped in July", "es": "Novedades de julio" },
 *     "description": { "en": "Seven updates." },
 *     "chapters": [
 *       { "start": 0, "image": "chapters/01-intro.webp", "title": { "en": "Intro", "es": "Introducción" } }
 *     ]
 *   }
 */

export interface LessonDetails {
	title: Record<string, string>;
	description: Record<string, string>;
	chapters: { startSec: number; image: string | null; titles: Record<string, string> }[];
}

const MAX_CHAPTERS = 100;

function texts(value: unknown, locales: readonly string[], max: number): Record<string, string> {
	if (!value || typeof value !== "object") return {};
	return Object.fromEntries(
		Object.entries(value)
			.map(([locale, t]) => [
				locale.toLowerCase(),
				typeof t === "string" ? t.trim().slice(0, max) : "",
			])
			.filter(([locale, t]) => t && locales.includes(locale)),
	);
}

/** What can be used of the file, or null when it isn't JSON of this shape. */
export function parseLessonDetails(
	source: string,
	locales: readonly string[],
): LessonDetails | null {
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(source.replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const chapters = (Array.isArray(raw.chapters) ? raw.chapters : [])
		.map((ch) => ({
			startSec: typeof ch?.start === "number" ? ch.start : Number.NaN,
			image: typeof ch?.image === "string" ? ch.image.replace(/^\.?\//, "") : null,
			titles: texts(ch?.title, locales, 120),
		}))
		.filter((ch) => ch.startSec >= 0 && Number.isFinite(ch.startSec))
		.sort((a, b) => a.startSec - b.startSec)
		.slice(0, MAX_CHAPTERS);
	return {
		title: texts(raw.title, locales, 140),
		description: texts(raw.description, locales, 5000),
		chapters,
	};
}
