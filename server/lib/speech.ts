/**
 * Turns what the speech model heard into captions. The browser cuts the video's sound into pieces
 * of a few minutes that overlap by a few seconds, because a word at the very edge of a piece can
 * be lost. Here the pieces are joined at a pause inside each overlap, and the words become lines.
 * Pure: no I/O.
 */
import type { Cue } from "./vtt";

export interface SpeechPiece {
	/** File name inside the upload, such as speech/000.m4a. */
	path: string;
	size: number;
	/** Where in the video this piece's sound begins, in seconds. */
	start: number;
	/** The part of the video it's for, without the overlap. */
	from: number;
	to: number;
}

export interface SpokenWord {
	text: string;
	start: number;
	end: number;
}

/** The parts of the model's answer that are used. */
export interface SpeechResult {
	segments?: {
		start: number;
		end: number;
		text?: string;
		no_speech_prob?: number;
		avg_logprob?: number;
		words?: { word: string; start: number; end: number }[];
	}[];
}

/** The words of one piece, timed from the start of the video. */
export function wordsOf(piece: SpeechPiece, result: SpeechResult): SpokenWord[] {
	const words: SpokenWord[] = [];
	for (const s of result.segments ?? []) {
		// Whisper invents words for music and silence. These are the limits it uses itself.
		if ((s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -1) continue;
		const list = s.words?.length
			? s.words
			: [{ word: ` ${s.text ?? ""}`, start: s.start, end: s.end }];
		for (const w of list) {
			// A letter cut in half comes back as U+FFFD.
			const text = w.word.replace(/\uFFFD/g, "");
			if (!text.trim() || !Number.isFinite(w.start)) continue;
			const start = piece.start + w.start;
			words.push({ text, start, end: Math.max(start, piece.start + (w.end ?? w.start)) });
		}
	}
	return words;
}

/** The model sometimes gets stuck and writes one line again and again. */
export function isStuck(result: SpeechResult): boolean {
	const lines = (result.segments ?? []).map((s) => s.text?.trim().toLowerCase() ?? "");
	return lines.some((t, i) => t && t === lines[i + 1] && t === lines[i + 2]);
}

const middle = (w: SpokenWord) => (w.start + w.end) / 2;

/** The longest pause in the overlap of two pieces, where no word is cut in half. */
function seam(words: SpokenWord[], from: number, to: number): number {
	const near = words.filter((w) => w.end > from && w.start < to);
	let best = (from + to) / 2;
	let longest = 0;
	for (let i = 1; i < near.length; i++) {
		const pause = near[i].start - near[i - 1].end;
		if (pause > longest) {
			longest = pause;
			best = near[i - 1].end + pause / 2;
		}
	}
	return best;
}

const same = (a: string, b: string) => {
	const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
	return plain(a) !== "" && plain(a) === plain(b);
};

/** All pieces' words as one list. `pieces` and `results` are in the video's order. */
export function joinPieces(pieces: SpeechPiece[], results: SpeechResult[]): SpokenWord[] {
	let joined: SpokenWord[] = [];
	for (const [i, piece] of pieces.entries()) {
		const words = wordsOf(piece, results[i] ?? {});
		if (i === 0) {
			joined = words;
			continue;
		}
		const cut = seam(joined, piece.start, piece.from + (piece.from - piece.start));
		joined = joined.filter((w) => middle(w) < cut);
		let rest = words.filter((w) => middle(w) >= cut);
		// The two pieces can time one word a little differently and both keep it.
		const last = joined.at(-1);
		if (last && rest[0] && same(last.text, rest[0].text) && rest[0].start - last.end < 0.15)
			rest = rest.slice(1);
		joined.push(...rest);
	}
	return joined;
}

/** About two short lines on a phone, which can be read in the time they show. */
const LINE_CHARS = 84;
const LINE_SECONDS = 7;
const PAUSE = 0.8;
const SENTENCE_END = /[.!?。؟।]["'”’)]*$/;
const CLAUSE_END = /[,;:،]["'”’)]*$/;

/** Caption lines: they break at pauses and sentences, or at a comma when they get long. */
export function cuesFromWords(words: SpokenWord[]): Cue[] {
	const cues: Cue[] = [];
	let line: SpokenWord[] = [];
	const text = (list: SpokenWord[]) =>
		list
			.map((w) => w.text)
			.join("")
			.replace(/\s+/g, " ")
			.trim();
	const add = (list: SpokenWord[]) => {
		const t = text(list);
		if (t) cues.push({ start: list[0].start, end: list[list.length - 1].end, text: t });
	};
	for (const word of words) {
		if (line.length && word.start - line[line.length - 1].end > PAUSE) {
			add(line);
			line = [];
		}
		if (
			line.length &&
			(text([...line, word]).length > LINE_CHARS || word.end - line[0].start > LINE_SECONDS)
		) {
			let at = line.length;
			for (let i = line.length - 1; i > line.length / 2; i--) {
				if (CLAUSE_END.test(line[i].text)) {
					at = i + 1;
					break;
				}
			}
			add(line.slice(0, at));
			line = line.slice(at);
		}
		line.push(word);
		// "Dr." or "1." alone isn't a sentence.
		if (SENTENCE_END.test(word.text) && text(line).length >= 20) {
			add(line);
			line = [];
		}
	}
	if (line.length) add(line);
	// Never two at once, and a very short one stays a second when there's room.
	return cues.map((c, i) => {
		const next = cues[i + 1]?.start ?? Number.POSITIVE_INFINITY;
		const end = Math.min(next, Math.max(c.end, c.start + 1));
		return {
			start: Math.round(c.start * 1000) / 1000,
			end: Math.round(Math.max(end, c.start + 0.1) * 1000) / 1000,
			text: c.text,
		};
	});
}
