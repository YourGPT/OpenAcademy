/**
 * Where caption lines go in time: for Add line, the timeline and the time fields. A change never
 * makes two lines overlap, and lines that weren't touched keep their exact times. Pure.
 */
import type { Cue } from "@server/lib/vtt";

export interface Line extends Cue {
	key: number;
	/** The line this one took time from, to give back when it moves or goes. */
	took?: { key: number; cut: number; end: number };
}

/** A shorter line can't be read, or taken hold of. */
export const MIN_LENGTH = 0.3;
const NEW_LENGTH = 3;

const tenth = (t: number) => Math.round(t * 10) / 10;
/** Without the last digits that adding up times leaves behind. */
const exact = (t: number) => Math.round(t * 1000) / 1000;
const between = (t: number, low: number, high: number) => Math.max(low, Math.min(high, t));

/** The free time around a line. Lines that overlap already stay where they are. */
function room(lines: Line[], line: Line, videoEnd: number) {
	const i = lines.indexOf(line);
	return {
		from: Math.min(lines[i - 1]?.end ?? 0, line.start),
		to: Math.max(lines[i + 1]?.start ?? videoEnd, line.end),
	};
}

/**
 * Gives a line back the time that another one took, up to where that one is now. Not when its end
 * was changed since.
 */
function giveBack(lines: Line[], took: Line["took"], until: number): Line[] {
	return lines.map((l) =>
		took && l.key === took.key && l.end === took.cut
			? { ...l, end: Math.max(l.end, Math.min(took.end, until)) }
			: l,
	);
}

/** Puts a line in its new place, and lets go of the time it no longer needs. */
function swap(lines: Line[], line: Line): Line[] {
	const { took } = line;
	const next = giveBack(lines, took, line.start);
	const from = lines.find((l) => l.key === took?.key);
	const cut = next.find((l) => l.key === took?.key)?.end;
	const moved =
		took && cut !== undefined && from?.end === took.cut
			? { ...line, took: { ...took, cut } }
			: line;
	return next.map((l) => (l.key === line.key ? moved : l));
}

/** Takes a line out. The one it was put on gets its time back. */
export function removeLine(lines: Line[], key: number): Line[] {
	const line = lines.find((l) => l.key === key);
	const rest = lines.filter((l) => l !== line);
	const after = rest.find((l) => l.start > (line?.start ?? 0));
	return giveBack(rest, line?.took, after?.start ?? Number.POSITIVE_INFINITY);
}

/** Puts a line in, or back. The one it takes time from makes room again. */
export const putLine = (lines: Line[], line: Line): Line[] =>
	[
		...lines.map((l) =>
			l.key === line.took?.key && l.end > line.start ? { ...l, end: line.start } : l,
		),
		line,
	].sort((a, b) => a.start - b.start);

/** What gets saved: every line with words. */
export const withoutEmpty = (lines: Line[]): Line[] =>
	lines.reduce((all, l) => (l.text.trim() ? all : removeLine(all, l.key)), lines);

/**
 * Adds an empty line at a moment. Where a line is showing already, that one makes room: it ends
 * where the new one starts. Null when there's no room up to the end of the video.
 */
export function addLine(lines: Line[], at: number, key: number, videoEnd: number): Line[] | null {
	let start = tenth(Math.max(0, at));
	for (;;) {
		if (start > videoEnd - MIN_LENGTH) return null;
		const here = lines.find((l) => l.start <= start && start < l.end);
		if (here) {
			const fits = (t: number) => t - here.start >= MIN_LENGTH && here.end - t >= MIN_LENGTH;
			const cut = [start, tenth((here.start + here.end) / 2)].find(fits);
			if (cut === undefined) {
				start = here.end;
				continue;
			}
			return lines.flatMap((l) =>
				l === here
					? [
							{ ...l, end: cut },
							{
								key,
								start: cut,
								end: l.end,
								text: "",
								took: { key: l.key, cut, end: l.end },
							},
						]
					: [l],
			);
		}
		const next = lines.find((l) => l.start > start);
		if (next && next.start - start < MIN_LENGTH) {
			start = next.start;
			continue;
		}
		const end = Math.min(start + NEW_LENGTH, next?.start ?? videoEnd, videoEnd);
		return [...lines, { key, start, end, text: "" }].sort((a, b) => a.start - b.start);
	}
}

/** Moves a line, as far as the lines around it leave room. */
export function moveLine(lines: Line[], key: number, start: number, videoEnd: number): Line[] {
	const line = lines.find((l) => l.key === key);
	if (!line) return lines;
	const length = line.end - line.start;
	const { from, to } = room(lines, line, videoEnd);
	const at = between(tenth(start), from, to - length);
	return swap(lines, { ...line, start: exact(at), end: exact(at + length) });
}

/** Moves one end of a line, as far as the line next to it. */
export function resizeLine(
	lines: Line[],
	key: number,
	edge: "start" | "end",
	to: number,
	videoEnd: number,
): Line[] {
	const line = lines.find((l) => l.key === key);
	if (!line) return lines;
	const free = room(lines, line, videoEnd);
	return swap(
		lines,
		edge === "start"
			? { ...line, start: between(tenth(to), free.from, line.end - MIN_LENGTH) }
			: { ...line, end: between(tenth(to), line.start + MIN_LENGTH, free.to) },
	);
}

/**
 * Gives a line the start someone chose, anywhere in the video. It keeps its end when that still
 * fits, else its length. Null when another line starts there.
 */
export function startLineAt(
	lines: Line[],
	key: number,
	at: number,
	videoEnd: number,
): Line[] | null {
	const line = lines.find((l) => l.key === key);
	const start = tenth(at);
	if (!line || start < 0 || start > videoEnd - MIN_LENGTH) return null;
	const others = removeLine(lines, key);
	if (others.some((l) => Math.abs(l.start - start) < MIN_LENGTH)) return null;
	const next = others.find((l) => l.start > start);
	const stays = start <= line.end - MIN_LENGTH && (!next || next.start >= line.end);
	const end = Math.min(
		stays ? line.end : exact(start + (line.end - line.start)),
		next?.start ?? videoEnd,
		Math.max(videoEnd, line.end),
	);
	const on = others.find((l) => l.start < start && l.end > start);
	const took = on ? { key: on.key, cut: start, end: on.end } : undefined;
	return putLine(others, { ...line, start, end, took });
}

/** "0:05.2", for times that matter to a tenth of a second. */
export function formatTenths(seconds: number): string {
	const t = Math.max(0, Math.round(seconds * 10));
	const [h, m, s] = [Math.floor(t / 36_000), Math.floor(t / 600) % 60, (t % 600) / 10];
	const sec = s.toFixed(1).padStart(4, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
