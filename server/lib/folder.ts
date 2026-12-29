/**
 * Reads an uploaded video folder, as the design's Upload screen describes it. A single .mp4 is a
 * folder with one file:
 *
 *   what-shipped-2026-07/
 *     what-shipped-2026-07.mp4   the video; its own audio is the original language (required)
 *     poster.webp                cover (optional)
 *     storyboard.webp            frames shown when learners scrub (optional)
 *     audio/es.m4a …             one per extra language (optional)
 *     captions/en.vtt …          one per language; without the original's, the academy makes them
 *     chapters/intro.webp …      one thumbnail per chapter (optional)
 *     lesson.json                titles, description and chapter times, per language (optional)
 *
 * Pure: no I/O, so the browser check and the server agree. public/tools/check-video-folder.mjs
 * checks the same rules on someone's computer: change them together.
 */

export interface FolderFile {
	/** Path inside the folder, or with the folder name first (webkitRelativePath). */
	path: string;
	size: number;
	/** The name it had on someone's computer, for a file added on the review page. */
	name?: string;
	/** For audio added there. */
	durationSec?: number;
}

export type ProblemLevel = "error" | "warning";

export interface FolderProblem {
	level: ProblemLevel;
	code:
		| "missing_video"
		| "multiple_videos"
		| "missing_original_captions"
		| "audio_without_captions"
		| "original_audio_file"
		| "unsupported_language"
		| "ignored_file"
		| "too_many_files"
		| "file_too_large"
		| "folder_too_large";
	message: string;
	path?: string;
}

export interface FolderManifest {
	folder: string;
	originalLocale: string;
	video: string | null;
	poster: string | null;
	storyboard: string | null;
	/** lesson.json. Folders uploaded before it existed don't have this. */
	details?: string | null;
	/** Extra-language audio: locale → path. */
	audio: Record<string, string>;
	/** Captions: locale → path. */
	captions: Record<string, string>;
	/** Chapter thumbnails, in file-name order. */
	chapters: string[];
	ignored: string[];
	problems: FolderProblem[];
	fileCount: number;
	totalBytes: number;
	/** Every accepted file's path and size, for the upload. */
	files: FolderFile[];
}

export const MAX_FOLDER_FILES = 200;
const GB = 1000 ** 3;
/** The most Cloudflare Stream takes for one video by default. */
export const MAX_FILE_BYTES = 30 * GB;
const MAX_FOLDER_BYTES = 40 * GB;
export const DETAILS_FILE = "lesson.json";
const LANG = /^[a-z]{2}(-[a-z]{2})?$/i;

const ext = (p: string) => p.slice(p.lastIndexOf(".") + 1).toLowerCase();
const stem = (p: string) => {
	const name = p.slice(p.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(0, dot) : name;
};

/** Removes the folder name in front of every path, when all paths share one. */
export function splitFolderName(paths: string[]): { folder: string; paths: string[] } {
	const clean = paths.map((p) => p.replace(/\\/g, "/").replace(/^\/+/, ""));
	const firsts = new Set(clean.map((p) => (p.includes("/") ? p.split("/")[0] : "")));
	if (firsts.size === 1) {
		const [first] = firsts;
		if (first) return { folder: first, paths: clean.map((p) => p.slice(first.length + 1)) };
	}
	return { folder: "", paths: clean };
}

export function analyzeFolder(
	input: FolderFile[],
	opts: { originalLocale: string; supportedLocales: readonly string[]; folder?: string },
): FolderManifest {
	const visible = input.filter((f) => {
		const name = f.path.slice(f.path.lastIndexOf("/") + 1);
		return name && !name.startsWith(".") && name !== "Thumbs.db" && name !== "desktop.ini";
	});
	const split = splitFolderName(visible.map((f) => f.path));
	const files = visible.map((f, i) => ({ path: split.paths[i], size: f.size }));
	const original = opts.originalLocale.toLowerCase();
	const manifest: FolderManifest = {
		folder: opts.folder ?? split.folder,
		originalLocale: original,
		video: null,
		poster: null,
		storyboard: null,
		details: null,
		audio: {},
		captions: {},
		chapters: [],
		ignored: [],
		problems: [],
		fileCount: 0,
		totalBytes: 0,
		files: [],
	};
	const problem = (
		level: ProblemLevel,
		code: FolderProblem["code"],
		message: string,
		path?: string,
	) => manifest.problems.push({ level, code, message, path });

	if (files.length > MAX_FOLDER_FILES) {
		problem("error", "too_many_files", `A folder can have at most ${MAX_FOLDER_FILES} files.`);
	}

	const videos: string[] = [];
	const accept = (f: FolderFile) => {
		if (f.size > MAX_FILE_BYTES)
			problem("error", "file_too_large", "A file can be at most 30 GB.", f.path);
		manifest.files.push(f);
		manifest.totalBytes += f.size;
	};

	for (const f of files) {
		const parts = f.path.split("/");
		const e = ext(f.path);
		const lang = stem(f.path).toLowerCase();
		if (parts.length === 1) {
			if (e === "mp4") {
				videos.push(f.path);
				accept(f);
			} else if (lang === "poster" && e === "webp") {
				manifest.poster = f.path;
				accept(f);
			} else if (lang === "storyboard" && e === "webp") {
				manifest.storyboard = f.path;
				accept(f);
			} else if (f.path.toLowerCase() === DETAILS_FILE) {
				manifest.details = f.path;
				accept(f);
			} else {
				manifest.ignored.push(f.path);
			}
			continue;
		}
		const dir = parts[0].toLowerCase();
		if (parts.length === 2 && dir === "audio" && e === "m4a" && LANG.test(lang)) {
			if (lang === original) {
				problem(
					"warning",
					"original_audio_file",
					"The original language's audio is already in the video, so this file isn't used.",
					f.path,
				);
				manifest.ignored.push(f.path);
			} else if (!opts.supportedLocales.includes(lang)) {
				problem(
					"warning",
					"unsupported_language",
					`The academy doesn't have the language "${lang}".`,
					f.path,
				);
				manifest.ignored.push(f.path);
			} else {
				manifest.audio[lang] = f.path;
				accept(f);
			}
		} else if (parts.length === 2 && dir === "captions" && e === "vtt" && LANG.test(lang)) {
			if (!opts.supportedLocales.includes(lang)) {
				problem(
					"warning",
					"unsupported_language",
					`The academy doesn't have the language "${lang}".`,
					f.path,
				);
				manifest.ignored.push(f.path);
			} else {
				manifest.captions[lang] = f.path;
				accept(f);
			}
		} else if (
			parts.length === 2 &&
			dir === "chapters" &&
			(e === "webp" || e === "png" || e === "jpg" || e === "jpeg")
		) {
			manifest.chapters.push(f.path);
			accept(f);
		} else {
			manifest.ignored.push(f.path);
		}
	}

	if (manifest.totalBytes > MAX_FOLDER_BYTES)
		problem("error", "folder_too_large", "A folder can be at most 40 GB.");
	manifest.chapters.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
	if (videos.length === 0) {
		problem("error", "missing_video", "Add the video: one .mp4 file at the top of the folder.");
	} else if (videos.length > 1) {
		problem(
			"error",
			"multiple_videos",
			"One folder holds one video. This one has more than one .mp4 file.",
		);
	}
	manifest.video = videos[0] ?? null;
	// A video on its own is named after its file.
	if (!manifest.folder && manifest.video) manifest.folder = stem(manifest.video);
	if (!manifest.captions[original]) {
		problem(
			"warning",
			"missing_original_captions",
			`There's no captions/${original}.vtt, so the academy makes these captions from the video's sound. You can fix them before you publish.`,
		);
	}
	for (const lang of Object.keys(manifest.audio)) {
		if (!manifest.captions[lang]) {
			problem(
				"warning",
				"audio_without_captions",
				`audio/${lang}.m4a has no captions/${lang}.vtt, so the tutor can't learn that language's version.`,
				manifest.audio[lang],
			);
		}
	}
	for (const path of manifest.ignored) {
		if (!manifest.problems.some((p) => p.path === path)) {
			problem(
				"warning",
				"ignored_file",
				"Not part of the folder format, so it's skipped.",
				path,
			);
		}
	}
	manifest.fileCount = manifest.files.length;
	return manifest;
}

export function folderErrors(manifest: FolderManifest): FolderProblem[] {
	return manifest.problems.filter((p) => p.level === "error");
}

/** A readable chapter title from a thumbnail's file name: "live-now.webp" → "Live now". */
export function chapterTitleFromFile(path: string): string {
	const words = stem(path)
		.replace(/^\d+[-_. ]*/, "")
		.replace(/[-_]+/g, " ")
		.trim();
	return words ? words.charAt(0).toUpperCase() + words.slice(1) : stem(path);
}

export const CONTENT_TYPES: Record<string, string> = {
	mp4: "video/mp4",
	m4a: "audio/mp4",
	vtt: "text/vtt; charset=utf-8",
	webp: "image/webp",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	json: "application/json",
	// Logos, certificates and images from before the asset library.
	svg: "image/svg+xml",
	gif: "image/gif",
	ico: "image/x-icon",
	pdf: "application/pdf",
};

export function contentTypeFor(path: string): string {
	return CONTENT_TYPES[ext(path)] ?? "application/octet-stream";
}
