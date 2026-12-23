/** A small WebVTT reader: enough for transcripts, the tutor's knowledge and search. */

export interface Cue {
	start: number;
	end: number;
	text: string;
}

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/;

export function parseTimestamp(value: string): number | null {
	const m = TIME.exec(value.trim());
	if (!m) return null;
	const [, h, min, sec, ms] = m;
	return (
		Number(h ?? 0) * 3600 + Number(min) * 60 + Number(sec) + Number(ms.padEnd(3, "0")) / 1000
	);
}

const decode = (s: string) =>
	s
		.replace(/<[^>]+>/g, "")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&nbsp;/g, " ")
		.replace(/&lrm;|&rlm;/g, "")
		.replace(/\s+/g, " ")
		.trim();

export function parseVtt(source: string): Cue[] {
	const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const cues: Cue[] = [];
	for (const block of text.split(/\n{2,}/)) {
		const lines = block.split("\n").filter((l) => l.trim() !== "");
		const timing = lines.findIndex((l) => l.includes("-->"));
		if (timing === -1) continue;
		const [from, rest] = lines[timing].split("-->");
		const start = parseTimestamp(from);
		const end = parseTimestamp(rest.trim().split(/\s+/)[0] ?? "");
		if (start === null || end === null) continue;
		const body = decode(lines.slice(timing + 1).join(" "));
		if (body) cues.push({ start, end, text: body });
	}
	return cues;
}

/** Transcript lines for the page: consecutive cues merged into sentences of reasonable length. */
export function transcriptFromCues(cues: Cue[], maxChars = 220): { s: number; t: string }[] {
	const lines: { s: number; t: string }[] = [];
	let current: { s: number; t: string } | null = null;
	for (const cue of cues) {
		if (!current) {
			current = { s: Math.round(cue.start * 10) / 10, t: cue.text };
		} else if (current.t.length + cue.text.length < maxChars && !/[.!?。؟।]$/.test(current.t)) {
			current.t = `${current.t} ${cue.text}`;
		} else {
			lines.push(current);
			current = { s: Math.round(cue.start * 10) / 10, t: cue.text };
		}
	}
	if (current) lines.push(current);
	return lines;
}

/** Plain text, one cue per line, for the chatbot's knowledge. */
export function plainText(cues: Cue[]): string {
	return cues.map((c) => c.text).join("\n");
}

export function formatClock(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = String(s % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "1:40" or "0:18" → seconds. */
export function parseClock(value: string): number | null {
	const parts = value
		.trim()
		.split(":")
		.map((p) => Number(p));
	if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
	return parts.reduce((acc, n) => acc * 60 + n, 0);
}
