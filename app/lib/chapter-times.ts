/**
 * Finds when each chapter of an uploaded video starts. The folder has one image per chapter and
 * no times, so:
 *
 * 1. each image is looked for among frames of the video, which gives the chapters' order (the
 *    image is usually from the middle of its chapter, not its start);
 * 2. the start is where the captions say the chapter's title, between the previous chapter's
 *    image and its own; without that, the biggest change of picture there.
 *
 * It's all or nothing: if any image has no clear match, the times stay estimates. The top half is
 * pure; `findChapterTimes` reads the video in the browser.
 */
import { type Cue, parseVtt } from "@server/lib/vtt";

/** Frames are compared small and in color. */
const WIDTH = 32;
const HEIGHT = 18;
/** Average difference per color value (0 to 255) that still counts as the same picture. */
const SAME = 8;

export type Pixels = ArrayLike<number>;
export interface Frame {
	time: number;
	pixels: Pixels;
}
export interface ChapterImage {
	file: string;
	title: string;
	pixels: Pixels;
}
export interface FoundChapter {
	file: string;
	startSec: number;
}

function difference(a: Pixels, b: Pixels): number {
	let sum = 0;
	for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
	return sum / Math.max(1, a.length);
}

/**
 * The stretch of video that shows an image (a still picture can stay for a while), or null when
 * nothing stands out as the same picture.
 */
export function matchFrame(frames: Frame[], image: Pixels): { from: number; to: number } | null {
	if (!frames.length) return null;
	const scores = frames.map((f) => difference(f.pixels, image));
	const best = Math.min(...scores);
	const middle = [...scores].sort((a, b) => a - b)[Math.floor(scores.length / 2)];
	if (best > SAME || best * 2 > middle) return null;
	let first = scores.indexOf(best);
	let last = first;
	while (first > 0 && scores[first - 1] <= best + 1) first--;
	while (last < scores.length - 1 && scores[last + 1] <= best + 1) last++;
	return { from: frames[first].time, to: frames[last].time };
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** When the captions first say `title` after `from`, up to `to`. It may run across cues. */
export function titleSpokenAt(
	cues: Pick<Cue, "start" | "text">[],
	title: string,
	from: number,
	to: number,
): number | null {
	const wanted = words(title);
	if (!wanted.length) return null;
	const said = cues.flatMap((c) => words(c.text).map((word) => ({ word, at: c.start })));
	for (let i = 0; i + wanted.length <= said.length; i++) {
		if (said[i].at <= from || said[i].at > to) continue;
		if (wanted.every((w, j) => said[i + j].word === w)) return said[i].at;
	}
	return null;
}

/** The time of the biggest change of picture after `from`, up to `to`. */
function biggestCut(frames: Frame[], from: number, to: number): number {
	let at = to;
	let most = -1;
	for (let i = 1; i < frames.length; i++) {
		if (frames[i].time <= from || frames[i].time > to) continue;
		const change = difference(frames[i].pixels, frames[i - 1].pixels);
		if (change > most) {
			most = change;
			at = frames[i].time;
		}
	}
	return at;
}

/** The chapters in the video's order with whole-second starts, or null if any is unclear. */
export function placeChapters(
	frames: Frame[],
	images: ChapterImage[],
	cues: Pick<Cue, "start" | "text">[],
): FoundChapter[] | null {
	const seen: { image: ChapterImage; from: number; to: number }[] = [];
	for (const image of images) {
		const shown = matchFrame(frames, image.pixels);
		if (!shown) return null;
		seen.push({ image, ...shown });
	}
	seen.sort((a, b) => a.from - b.from);
	const found: FoundChapter[] = [];
	for (const [i, { image, from, to }] of seen.entries()) {
		if (i === 0) {
			found.push({ file: image.file, startSec: 0 });
			continue;
		}
		const previous = seen[i - 1].to;
		if (from <= previous) return null; // two images of the same moment
		const start =
			titleSpokenAt(cues, image.title, previous, to) ?? biggestCut(frames, previous, from);
		const startSec = Math.floor(start);
		if (startSec <= found[i - 1].startSec) return null;
		found.push({ file: image.file, startSec });
	}
	return found;
}

/** Resolves on `event`; rejects on an error, after `ms`, or when `signal` aborts. */
export function once(target: HTMLElement, event: string, ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const end = (fn: () => void) => () => {
			clearTimeout(timer);
			target.removeEventListener(event, ok);
			target.removeEventListener("error", bad);
			signal.removeEventListener("abort", bad);
			fn();
		};
		const ok = end(resolve);
		const bad = end(() => reject(new Error(`No ${event}`)));
		const timer = setTimeout(bad, ms);
		target.addEventListener(event, ok);
		target.addEventListener("error", bad);
		signal.addEventListener("abort", bad);
		if (signal.aborted) bad();
	});
}

/** Reads the video and images in the browser. Null when it can't tell, or takes over a minute. */
export async function findChapterTimes(input: {
	videoUrl: string;
	captionsUrl: string | null;
	chapters: { file: string; url: string; title: string }[];
	signal: AbortSignal;
}): Promise<FoundChapter[] | null> {
	const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
	const canvas = document.createElement("canvas");
	canvas.width = WIDTH;
	canvas.height = HEIGHT;
	const draw = canvas.getContext("2d", { willReadFrequently: true });
	if (!draw) return null;
	draw.imageSmoothingQuality = "high";
	const read = (source: CanvasImageSource): Pixels => {
		draw.drawImage(source, 0, 0, WIDTH, HEIGHT);
		// Without the alpha values, which are all the same.
		return draw.getImageData(0, 0, WIDTH, HEIGHT).data.filter((_, i) => i % 4 !== 3);
	};
	const video = document.createElement("video");
	try {
		const images = await Promise.all(
			input.chapters.map(async (ch) => {
				const img = new Image();
				img.src = ch.url;
				await img.decode();
				return { file: ch.file, title: ch.title, pixels: read(img) };
			}),
		);
		const cues = input.captionsUrl
			? await fetch(input.captionsUrl, { signal })
					.then((r) => (r.ok ? r.text() : ""))
					.then(parseVtt)
					.catch(() => [])
			: [];
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		const loaded = once(video, "loadeddata", 20_000, signal);
		video.src = input.videoUrl;
		await loaded;
		// Twice a second for short videos, at most 240 frames for long ones.
		const step = Math.max(0.5, video.duration / 240);
		const frames: Frame[] = [];
		for (let time = step / 2; time < video.duration; time += step) {
			const seeked = once(video, "seeked", 10_000, signal);
			video.currentTime = time;
			await seeked;
			frames.push({ time, pixels: read(video) });
		}
		return placeChapters(frames, images, cues);
	} catch {
		return null;
	} finally {
		video.removeAttribute("src");
		video.load();
	}
}
