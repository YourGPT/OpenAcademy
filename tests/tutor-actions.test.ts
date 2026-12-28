/** What the chatbot gets when it calls its actions on the lesson page. */
import { describe, expect, it, vi } from "vitest";
import {
	pageData,
	runTutorAction,
	TUTOR_ACTIONS,
	type TutorCourse,
	type TutorPage,
	type TutorVideo,
	tutorPersona,
} from "../app/lib/tutor-actions";

const short: TutorVideo = {
	courseTitle: "Getting started",
	lessonTitle: "Set up",
	description: "Your first workspace.",
	durationSec: 95,
	timeSec: 42,
	chapters: [
		{ startSec: 0, title: "Intro" },
		{ startSec: 40, title: "Invite" },
	],
	transcript: [
		{ s: 0, t: "Welcome." },
		{ s: 41, t: "Invite your team." },
	],
	lessons: [
		{ title: "Welcome", url: "https://a.test/courses/start/hi", watched: true, open: false },
		{ title: "Set up", url: "https://a.test/courses/start/up", watched: false, open: true },
		{ title: "Next", url: "https://a.test/courses/start/next", watched: false, open: false },
	],
};
const lesson = (
	name: string,
	more: Partial<TutorCourse["lessons"][number]> = {},
): TutorCourse["lessons"][number] => ({
	slug: name,
	title: `Lesson ${name}`,
	url: `https://a.test/courses/c${name}/l${name}`,
	durationSec: 95,
	watched: false,
	positionSec: 0,
	audio: ["English"],
	captions: [],
	...more,
});
const course = (n: number, summary = "", more: Partial<TutorCourse> = {}): TutorCourse => ({
	slug: `c${n}`,
	title: `Course ${n}`,
	summary,
	url: `https://a.test/courses/c${n}`,
	open: false,
	path: null,
	durationSec: 95,
	lessons: [lesson(String(n))],
	exam: null,
	...more,
});
const exam: NonNullable<TutorCourse["exam"]> = {
	status: "locked",
	url: "https://a.test/courses/c1/exam",
	questionCount: 12,
	passMark: 9,
	maxAttempts: 3,
	attemptsUsed: 0,
	cooldownHours: 24,
	watched: 1,
	lessons: 4,
	nextAt: null,
	languages: ["English"],
	certificate: null,
};
/** An hour and a half, a line every five seconds. */
const long: TutorVideo = {
	...short,
	durationSec: 5400,
	timeSec: 3000,
	transcript: Array.from({ length: 1080 }, (_, i) => ({ s: i * 5, t: `Line ${i} `.repeat(8) })),
};
const page = (video: TutorVideo, seek = vi.fn(() => true)): TutorPage => ({
	courses: async () => [
		course(1, "", { title: video.courseTitle, open: true, exam }),
		course(2, "Not needed here.", { exam }),
		course(3),
	],
	video: () => video,
	seek,
});

describe("get_current_page in a lesson", () => {
	it("gives the open video, where the learner is, the transcript and what else to watch", async () => {
		expect(await runTutorAction("get_current_page", undefined, page(short))).toBe(
			[
				"Course: Getting started",
				"Video: Set up (1:35 long)",
				"About it: Your first workspace.",
				'The learner is at 0:42, in the chapter "Invite".',
				"",
				"Lessons in this course:",
				"1. [Welcome](https://a.test/courses/start/hi) (watched)",
				"2. [Set up](https://a.test/courses/start/up) (open now)",
				"3. [Next](https://a.test/courses/start/next)",
				"",
				"This course: 1 lesson, 1:35 in all. Audio: English.",
				"Certificate: yes, for watching every lesson and passing the exam (12 questions, 9 right to pass, 3 tries, 24 hours between tries, in English). The exam opens after every lesson is watched. The learner has watched 1 of 4.",
				"",
				"Other courses and their lessons:",
				"- [Course 2](https://a.test/courses/c2) (has a certificate): [Lesson 2](https://a.test/courses/c2/l2)",
				"- [Course 3](https://a.test/courses/c3): [Lesson 3](https://a.test/courses/c3/l3)",
				"",
				"Chapters:",
				"0:00 Intro",
				"0:40 Invite",
				"",
				"Transcript:",
				"[0:00] Welcome.",
				"[0:41] Invite your team.",
			].join("\n"),
		);
	});

	it("gives the part of a long video around the learner, or from the time asked for", async () => {
		const around = await runTutorAction("get_current_page", "{}", page(long));
		expect(around.length).toBeLessThan(25_000);
		expect(around).toContain("[50:00] Line 600 ");
		expect(around).toContain("[45:00] Line 540 ");
		expect(around).not.toContain("[0:00] Line 0 ");
		expect(around).toMatch(/Transcript, from [\d:]+ to [\d:]+\. For another part/);

		const start = await runTutorAction("get_current_page", '{"from_seconds":0}', page(long));
		expect(start).toContain("Transcript, from 0:00 to ");
		expect(start).toContain("[0:00] Line 0 ");
		expect(start).not.toContain("[50:00]");
		expect(start).toContain("Other courses and their lessons:");
		// A later part comes without the lists again.
		const later = await runTutorAction("get_current_page", '{"from_seconds":600}', page(long));
		expect(later).toContain("[10:00] Line 120 ");
		expect(later).not.toContain("Other courses and their lessons:");

		// YourGPT always sends the parameter: -1 is the part around the learner.
		expect(await runTutorAction("get_current_page", '{"from_seconds":-1}', page(long))).toBe(
			around,
		);

		// Every line can be reached by asking for the part after the last one.
		const seen = new Set<string>();
		let from = 0;
		for (let i = 0; i < 20 && from < 5400; i++) {
			const part = await runTutorAction(
				"get_current_page",
				`{"from_seconds":${from}}`,
				page(long),
			);
			const times = [...part.matchAll(/^\[([\d:]+)\] Line (\d+)/gm)];
			for (const m of times) seen.add(m[2]);
			from = (Number(times.at(-1)?.[2]) + 1) * 5;
		}
		expect(seen.size).toBe(1080);
	});

	it("names the other courses' lessons while there's room, and then only the courses", async () => {
		const many = Array.from({ length: 80 }, (_, i) =>
			course(i, "", { lessons: [lesson(`${i}a`), lesson(`${i}b`)] }),
		);
		const text = await runTutorAction("get_current_page", "{}", {
			...page(short),
			courses: async () => many,
		});
		expect(text).toContain(
			"- [Course 0](https://a.test/courses/c0): [Lesson 0a](https://a.test/courses/c0a/l0a), [Lesson 0b]",
		);
		expect(text).toContain("\n- [Course 79](https://a.test/courses/c79)\n");
		expect(text).not.toContain("Lesson 79a");
		expect(text.length).toBeLessThan(13_000);

		// One with too many lessons keeps the others' in.
		const huge = course(1, "", {
			lessons: Array.from({ length: 300 }, (_, i) => lesson(`${i}x`)),
		});
		const rest = await runTutorAction("get_current_page", "{}", {
			...page(short),
			courses: async () => [huge, course(2)],
		});
		expect(rest).toContain("\n- [Course 1](https://a.test/courses/c1)\n- [Course 2]");
		expect(rest).toContain("[Lesson 2](https://a.test/courses/c2/l2)");
	});

	it("says so when there's no transcript", async () => {
		const none = await runTutorAction(
			"get_current_page",
			"",
			page({ ...short, transcript: [] }),
		);
		expect(none).toContain("no transcript, so don't guess");
	});
});

describe("go_to_time", () => {
	it("plays the video from the moment, and refuses one that isn't in it", async () => {
		const seek = vi.fn(() => true);
		expect(await runTutorAction("go_to_time", '{"seconds":41}', page(short, seek))).toBe(
			"The video is playing from 0:41.",
		);
		expect(await runTutorAction("go_to_time", '{"seconds":"41"}', page(short, seek))).toBe(
			"The video is playing from 0:41.",
		);
		expect(seek.mock.calls).toEqual([[41], [41]]);
		for (const args of ['{"seconds":500}', '{"seconds":-1}', "{}", "not json", undefined])
			expect(await runTutorAction("go_to_time", args, page(short, seek))).toBe(
				"Give seconds as a number from 0 to 95.",
			);
		expect(seek).toHaveBeenCalledTimes(2);
	});

	it("says when the video can't play, such as behind a sign-in", async () => {
		const locked = page(
			short,
			vi.fn(() => false),
		);
		expect(await runTutorAction("go_to_time", '{"seconds":1}', locked)).toContain(
			"can't be played",
		);
	});
});

describe("a page without a video", () => {
	const on = (courses: TutorCourse[], text = "All courses\nPick one."): TutorPage => ({
		courses: async () => courses,
		content: () => ({
			title: "Courses · Academy",
			url: "https://a.test/courses",
			text,
			links: [],
		}),
	});

	it("gives what the page says, and the courses to choose from with links", async () => {
		expect(await runTutorAction("get_current_page", "{}", on([course(1, "The basics.")]))).toBe(
			[
				"The learner is on this page: [Courses · Academy](https://a.test/courses)",
				"Answer about this page, or help them choose what to watch. There's no video here, so don't bring one up as open or missing.",
				"",
				"What the page says:",
				"All courses",
				"Pick one.",
				"",
				"Certificates: no course has an exam or a certificate yet.",
				"",
				"All courses and their lessons:",
				"Course: [Course 1](https://a.test/courses/c1) The basics.",
				"1 lesson, 1:35 in all. Audio: English.",
				"- [Lesson 1](https://a.test/courses/c1/l1) (1:35 long)",
			].join("\n"),
		);
		// An empty page, and a course list that couldn't be read.
		const bare = await runTutorAction("get_current_page", "{}", on([], " "));
		expect(bare.split("\n")).toHaveLength(2);
	});

	it("says which lessons have a language that the others don't", async () => {
		const facts = async (lessons: TutorCourse["lessons"]) =>
			(
				await runTutorAction("get_current_page", "{}", on([course(1, "", { lessons })]))
			).match(/^\d+ lessons?.*$/m)?.[0];
		const both = { audio: ["Hindi", "English"], captions: ["Hindi"] };
		expect(await facts([lesson("a", both), lesson("b"), lesson("c")])).toBe(
			'3 lessons, 1:35 in all. Audio: English, Hindi (only in "Lesson a"). Captions: Hindi (only in "Lesson a").',
		);
		expect(await facts([lesson("a", both), lesson("b", both)])).toBe(
			"2 lessons, 1:35 in all. Audio: Hindi, English. Captions: Hindi.",
		);
		const most = Array.from({ length: 8 }, (_, i) => lesson(String(i), i ? both : {}));
		expect(await facts(most)).toContain("Audio: English, Hindi (in 7 of 8 lessons).");
	});

	it("says which courses give a certificate, and where the learner stands", async () => {
		const text = async (more: Partial<typeof exam>) =>
			runTutorAction(
				"get_current_page",
				"{}",
				on([course(1, "", { exam: { ...exam, ...more } }), course(2)]),
			);
		const locked = await text({});
		expect(locked).toContain("Certificates: only these courses have one: Course 1. A learner");
		expect(locked).toContain("The learner has watched 1 of 4.");
		expect(locked.match(/Certificate: yes/g)).toHaveLength(1);
		expect(await text({ status: "ready", attemptsUsed: 1 })).toContain(
			"can take the [exam](https://a.test/courses/c1/exam) now, with 2 of 3 tries left.",
		);
		expect(
			await text({
				status: "waiting",
				attemptsUsed: 1,
				nextAt: Date.now() + 2.5 * 3_600_000,
			}),
		).toContain("The next try opens in about 3 hours, with 2 of 3 tries left.");
		expect(await text({ status: "out-of-tries" })).toContain("has used every try");
		const url = "https://a.test/certificates/YGA-1";
		const certificate = { id: "YGA-1", url, status: "valid" as const };
		expect(await text({ status: "passed", certificate })).toContain(
			`has passed, and has their [certificate](${url}).`,
		);
		const revoked = await text({
			status: "passed",
			certificate: { ...certificate, status: "revoked" },
		});
		expect(revoked).toContain("their certificate is revoked.");
		expect(revoked).not.toContain(url);
	});

	it("keeps a long page and a big list of courses short", async () => {
		const all = Array.from({ length: 400 }, (_, i) => course(i, "Words ".repeat(30)));
		const text = await runTutorAction(
			"get_current_page",
			undefined,
			on(all, "x".repeat(50_000)),
		);
		expect(text.length).toBeLessThan(21_000);
		expect(text).toMatch(/There are \d+ more on the page with all courses\.$/);
	});

	it("sends the learner to a lesson when they want to play something", async () => {
		expect(await runTutorAction("go_to_time", '{"seconds":4}', on([course(1)]))).toContain(
			"no video on this page",
		);
		expect(await runTutorAction("get_current_page", "{}", null)).toContain("still opening");
	});
});

describe("what comes with every message", () => {
	const at = { url: "https://a.test/courses/start/up", language: "en" };

	it("says where the learner is in the video, and what's being said", () => {
		expect(pageData(page(short), at)).toEqual({
			academy_now: [
				'The lesson [Set up](https://a.test/courses/start/up), in the course "Getting started".',
				"About it: Your first workspace.",
				'The video is at 0:42 of 1:35, in the chapter "Invite".',
				"Just said in it:",
				"[0:41] Invite your team.",
			].join("\n"),
			academy_language: "en",
		});
		expect(pageData(page(long), at).academy_now.length).toBeLessThan(1_100);
	});

	it("fits in what the widget sends, however much there is", () => {
		const words = "word ".repeat(2_000);
		const size = (open: TutorPage) => Object.entries(pageData(open, at)).flat().join("").length;
		expect(size(page({ ...long, description: words }))).toBeLessThan(4_000);
		expect(
			size({
				courses: async () => [],
				content: () => ({
					title: "Academy",
					url: "https://a.test/",
					text: words,
					links: Array.from({ length: 90 }, (_, i) => ({
						text: words,
						url: `https://a.test/${i}`,
					})),
				}),
			}),
		).toBeLessThan(4_000);
	});

	it("keeps what was said last when there's a lot of it, and nothing that comes later", () => {
		const fast = {
			...long,
			transcript: long.transcript.map((l) => ({ ...l, t: `${l.t} ${"word ".repeat(40)}` })),
		};
		const now = pageData(page(fast), at).academy_now;
		expect(now).toContain("[50:00] Line 600 ");
		expect(now).not.toContain("[49:30]");
		expect(now).not.toContain("[50:05]");
		// Two seconds before a line it isn't said yet. A jump to it lands just before it.
		const line = (timeSec: number) => pageData(page({ ...long, timeSec }), at).academy_now;
		expect(line(3003)).not.toContain("[50:05]");
		expect(line(3004.6)).toContain("[50:05]");
	});

	it("says which other page is open and what it shows", () => {
		const home = (text: string): TutorPage => ({
			courses: async () => [],
			content: () => ({ title: "Academy", url: "https://a.test/", text, links: [] }),
		});
		expect(pageData(home("Learn it.\nStart here."), at).academy_now).toBe(
			"The page [Academy](https://a.test/). It has no video.\nWhat it shows: Learn it.\nStart here.",
		);
		expect(pageData(home("x".repeat(9_000)), at).academy_now.length).toBeLessThan(1_600);
	});
});

it("a page's links come with every message, each once and with what it says", () => {
	const now = (links: { text: string; url: string }[]) =>
		pageData(
			{
				courses: async () => [],
				content: () => ({
					title: "Start",
					url: "https://a.test/c/start",
					text: "",
					links,
				}),
			},
			{ url: "", language: "" },
		).academy_now;
	expect(
		now([
			{ text: "Continue", url: "https://a.test/c/start/one" },
			{ text: "1\nWelcome\n0:33", url: "https://a.test/c/start/one" },
			{ text: "Ask the tutor", url: "https://a.test/c/start/one" },
			{ text: `Guide\n${"Long ".repeat(40)}`, url: "https://docs.test/guide" },
			// Nothing to say, the page itself, and not a page.
			{ text: " ", url: "https://a.test/c/empty" },
			{ text: "Lessons", url: "https://a.test/c/start#lessons" },
			{ text: "Write to us", url: "mailto:hi@a.test" },
		]).split("\n"),
	).toEqual([
		"The page [Start](https://a.test/c/start). It has no video.",
		"Links on it:",
		"- 1 · Welcome · 0:33: https://a.test/c/start/one",
		expect.stringMatching(/^- Guide · Long .{60,75}…: https:\/\/docs\.test\/guide$/),
	]);
	const many = now(
		Array.from({ length: 90 }, (_, i) => ({ text: `Lesson ${i}`, url: `https://a.test/${i}` })),
	);
	expect(many.length).toBeLessThan(1_900);
	expect(many).toMatch(/\nIt has more\. get_current_page gives the link of every course/);
});

it("the persona names the academy, what's open and every action", () => {
	const persona = tutorPersona("Fernway Academy");
	expect(persona).toMatch(/^You are the tutor of Fernway Academy\./);
	for (const { name } of TUTOR_ACTIONS) expect(persona).toContain(name);
	// Spelled as pageData sends it, and nothing for YourGPT to fill in.
	expect(persona).toContain("in the extra context, as academy_now:");
	expect(persona).not.toContain("{{");
	expect(tutorPersona(" ")).toMatch(/^You are the tutor of a video academy\./);
});

it("YourGPT accepts each action's name and description", () => {
	for (const { name, description } of TUTOR_ACTIONS) {
		expect(name).toMatch(/^[a-z0-9_]{3,50}$/);
		expect(description.length).toBeGreaterThanOrEqual(10);
		expect(description.length).toBeLessThanOrEqual(255);
	}
});
