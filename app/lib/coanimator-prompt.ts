/**
 * The text an admin copies from the review page into CoAnimator's chat, so its agent can add
 * chapters, other languages and pictures, and make a folder that can be uploaded. Pure.
 */
import { formatClock } from "@server/lib/vtt";

export interface CoanimatorPromptInput {
	title: string;
	folder: string;
	durationSec: number;
	original: string;
	/** Languages to translate into. */
	languages: string[];
	/** Also make a translated voice, which costs money. */
	voices: boolean;
	videoUrl: string;
	/** Captions the video has, by language. */
	captions: Record<string, string>;
	/** Audio the video has in other languages. */
	audio: Record<string, string>;
	/** Titles the video has in other languages. */
	titles: Record<string, string>;
	/** Chapters it already has, titled in the original language. */
	chapters: { startSec: number; title: string }[];
	/** When the links stop working. */
	expiresAt: number;
	checkerUrl: string;
	/** Its Replace video link stays right, also when the video is published after copying this. */
	reviewUrl: string;
}

const names = new Intl.DisplayNames(["en"], { type: "language" });
export const languageName = (code: string) => names.of(code) ?? code;

const list = (items: string[]) =>
	new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);

/** A name that is safe as a folder and file name on every system. */
export function folderName(value: string): string {
	return (
		value
			.normalize("NFKD")
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
			.replace(/^-+|-+$/g, "")
			.toLowerCase()
			.slice(0, 60) || "video"
	);
}

export function coanimatorPrompt(i: CoanimatorPromptInput): string {
	const name = folderName(i.folder || i.title);
	const code = (l: string) => `${languageName(l)} (${l})`;
	const original = languageName(i.original);
	const all = [
		...new Set([
			i.original,
			...Object.keys(i.captions),
			...Object.keys(i.audio),
			...i.languages,
		]),
	];
	const others = all.filter((l) => l !== i.original);
	const sample = others[0];
	const expires = new Intl.DateTimeFormat("en-GB", {
		dateStyle: "long",
		timeStyle: "short",
		timeZone: "UTC",
	}).format(i.expiresAt);

	const steps = [
		`Put the video in the folder as it is. Don't edit it or convert it.`,
		i.captions[i.original]
			? `Captions: use the ${original} captions above. Fix words that are clearly wrong, such as product names, and missing punctuation. Keep the lines and their times.`
			: `Captions: write ${original} captions from the video's sound. If nobody speaks in it, leave them out and tell me.`,
		i.chapters.length
			? `Chapters: keep the ones listed above. Take one picture from the video for each.`
			: `Chapters: start a new one where the topic changes, usually 3 to 10 in all. Take the start times from the captions, and one picture from the video for each, named after its title in ${original}.`,
		...(i.languages.length
			? [
					`Translate the captions, the title, the description and the chapter titles into ${list(i.languages.map(code))}. Translate whole sentences, so they read naturally, then spread each one over the lines it had: the number of lines and their times stay the same. Keep product names, names of buttons, code and web addresses as they are.`,
				]
			: []),
		i.voices && i.languages.length
			? `Translated voices: make one for ${list(i.languages.map(languageName))}. Tell me what it costs and wait for my OK first.`
			: `Don't make translated voices, because they cost money.`,
		...(Object.keys(i.audio).length
			? [
					`Put the ${list(Object.keys(i.audio).map(languageName))} audio above in the folder as it is.`,
				]
			: []),
		...(Object.keys(i.titles).length
			? [`Keep the ${list(Object.keys(i.titles).map(languageName))} title as it is.`]
			: []),
		`Make the cover and the scrub pictures, as listed below.`,
	];

	const rows: [string, string][] = [
		[`${name}.mp4`, "the video"],
		[`captions/${i.original}.vtt`, `the ${original} captions, as WebVTT`],
		...others.map((l): [string, string] => [`captions/${l}.vtt`, "the same lines, translated"]),
		...(i.voices
			? i.languages.map((l): [string, string] => [`audio/${l}.m4a`, "as long as the video"])
			: []),
		...Object.keys(i.audio)
			.filter((l) => !i.voices || !i.languages.includes(l))
			.map((l): [string, string] => [`audio/${l}.m4a`, `the ${languageName(l)} audio above`]),
		["chapters/01-intro.webp …", "one per chapter, 640x360, numbered in order"],
		["poster.webp", "a good picture from the video, 1280x720"],
		["storyboard.webp", "up to 60 pictures of 160x90 in one row, evenly spread over the video"],
		["lesson.json", "titles and chapter times, as below"],
	];
	const width = Math.max(...rows.map(([file]) => file.length)) + 2;
	const text = (en: string, other: string) => ({
		[i.original]: en,
		...(sample ? { [sample]: other } : {}),
	});
	const example = JSON.stringify(
		{
			title: text(i.title, "…"),
			description: text("One or two sentences.", "…"),
			chapters: [{ start: 0, image: "chapters/01-intro.webp", title: text("Intro", "…") }],
		},
		null,
		2,
	);

	return `Prepare a lesson video for my video academy: make one folder that I can upload.

THE VIDEO
- Title: ${i.title}
${i.durationSec ? `- Length: ${formatClock(i.durationSec)}\n` : ""}- Language: ${code(i.original)}
- Video: ${i.videoUrl}
${Object.entries(i.captions)
	.map(([l, url]) => `- ${languageName(l)} captions: ${url}\n`)
	.join("")}${Object.entries(i.audio)
	.map(([l, url]) => `- ${languageName(l)} audio: ${url}\n`)
	.join("")}${Object.entries(i.titles)
	.map(([l, title]) => `- ${languageName(l)} title: ${title}\n`)
	.join("")}${
	i.chapters.length
		? `- Chapters: ${i.chapters.map((c) => `${formatClock(c.startSec)} ${c.title}`).join("; ")}\n`
		: ""
}The links are private and stop working on ${expires} UTC, so download the files first.

WHAT TO DO
${steps.map((s, n) => `${n + 1}. ${s}`).join("\n")}

THE FOLDER
Use exactly these names, and put nothing else in it:

${name}/
${rows.map(([file, what]) => `  ${file.padEnd(width)}${what}`).join("\n")}

lesson.json looks like this, with every language and every chapter. "start" is in seconds:

${example}

CHECK IT
Download ${i.checkerUrl} and run:

node check-video-folder.mjs "${name}" --original ${i.original} --languages ${all.join(",")}

Fix what it reports and run it again, until it says the folder is ready. If you can't run it, compare the folder with the list above.

Then tell me where the folder is and which translations you weren't sure about. I'll upload it myself, with Replace video on ${i.reviewUrl}
`;
}
