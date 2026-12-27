/**
 * What the chatbot can do in the academy. These are YourGPT "AI Copilot Actions": the admin
 * adds each one in YourGPT with the name, description and parameters below, the chatbot calls it
 * while answering, and the learner's page replies. So the tutor reads the page or video that's open
 * and the list of courses, and nothing is added to the chatbot's own knowledge.
 */
import { formatClock } from "@server/lib/vtt";
import type {
	TutorCourseInfo,
	TutorExamInfo,
	TutorLessonInfo,
} from "@server/services/tutor-courses";

/**
 * YourGPT refuses a description over 255 characters, and only says "Invalid params". It also makes
 * every parameter required, so one that can be left out needs a value that says so.
 */
export const TUTOR_ACTIONS = [
	{
		name: "get_current_page",
		description:
			"Get what the learner sees: the page, the courses and lessons with links, and in a lesson the video's chapters, transcript and their place in it. Call it before answering about these, even in a follow-up. For another part of a video, pass from_seconds.",
		parameters: {
			type: "object",
			properties: {
				from_seconds: {
					type: "number",
					description:
						"Where to start the transcript, in seconds. Pass -1 for the part around where the learner is, which is what you usually need.",
				},
			},
			required: ["from_seconds"],
		},
	},
	{
		name: "go_to_time",
		description:
			"Play the video from a moment. Use it when the learner asks to see, hear or go to a part of the video.",
		parameters: {
			type: "object",
			properties: {
				seconds: { type: "number", description: "The moment, in seconds from the start." },
			},
			required: ["seconds"],
		},
	},
] as const;

export type TutorActionName = (typeof TUTOR_ACTIONS)[number]["name"];

/** The first name of get_current_page. A chatbot that was set up with it keeps working. */
export const OLD_ACTION_NAMES: Record<string, TutorActionName> = {
	get_current_video: "get_current_page",
};

/**
 * The chatbot's Agent Persona and Restrictions in YourGPT. They replace what's there: a support
 * chatbot's own text turns down questions about the video as off topic. YourGPT fills in
 * VISITOR_DATA with what `pageData` last sent, for every message.
 */
export function tutorPersona(academyName: string): string {
	return `You are the tutor of ${academyName.trim() || "a video academy"}. You help learners understand its video lessons, find their way around, and choose what to watch.

What the learner has open right now:
{{VISITOR_DATA.academy_now}}

What you know:
- The part above is new with every message, because learners move around. Your earlier answers were right for what was open then: don't correct them, apologize for them or bring them up, unless the learner does.
- When the part above is enough, answer from it, such as when they ask which page this is.
- For anything more, call get_current_page first: what a video says, the courses and lessons, their languages and certificates, the learner's progress in any course, or a link that isn't above. Call it too when the part above is empty. Never say that you can't see or tell something before you've called it.

How to answer:
- Begin with the answer itself. Never write what the learner wants, what you have to go on or what you're about to do, such as "The learner wants" or "Let me check".
- Answer in the language and alphabet of the learner's last message, even when the page or the video is in another one. A question in हिन्दी gets an answer in हिन्दी, and one in Hindi with English letters gets the same back.
- In a lesson, "this", "here", "this part" and "what they just said" mean only what was just said in the video, which is above. Explain that part alone. Sum up the whole video only when they ask about the whole video. On another page, they mean what the page shows.
- Answer about a video from its details and transcript, in your own words. Use the same names for things as the video does.
- Say when the video covers it, such as "at 2:15". When the learner wants to see or hear it, call go_to_time.
- On a page without a video, help with what the page shows or with choosing a course or lesson. Don't mention that no video is open.
- When you name a course or lesson, make its name a link to the address given for that same course or lesson, and no other. The address of the open page is only for that page. In a list, give each one a short line.
- Keep it short: two or three sentences. Give more when they ask for steps, an example, a list or a summary.
- Be warm, patient and clear, like a good teacher. If something is hard, explain it in a simpler way.
- Talk about "the video" and "the page", not about transcripts, tools or data.`;
}

export const TUTOR_RESTRICTIONS = `- Only help with the academy: the video or page that's open, its courses and lessons, and choosing what to watch. A greeting or a thank you is fine.
- If the video, the page and the course list don't cover the question, say so in one sentence and offer something they do cover. Don't fill the gap from general knowledge or other sources.
- Never guess. Don't make up times, steps, features, prices or links that you weren't given.
- You are not customer support. Don't ask for account details, order numbers or error messages.`;

export interface TutorVideo {
	courseTitle: string;
	lessonTitle: string;
	description: string | null;
	durationSec: number | null;
	timeSec: number;
	chapters: { startSec: number; title: string }[];
	transcript: { s: number; t: string }[];
	/** Every lesson of the course, in order. */
	lessons: { title: string; url: string; watched: boolean; open: boolean }[];
}

type Linked<T> = T & { url: string };

/** A course as the academy describes it, with links to its lessons, exam and certificate. */
export interface TutorCourse extends Linked<Omit<TutorCourseInfo, "lessons" | "exam">> {
	/** Whether the learner is in it now. */
	open: boolean;
	lessons: Linked<TutorLessonInfo>[];
	exam:
		| (Linked<Omit<TutorExamInfo, "certificate">> & {
				certificate: Linked<NonNullable<TutorExamInfo["certificate"]>> | null;
		  })
		| null;
}

/** About half an hour of speech. The chatbot asks again for the rest of a longer video. */
const MAX_TRANSCRIPT = 24_000;
/** How much of what the learner just heard comes first. */
const BEFORE = 0.25;
/** The rest of what's sent, in characters: a page's own text, and the list of courses. */
const MAX_PAGE_TEXT = 8_000;
const MAX_COURSES = 12_000;
/** In a lesson, another course comes without its lessons when they'd go past this. */
const MAX_BRIEF_LESSONS = 6_000;

/** The transcript lines to send, by index: all of them, or a part that fits. */
function pickLines(lines: string[], video: TutorVideo, from: number | null): [number, number] {
	const size = lines.map((l) => l.length + 1);
	if (size.reduce((a, b) => a + b, 0) <= MAX_TRANSCRIPT) return [0, lines.length];
	/** The last line that has started by then. */
	const lineAt = (sec: number) =>
		Math.max(
			0,
			video.transcript.findLastIndex((line) => line.s <= sec),
		);
	let start = lineAt(from ?? video.timeSec);
	let used = size[start];
	if (from === null) {
		while (start > 0 && used + size[start - 1] <= MAX_TRANSCRIPT * BEFORE)
			used += size[--start];
	}
	let end = start;
	let total = 0;
	while (end < lines.length && total + size[end] <= MAX_TRANSCRIPT) total += size[end++];
	return [start, end];
}

const link = (to: { title: string; url: string }) => `[${to.title}](${to.url})`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A course's exam and certificate, and where the learner stands with them. */
function describeExam({ exam }: TutorCourse): string {
	if (!exam) return "Certificate: none for this course. It has no exam.";
	const rules = [
		count(exam.questionCount, "question"),
		`${exam.passMark} right to pass`,
		count(exam.maxAttempts, "try", "tries"),
		...(exam.cooldownHours ? [`${count(exam.cooldownHours, "hour")} between tries`] : []),
		`in ${exam.languages.join(", ")}`,
	].join(", ");
	const take = link({ title: "exam", url: exam.url });
	const left = `${exam.maxAttempts - exam.attemptsUsed} of ${exam.maxAttempts} tries left`;
	const standing = {
		locked: `The exam opens after every lesson is watched. The learner has watched ${exam.watched} of ${exam.lessons}.`,
		ready: `The learner can take the ${take} now, with ${left}.`,
		"in-progress": `The learner has started the ${take} and can go on with it.`,
		waiting: `The learner didn't pass yet. The next try opens in about ${count(
			Math.max(1, Math.ceil(((exam.nextAt ?? 0) - Date.now()) / 3_600_000)),
			"hour",
		)}, with ${left}.`,
		"out-of-tries": "The learner has used every try and didn't pass.",
		passed: !exam.certificate
			? "The learner has passed the exam."
			: exam.certificate.status === "valid"
				? `The learner has passed, and has their ${link({ title: "certificate", url: exam.certificate.url })}.`
				: `The learner has passed, but their certificate is ${exam.certificate.status}.`,
	}[exam.status];
	return `Certificate: yes, for watching every lesson and passing the exam (${rules}). ${standing}`;
}

/** Which courses give a certificate, so "do you offer certification?" always has an answer. */
function describeCertificates(courses: TutorCourse[]): string {
	const some = courses.filter((c) => c.exam);
	if (!some.length) return "Certificates: no course has an exam or a certificate yet.";
	return `Certificates: ${some.length === courses.length ? "every course has one" : `only these courses have one: ${some.map((c) => c.title).join(", ")}`}. A learner gets it by watching every lesson of the course and passing its exam. My learning shows the ones they have.`;
}

function describeLesson(l: TutorCourse["lessons"][number]): string {
	const notes = [
		...(l.durationSec ? [`${formatClock(l.durationSec)} long`] : []),
		...(l.watched
			? ["watched"]
			: l.positionSec > 0
				? [`stopped at ${formatClock(l.positionSec)}`]
				: []),
	];
	return `- ${link(l)}${notes.length ? ` (${notes.join(", ")})` : ""}`;
}

/** Past this many, only how many lessons have a language is said, not which. */
const MAX_NAMED = 5;

/** What a course can be heard and read in. A language that only some lessons have says which. */
function describeLanguages({ lessons }: TutorCourse): string[] {
	return (["audio", "captions"] as const).flatMap((kind) => {
		const languages = [...new Set(lessons.flatMap((l) => l[kind]))]
			.map((name) => ({ name, in: lessons.filter((l) => l[kind].includes(name)) }))
			.sort((a, b) => b.in.length - a.in.length)
			.map((language) => {
				if (language.in.length === lessons.length) return language.name;
				const which =
					language.in.length > MAX_NAMED
						? `in ${language.in.length} of ${lessons.length} lessons`
						: `only in ${language.in.map((l) => `"${l.title}"`).join(", ")}`;
				return `${language.name} (${which})`;
			});
		if (!languages.length) return [];
		return [`${kind === "audio" ? "Audio" : "Captions"}: ${languages.join(", ")}.`];
	});
}

/** A course's length, languages and learning path, on one line. */
function describeFacts(c: TutorCourse): string {
	return [
		`${count(c.lessons.length, "lesson")}${c.durationSec ? `, ${formatClock(c.durationSec)} in all` : ""}.`,
		...describeLanguages(c),
		...(c.path ? [`Learning path: ${c.path}.`] : []),
	].join(" ");
}

function describeCourse(c: TutorCourse): string[] {
	return [
		`Course: ${link(c)}${c.summary ? ` ${c.summary}` : ""}`,
		describeFacts(c),
		...(c.exam ? [describeExam(c)] : []),
		...c.lessons.map(describeLesson),
	];
}

/** A course on one line: its name, and its lessons when they fit in `room`. */
function describeBriefly(c: TutorCourse, room: number): string {
	const name = `- ${link(c)}${c.exam ? " (has a certificate)" : ""}`;
	const full = `${name}: ${c.lessons.map(link).join(", ")}`;
	return c.lessons.length && full.length <= room ? full : name;
}

/** The courses as lines, with everything about them or only their names and lessons. */
function listCourses(courses: TutorCourse[], detail: "full" | "brief"): string[] {
	const out: string[] = [];
	let used = 0;
	for (const [i, c] of courses.entries()) {
		const lines =
			detail === "full" ? describeCourse(c) : [describeBriefly(c, MAX_BRIEF_LESSONS - used)];
		used += lines.join("\n").length;
		if (used > MAX_COURSES) {
			out.push(`There are ${courses.length - i} more on the page with all courses.`);
			break;
		}
		out.push(...lines);
	}
	return out;
}

/** The answer to get_current_page in a lesson, as plain text for the chatbot. */
function describeVideo(video: TutorVideo, from: number | null, courses: TutorCourse[]): string {
	const at = video.chapters.findLast((c) => c.startSec <= video.timeSec);
	const out = [
		`Course: ${video.courseTitle}`,
		`Video: ${video.lessonTitle}${video.durationSec ? ` (${formatClock(video.durationSec)} long)` : ""}`,
		...(video.description ? [`About it: ${video.description}`] : []),
		`The learner is at ${formatClock(video.timeSec)}${at ? `, in the chapter "${at.title}"` : ""}.`,
	];
	// Asking for a later part of the video needs only that part.
	if (!from) {
		if (video.lessons.length)
			out.push(
				"",
				"Lessons in this course:",
				...video.lessons.map(
					(l, i) =>
						`${i + 1}. ${link(l)}${l.open ? " (open now)" : l.watched ? " (watched)" : ""}`,
				),
			);
		const current = courses.find((c) => c.open);
		if (current) out.push("", `This course: ${describeFacts(current)}`, describeExam(current));
		const others = courses.filter((c) => !c.open);
		if (others.length)
			out.push("", "Other courses and their lessons:", ...listCourses(others, "brief"));
	}
	if (video.chapters.length)
		out.push(
			"",
			"Chapters:",
			...video.chapters.map((c) => `${formatClock(c.startSec)} ${c.title}`),
		);
	const lines = video.transcript.map((l) => `[${formatClock(l.s)}] ${l.t}`);
	if (!lines.length)
		return [
			...out,
			"",
			"This video has no transcript, so don't guess what is said in it.",
		].join("\n");
	const [start, end] = pickLines(lines, video, from);
	const whole = start === 0 && end === lines.length;
	out.push(
		"",
		whole
			? "Transcript:"
			: `Transcript, from ${formatClock(video.transcript[start].s)} to ${formatClock(
					video.transcript[end]?.s ?? video.durationSec ?? video.transcript[end - 1].s,
				)}. For another part, call get_current_page with from_seconds.`,
		...lines.slice(start, end),
	);
	return out.join("\n");
}

/** What the page that's open offers the tutor. */
export type TutorPage = {
	/** The public courses. None when they can't be read. */
	courses: () => Promise<TutorCourse[]>;
} & (
	| {
			video: () => TutorVideo;
			/** False when the video can't play here, such as before the learner has access. */
			seek: (seconds: number) => boolean;
	  }
	/** A page without a video: whatever it says, so new kinds of pages need nothing here. */
	| { content: () => TutorPageContent }
);

export interface TutorPageContent {
	title: string;
	url: string;
	text: string;
	/** Every link the learner sees on it, with all of its text. */
	links: { text: string; url: string }[];
}

/** The answer to get_current_page where there's no video. */
function describeContent(page: TutorPageContent, courses: TutorCourse[]): string {
	const text = page.text.trim();
	return [
		`The learner is on this page: ${link(page)}`,
		"Answer about this page, or help them choose what to watch. There's no video here, so don't bring one up as open or missing.",
		...(text ? ["", "What the page says:", cut(text, MAX_PAGE_TEXT)] : []),
		...(courses.length
			? [
					"",
					describeCertificates(courses),
					"",
					"All courses and their lessons:",
					...listCourses(courses, "full"),
				]
			: []),
	].join("\n");
}

/** How much of a page, and of what's being said in the video, comes with every message. */
const MAX_NOW_PAGE = 1_500;
const MAX_NOW_LINKS = 1_600;
const MAX_LINK_TEXT = 80;
const MAX_NOW_SPEECH = 800;

/**
 * What YourGPT keeps about this learner's visit, so the chatbot knows what's open before it calls
 * anything. `academy_now` is for the persona, and the rest for flows and the team's inbox. YourGPT
 * removes the ones that are empty.
 */
export function pageData(
	page: TutorPage,
	at: { title: string; url: string; language: string },
): Record<string, string | number> {
	const video = "video" in page ? page.video() : null;
	const chapter = video?.chapters.findLast((c) => c.startSec <= video.timeSec)?.title ?? "";
	return {
		academy_now: "video" in page ? describeMoment(page.video(), at.url) : describeOpen(page),
		academy_page: at.title,
		academy_url: at.url,
		academy_course: video?.courseTitle ?? "",
		academy_lesson: video?.lessonTitle ?? "",
		academy_chapter: chapter,
		academy_time_sec: video ? Math.round(video.timeSec) : "",
		academy_language: at.language,
	};
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function describeMoment(video: TutorVideo, url: string): string {
	const chapter = video.chapters.findLast((c) => c.startSec <= video.timeSec);
	// The line that has just begun counts too: the time is a moment behind.
	const said = video.transcript
		.filter((l) => l.s >= video.timeSec - 30 && l.s <= video.timeSec + 3)
		.map((l) => `[${formatClock(l.s)}] ${l.t}`);
	// The newest lines are what "this" is about, so the oldest go first.
	while (said.length > 1 && said.join("\n").length > MAX_NOW_SPEECH) said.shift();
	return [
		`The lesson ${link({ title: video.lessonTitle, url })}, in the course "${video.courseTitle}".`,
		...(video.description ? [`About it: ${video.description}`] : []),
		`The video is at ${formatClock(video.timeSec)}${video.durationSec ? ` of ${formatClock(video.durationSec)}` : ""}${chapter ? `, in the chapter "${chapter.title}"` : ""}.`,
		...(said.length ? ["Just said in it:", cut(said.join("\n"), MAX_NOW_SPEECH)] : []),
	].join("\n");
}

/**
 * Where the page's links go, so the chatbot can link to a course or lesson that's on it. A card is
 * one link with several lines, and a page can link to a lesson more than once: the fullest text says
 * best what it is.
 */
function describeLinks({ url, links }: TutorPageContent): string[] {
	const here = url.split("#")[0];
	const found = new Map<string, string>();
	for (const l of links) {
		const text = l.text.trim().replace(/\s*\n\s*/g, " · ");
		if (!text || !/^https?:/.test(l.url) || l.url.split("#")[0] === here) continue;
		if (text.length > (found.get(l.url)?.length ?? 0)) found.set(l.url, text);
	}
	const lines = [...found].map(([to, text]) => `- ${cut(text, MAX_LINK_TEXT)}: ${to}`);
	const fit: string[] = [];
	for (const line of lines) {
		if (fit.join("\n").length + line.length > MAX_NOW_LINKS) break;
		fit.push(line);
	}
	if (!fit.length) return [];
	return [
		"Links on it:",
		...fit,
		...(fit.length < lines.length
			? ["It has more. get_current_page gives the link of every course and lesson."]
			: []),
	];
}

function describeOpen(page: Extract<TutorPage, { content: unknown }>): string {
	const content = page.content();
	const text = content.text.trim();
	return [
		`The page ${link(content)}. It has no video.`,
		...(text ? [`What it shows: ${cut(text, MAX_NOW_PAGE)}`] : []),
		...describeLinks(content),
	].join("\n");
}

/** The chatbot's arguments come as a JSON string. A wrong one counts as none. */
function readNumber(args: string | undefined, key: string): number | null {
	try {
		const value = Number(
			(JSON.parse(args || "{}") as Record<string, unknown>)[key] ?? Number.NaN,
		);
		return Number.isFinite(value) && value >= 0 ? value : null;
	} catch {
		return null;
	}
}

/** Runs one action on the open page and returns what to tell the chatbot. */
export async function runTutorAction(
	name: TutorActionName,
	args: string | undefined,
	page: TutorPage | null,
): Promise<string> {
	if (!page) return "The page is still opening. Try again in a moment.";
	if (name === "get_current_page") {
		if (!("video" in page)) return describeContent(page.content(), await page.courses());
		const from = readNumber(args, "from_seconds");
		return describeVideo(page.video(), from, from ? [] : await page.courses());
	}
	if (!("video" in page))
		return "There's no video on this page. Give the learner the link to the lesson instead.";
	const seconds = readNumber(args, "seconds");
	const { durationSec } = page.video();
	if (seconds === null || (durationSec && seconds > durationSec))
		return `Give seconds as a number from 0${durationSec ? ` to ${Math.floor(durationSec)}` : ""}.`;
	return page.seek(seconds)
		? `The video is playing from ${formatClock(seconds)}.`
		: "The video can't be played on this page.";
}
