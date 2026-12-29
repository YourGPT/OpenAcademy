#!/usr/bin/env node
// @ts-nocheck a plain script for people's own computers
/**
 * Checks a video folder before it's uploaded to an academy, without changing or sending anything:
 *
 *   node check-video-folder.mjs "my-video" --original en --languages en,es
 *
 * Needs Node.js 18 or newer and nothing else. The upload page checks the same rules again
 * (server/lib/folder.ts and server/lib/lesson-details.ts): change them together.
 */

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/;

function seconds(value) {
	const m = TIME.exec(value.trim());
	return m
		? Number(m[1] ?? 0) * 3600 +
				Number(m[2]) * 60 +
				Number(m[3]) +
				Number(m[4].padEnd(3, "0")) / 1000
		: null;
}

const text = (bytes) =>
	new TextDecoder()
		.decode(bytes)
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n");
const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
const isMp4 = (bytes) => ascii(bytes, 4, 8) === "ftyp";
const isWebp = (bytes) => ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";

/** The caption lines, and what's wrong with them. */
function readCaptions(bytes) {
	const source = text(bytes);
	const problems = [];
	const lines = [];
	if (!source.startsWith("WEBVTT")) problems.push('must start with "WEBVTT"');
	for (const block of source.split(/\n{2,}/)) {
		const rows = block.split("\n").filter((l) => l.trim());
		const at = rows.findIndex((l) => l.includes("-->"));
		if (at === -1) continue;
		const [from, rest] = rows[at].split("-->");
		const start = seconds(from);
		const end = seconds(rest.trim().split(/\s+/)[0] ?? "");
		if (start === null || end === null) {
			problems.push(`has a time that can't be read: ${rows[at].trim()}`);
			continue;
		}
		if (end <= start)
			problems.push(`has a line that ends before it starts: ${rows[at].trim()}`);
		if (lines.length && start < lines[lines.length - 1].start)
			problems.push(`isn't in order at ${rows[at].trim()}`);
		if (
			!rows
				.slice(at + 1)
				.join("")
				.trim()
		)
			problems.push(`has an empty line at ${from.trim()}`);
		lines.push({ start, end });
	}
	if (!lines.length) problems.push("has no captions in it");
	return { lines, problems };
}

function checkDetails(bytes, files, languages, original) {
	const problems = [];
	let raw;
	try {
		raw = JSON.parse(text(bytes));
	} catch (error) {
		return [`isn't valid JSON: ${error.message}`];
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["must be one JSON object"];
	const texts = (value, what) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			problems.push(
				`${what} must have one text per language, such as { "${original}": "…" }`,
			);
			return;
		}
		for (const l of languages)
			if (typeof value[l] !== "string" || !value[l].trim())
				problems.push(`${what} is missing "${l}"`);
	};
	texts(raw.title, "title");
	if (raw.description !== undefined) texts(raw.description, "description");
	if (raw.chapters !== undefined && !Array.isArray(raw.chapters))
		problems.push("chapters must be a list");
	let last = -1;
	for (const [i, ch] of (Array.isArray(raw.chapters) ? raw.chapters : []).entries()) {
		const what = `chapter ${i + 1}`;
		if (typeof ch?.start !== "number" || ch.start < 0)
			problems.push(`${what}: "start" must be a number of seconds`);
		else {
			if (i === 0 && ch.start !== 0) problems.push(`${what} must start at 0`);
			if (ch.start <= last) problems.push(`${what} must start after the one before it`);
			last = ch.start;
		}
		texts(ch?.title, `${what}: title`);
		if (ch?.image && !files.has(ch.image))
			problems.push(`${what}: ${ch.image} isn't in the folder`);
	}
	return problems;
}

/**
 * @param {Map<string, Uint8Array>} files path inside the folder → bytes (large files: the first ones are enough)
 * @param {{ original: string, languages: string[] }} options
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkFolder(files, { original, languages }) {
	const errors = [];
	const warnings = [];
	const videos = [];
	const captions = {};
	const audio = [];
	if (files.size > 200) errors.push("There are more than 200 files.");
	for (const [path, bytes] of files) {
		const parts = path.split("/");
		const [, stem = "", ext = ""] = /([^/]+)\.(\w+)$/.exec(path.toLowerCase()) ?? [];
		const dir = parts.length === 2 ? parts[0].toLowerCase() : parts.length === 1 ? "" : null;
		if (!bytes.length) errors.push(`${path} is empty.`);
		if (dir === "" && ext === "mp4") {
			videos.push(path);
			if (!isMp4(bytes)) errors.push(`${path} isn't an MP4 video.`);
		} else if (dir === "" && ext === "webp" && (stem === "poster" || stem === "storyboard")) {
			if (!isWebp(bytes)) errors.push(`${path} isn't a WebP picture.`);
		} else if (dir === "" && path.toLowerCase() === "lesson.json") {
			for (const p of checkDetails(bytes, files, languages, original))
				errors.push(`${path}: ${p}.`);
		} else if (dir === "captions" && ext === "vtt" && languages.includes(stem)) {
			captions[stem] = readCaptions(bytes);
			for (const p of captions[stem].problems) errors.push(`${path} ${p}.`);
		} else if (
			dir === "audio" &&
			ext === "m4a" &&
			languages.includes(stem) &&
			stem !== original
		) {
			audio.push(stem);
			if (!isMp4(bytes)) errors.push(`${path} isn't an M4A file.`);
		} else if (dir === "chapters" && ["webp", "png", "jpg", "jpeg"].includes(ext)) {
			if (ext === "webp" && !isWebp(bytes)) errors.push(`${path} isn't a WebP picture.`);
		} else {
			errors.push(`${path} doesn't belong in the folder. Remove it, or check its name.`);
		}
	}
	if (!videos.length) errors.push("The video is missing: one .mp4 at the top of the folder.");
	if (videos.length > 1) errors.push(`There is more than one video: ${videos.join(", ")}.`);
	if (!captions[original])
		warnings.push(
			`There is no captions/${original}.vtt, so the academy will make it from the sound.`,
		);
	for (const l of languages) {
		if (l !== original && !captions[l]) errors.push(`captions/${l}.vtt is missing.`);
		else if (l !== original && captions[original]) {
			const [a, b] = [captions[original].lines, captions[l].lines];
			if (a.length !== b.length)
				errors.push(
					`captions/${l}.vtt has ${b.length} lines and captions/${original}.vtt has ${a.length}. They must match.`,
				);
			else {
				const moved = a.findIndex((line, i) => Math.abs(line.start - b[i].start) > 0.5);
				if (moved !== -1)
					errors.push(
						`captions/${l}.vtt: line ${moved + 1} has another time than in captions/${original}.vtt.`,
					);
			}
		}
	}
	return { errors, warnings };
}

async function main() {
	const { readdir, open, stat } = await import("node:fs/promises");
	const { join, relative, sep } = await import("node:path");
	const args = process.argv.slice(2);
	const option = (name) => {
		const i = args.indexOf(name);
		return i === -1 ? undefined : args.splice(i, 2)[1];
	};
	const original = (option("--original") ?? "en").toLowerCase();
	const languages = (option("--languages") ?? original)
		.toLowerCase()
		.split(",")
		.map((l) => l.trim());
	const [folder] = args;
	const isFolder = folder && (await stat(folder).catch(() => null))?.isDirectory();
	if (!isFolder) {
		console.error(
			'Use: node check-video-folder.mjs "my-video" --original en --languages en,es',
		);
		process.exit(2);
	}
	const files = new Map();
	const GB = 1000 ** 3;
	const tooLarge = [];
	let total = 0;
	const walk = async (dir) => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (
				entry.name.startsWith(".") ||
				entry.name === "Thumbs.db" ||
				entry.name === "desktop.ini"
			)
				continue;
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(path);
				continue;
			}
			// Videos and sound can be gigabytes: their first bytes say what they are.
			const whole = /\.(vtt|json)$/i.test(entry.name);
			const file = await open(path);
			const { size } = await file.stat();
			const bytes = new Uint8Array(whole ? size : Math.min(size, 64));
			await file.read(bytes, 0, bytes.length, 0);
			await file.close();
			total += size;
			if (size > 30 * GB) tooLarge.push(`${entry.name} is larger than 30 GB.`);
			files.set(relative(folder, path).split(sep).join("/"), bytes);
		}
	};
	await walk(folder);
	const { errors, warnings } = checkFolder(files, {
		original,
		languages: [...new Set([original, ...languages])],
	});
	if (total > 40 * GB) tooLarge.push("The folder is larger than 40 GB.");
	errors.push(...tooLarge);
	for (const w of warnings) console.log(`Note: ${w}`);
	for (const e of errors) console.log(`Fix: ${e}`);
	console.log(errors.length ? `\n${errors.length} to fix.` : "\nThe folder is ready to upload.");
	process.exit(errors.length ? 1 : 0);
}

if (typeof process !== "undefined" && /check-video-folder\.mjs$/.test(process.argv?.[1] ?? ""))
	await main();
