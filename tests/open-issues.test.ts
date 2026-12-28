/** Regression tests for GitHub issues #19 to #25. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { localizedPath, ownPath, safeNext } from "../app/lib/paths";
import { loader as uploadPage } from "../app/routes/admin/upload";
import { loader as siteLayout } from "../app/routes/site/layout";
import {
	certificates,
	courses,
	courseTranslations,
	events,
	examAttempts,
	exams,
	lessons,
	lessonTranslations,
	progress,
	shareLinks,
	tutorQuestions,
	uploads,
	users,
} from "../db/schema";
import { getDb } from "../server/db";
import { signMediaUrl } from "../server/lib/media";
import { presignPut, presignUploadPart } from "../server/lib/r2";
import { sandboxDocument } from "../server/lib/sandbox";
import { getSetting, setSetting } from "../server/lib/settings";
import { defaultTheme, safeCss, themeFile } from "../server/lib/theme";
import { guestCookie } from "../server/lib/visitor";
import { overview } from "../server/services/analytics";
import { readTheme } from "../server/services/theme";
import { call, json, ORIGIN, signIn, watch } from "./helpers";
import { member, newKey, request } from "./key-helpers";
import worker from "./worker";

const db = getDb(env.DB);
let owner = "";
let admin = "";

async function makeCourse(slug: string, visibility: "public" | "link" | "hidden" = "public") {
	const id = crypto.randomUUID();
	await db.insert(courses).values({ id, slug, visibility });
	await db.insert(courseTranslations).values({ courseId: id, locale: "en", title: slug });
	return id;
}

async function makeLesson(
	courseId: string,
	slug: string,
	values: Partial<typeof lessons.$inferInsert> = {},
) {
	const id = crypto.randomUUID();
	await db.insert(lessons).values({
		id,
		courseId,
		slug,
		status: "published",
		durationSec: 120,
		videoKey: `uploads/${id}/video.mp4`,
		...values,
	});
	await db.insert(lessonTranslations).values({ lessonId: id, locale: "en", title: slug });
	return id;
}

const learnerId = async (email: string) =>
	(await db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;

beforeAll(async () => {
	owner = (await member("owner", "issues-owner@academy.test")).cookie;
	admin = (await member("admin", "issues-admin@academy.test")).cookie;
});

describe("#22: code in <head>", () => {
	const HEAD = `<meta name="site-verification" content="from-the-owner">`;
	const OTHER = `<meta name="site-verification" content="from-someone-else">`;
	const save = (cookie: string, head: string, tagline: string) =>
		call("/admin/appearance", {
			method: "PUT",
			cookie,
			body: { theme: { ...defaultTheme(), head, tagline: { en: tagline } } },
		});

	it("is changed only by the Owner when the appearance is saved", async () => {
		expect((await save(owner, HEAD, "One")).status).toBe(200);
		expect((await readTheme(db)).head).toBe(HEAD);

		const res = await save(admin, OTHER, "Two");
		// The rest of an Admin's changes are saved.
		expect((await json(res)).theme).toMatchObject({ head: HEAD, tagline: { en: "Two" } });
		expect((await readTheme(db)).head).toBe(HEAD);
		await save(admin, "", "Three");
		expect((await readTheme(db)).head).toBe(HEAD);
	});

	it("is changed only by the Owner when a theme file is imported", async () => {
		const file = (tagline: string) =>
			themeFile({ ...defaultTheme(), head: OTHER, tagline: { en: tagline } });
		const byAdmin = await call("/admin/appearance/import", {
			cookie: admin,
			body: file("Imported"),
		});
		expect((await json(byAdmin)).theme).toMatchObject({
			head: HEAD,
			tagline: { en: "Imported" },
		});
		await call("/admin/appearance/import", { cookie: owner, body: file("Imported") });
		expect((await readTheme(db)).head).toBe(OTHER);
		await save(owner, HEAD, "One");
	});

	it("stays when a template is switched", async () => {
		await call("/admin/appearance/template", { cookie: admin, body: { template: "studio" } });
		expect(await readTheme(db)).toMatchObject({ template: "studio", head: HEAD });
	});
});

describe("#22: custom CSS", () => {
	/** The elements an HTML parser finds when `css` is written into a page. */
	async function elements(html: string): Promise<string[]> {
		const found: string[] = [];
		await new HTMLRewriter()
			.on("*", { element: (e) => void found.push(e.tagName) })
			.transform(new Response(html))
			.text();
		return found;
	}
	const page = (css: string) => `<head><style>${safeCss(css)}</style></head><p>Text</p>`;

	it("never ends the style element, whatever it holds", async () => {
		// Every way to put the pieces of a tag, a comment and an escape together, up to four, and
		// longer ones picked with a fixed seed.
		const pieces = ["<", "</", "sty", "le", "STYLE", ">", "<!--", "-->", "\\", " ", "\n", "\0"];
		const all: string[] = [];
		const extend = (css: string, left: number) => {
			all.push(css);
			if (left) for (const p of pieces) extend(css + p, left - 1);
		};
		extend("", 4);
		let seed = 22;
		const next = (n: number) => {
			seed = (seed * 48271) % 2147483647;
			return seed % n;
		};
		for (let i = 0; i < 5_000; i++)
			all.push(
				Array.from({ length: 5 + next(12) }, () => pieces[next(pieces.length)]).join(""),
			);
		// "</" is the only way out of a style element.
		expect(all.filter((css) => /<[^\s=\d.]|<$/.test(safeCss(css)))).toEqual([]);
		// And a parser agrees, with all of them in one element after the other.
		const some = all.filter((_, i) => i % 97 === 0);
		expect(await elements(some.map(page).join(""))).toEqual(
			some.flatMap(() => ["head", "style", "p"]),
		);
	});

	it("means the same as before", () => {
		for (const css of [
			".a > .b { color: red }",
			"@media (width < 40rem) and (400px <= width) { .a { margin: 0 } }",
			"@media (width<40rem) { .a { margin: 0 } }",
		])
			expect(safeCss(css)).toBe(css);
		// `\3c ` is how CSS writes "<" inside strings and addresses.
		expect(safeCss(`.a { background: url("data:image/svg+xml,<svg></svg>") }`)).toBe(
			`.a { background: url("data:image/svg+xml,\\3c svg>\\3c /svg>") }`,
		);
	});

	it("is safe in code components too", async () => {
		const html = sandboxDocument({ html: "<p>Text</p>", css: "</style><b>", frameId: "f1" });
		expect(await elements(html)).not.toContain("b");
	});
});

describe("#23: editors limited to some courses", () => {
	let mine = "";
	let other = "";
	let both = "";
	let theirs = "";
	let limited = "";
	let everyCourse = "";
	let support = "";
	/** The course on the "Before your call" page: booked calls go with it. */
	const primer = async (courseId: string) =>
		setSetting(db, "beforeCall", { ...(await getSetting(db, "beforeCall")), courseId });
	const cert = { mine: "YGA-LIM-MINE", other: "YGA-LIM-OTHER", theirs: "YGA-LIM-THEIRS" };

	beforeAll(async () => {
		mine = await makeCourse("limited-mine");
		other = await makeCourse("limited-other");
		const lesson = {
			mine: await makeLesson(mine, "mine-1"),
			other: await makeLesson(other, "other-1"),
		};
		// One learner of both courses, and one of the other course only.
		await signIn("lim-both@academy.test");
		await signIn("lim-theirs@academy.test");
		both = await learnerId("lim-both@academy.test");
		theirs = await learnerId("lim-theirs@academy.test");
		const watched = { positionSec: 120, watchedSec: 120, completedAt: new Date() };
		await db.insert(progress).values([
			{ userId: both, lessonId: lesson.mine, locale: "en", ...watched },
			{ userId: both, lessonId: lesson.other, locale: "es", ...watched },
			{ userId: theirs, lessonId: lesson.other, locale: "es", ...watched },
		]);
		const exam = { mine: crypto.randomUUID(), other: crypto.randomUUID() };
		await db.insert(exams).values([
			{ id: exam.mine, courseId: mine, enabled: true },
			{ id: exam.other, courseId: other, enabled: true },
		]);
		const attempt = {
			locale: "en",
			questionIds: [],
			score: 9,
			total: 10,
			passed: true,
			submittedAt: new Date(),
		};
		await db.insert(examAttempts).values([
			{ examId: exam.mine, userId: both, ...attempt },
			{ examId: exam.other, userId: both, ...attempt, passed: false },
			{ examId: exam.other, userId: theirs, ...attempt, passed: false },
		]);
		const issued = { nameEditableUntil: new Date(), score: 9, total: 10 };
		await db.insert(certificates).values([
			{
				id: cert.mine,
				userId: both,
				courseId: mine,
				nameOnCertificate: "Lim Both",
				...issued,
			},
			{
				id: cert.other,
				userId: both,
				courseId: other,
				nameOnCertificate: "Lim Both",
				...issued,
			},
			{
				id: cert.theirs,
				userId: theirs,
				courseId: other,
				nameOnCertificate: "Lim Theirs",
				...issued,
			},
		]);
		await db.insert(tutorQuestions).values([
			{ userId: both, lessonId: lesson.mine, question: "About my course?" },
			{ userId: both, lessonId: lesson.other, question: "About the other course?" },
			{ userId: theirs, lessonId: lesson.other, question: "About the other course?" },
		]);
		await db.insert(shareLinks).values({
			slug: "lim-call",
			kind: "personal",
			userId: both,
			meetingAt: new Date(),
			focus: { topics: ["Pricing"], note: "For the call only" },
		});
		await primer(other);
		limited = (await member("editor", "lim-editor@academy.test", [mine])).cookie;
		everyCourse = (await member("editor", "all-editor@academy.test")).cookie;
		support = (await member("support", "lim-support@academy.test")).cookie;
	});

	it("see only the learners of their courses", async () => {
		const list = await json(await call("/admin/learners?q=lim-", { cookie: limited }));
		expect(list).toMatchObject({ total: 1, matching: 1, languages: ["en"] });
		expect(list.rows).toMatchObject([
			{ id: both, course: "limited-mine", pct: 100, questions: 1 },
		]);
		for (const cookie of [owner, admin, everyCourse, support]) {
			const all = await json(await call("/admin/learners?q=lim-", { cookie }));
			expect(all.rows.map((r: { id: string }) => r.id).sort()).toEqual([both, theirs].sort());
		}
	});

	it("see only the part of a learner that's about their courses", async () => {
		const { learner } = await json(await call(`/admin/learners/${both}`, { cookie: limited }));
		expect(learner.courses.map((c: { id: string }) => c.id)).toEqual([mine]);
		expect(learner.certificates.map((c: { id: string }) => c.id)).toEqual([cert.mine]);
		expect(learner.questions.map((q: { question: string }) => q.question)).toEqual([
			"About my course?",
		]);
		expect(learner).toMatchObject({ minutesWatched: 2, booking: null, callNotes: [] });

		for (const id of [theirs, crypto.randomUUID()]) {
			const res = await call(`/admin/learners/${id}`, { cookie: limited });
			expect(res.status).toBe(404);
		}
		for (const cookie of [owner, admin, everyCourse, support]) {
			const all = (await json(await call(`/admin/learners/${both}`, { cookie }))).learner;
			expect(all.courses).toHaveLength(2);
			expect(all.certificates).toHaveLength(2);
			expect(all.questions).toHaveLength(2);
			expect(all.callNotes).toMatchObject([{ note: "For the call only" }]);
		}
	});

	it("see a booked call when it starts with one of their courses", async () => {
		await primer(mine);
		const { learner } = await json(await call(`/admin/learners/${both}`, { cookie: limited }));
		expect(learner.callNotes).toMatchObject([{ note: "For the call only" }]);
		await primer(other);
	});

	it("see and redraw only the certificates of their courses", async () => {
		const ids = async (path: string, cookie: string) =>
			(await json(await call(path, { cookie }))).certificates.map(
				(r: { id: string }) => r.id,
			);
		expect(await ids("/admin/certificates?q=YGA-LIM", limited)).toEqual([cert.mine]);
		expect(await ids(`/admin/certificates?courseId=${mine}`, limited)).toEqual([cert.mine]);
		expect(await ids("/admin/certificates?q=YGA-LIM", support)).toHaveLength(3);
		expect(await ids("/admin/certificates?q=YGA-LIM", everyCourse)).toHaveLength(3);
		const outside = await call(`/admin/certificates?courseId=${other}`, { cookie: limited });
		expect(outside.status).toBe(404);

		const redraw = (id: string, cookie: string) =>
			call(`/admin/certificates/${id}/redraw`, { cookie, method: "POST" });
		expect((await redraw(cert.theirs, limited)).status).toBe(404);
		expect((await redraw(cert.mine, limited)).status).toBe(200);
		expect((await redraw(cert.theirs, everyCourse)).status).toBe(200);
		// The CSVs stay with the roles that may export.
		expect((await call("/admin/certificates.csv", { cookie: limited })).status).toBe(403);
		expect((await call("/admin/learners.csv", { cookie: limited })).status).toBe(403);
	});

	it("get totals of their courses only", async () => {
		const cookie = limited;
		const res = await json(await call("/admin/certification", { cookie }));
		expect(res.courses.map((c: { courseId: string }) => c.courseId)).toEqual([mine]);
		expect(res.recent.map((r: { id: string }) => r.id)).toEqual([cert.mine]);
		expect(res.stats).toMatchObject({ issued: 1, passRate: 100, live: 1, drafts: 0 });

		const numbers = await overview(db, 30, [mine]);
		expect(numbers).toMatchObject({ questions: { value: 1 }, calls: { bookings: 0 } });
		expect(numbers.languages.map((l) => l.locale)).toEqual(["en"]);
		expect(JSON.stringify(numbers)).not.toContain("About the other course?");
		const all = await overview(db, 30, null);
		expect(all.questions.value).toBeGreaterThanOrEqual(3);
	});

	it("invite people only to their courses", async () => {
		const invite = (cookie: string, courseId: string) =>
			call("/admin/learners/invite", {
				cookie,
				body: { emails: "lim-invited@academy.test", courseId },
			});
		expect((await invite(limited, other)).status).toBe(404);
		expect((await invite(limited, crypto.randomUUID())).status).toBe(404);
		expect((await invite(limited, mine)).status).toBe(200);
		expect((await invite(limited, "")).status).toBe(200);
		expect((await invite(everyCourse, other)).status).toBe(200);
	});

	it("have the same limits through the API", async () => {
		// Only Admins make keys, and a key follows the role its maker has now.
		const maker = await member("admin", "lim-maker@academy.test");
		const { token } = await newKey(maker.cookie, "write");
		await db
			.update(users)
			.set({ role: "editor", courseAccess: [mine] })
			.where(eq(users.id, maker.id));
		const get = (path: string) => request(token, `/v1${path}`);
		const learners = await get("/learners?search=lim-");
		expect(learners.body.data.map((r: { id: string }) => r.id)).toEqual([both]);
		const learner = await get(`/learners/${both}`);
		expect(learner.body.data.courses).toHaveLength(1);
		expect(learner.text).not.toContain("other course");
		expect(learner.text).not.toContain("For the call only");
		expect((await get(`/learners/${theirs}`)).status).toBe(404);

		const certs = await get("/certificates?search=YGA-LIM");
		expect(certs.body.data.map((r: { id: string }) => r.id)).toEqual([cert.mine]);
		expect((await get(`/certificates?courseId=${other}`)).status).toBe(404);
		expect((await get("/analytics?days=30")).body.data.questions.value).toBe(1);
		const invite = await request(token, "/v1/learners/invite", {
			body: { emails: ["lim-invited@academy.test"], courseId: other },
		});
		expect(invite).toMatchObject({ status: 404, body: { error: "course_not_found" } });
	});

	it("see only the uploads of their courses when they add a video", async () => {
		const upload = (folder: string, courseId: string | null) => ({
			id: crypto.randomUUID(),
			folder,
			courseId,
			status: "ready" as const,
		});
		await db
			.insert(uploads)
			.values([upload("up-mine", mine), upload("up-other", other), upload("up-none", null)]);
		const open = async (courseAccess: string[] | null, query = "") => {
			const user = { id: "someone", role: "editor", courseAccess };
			const data = (await uploadPage({
				params: {},
				request: new Request(`${ORIGIN}/admin/upload${query}`),
				context: { get: () => ({ env, db, session: { user } }) },
			} as never)) as { courseId: string; recent: { folder: string }[] };
			return { courseId: data.courseId, folders: data.recent.map((r) => r.folder).sort() };
		};
		expect(await open([mine])).toEqual({ courseId: mine, folders: ["up-mine"] });
		expect((await open([mine], `?course=${other}`)).courseId).toBe(mine);
		expect(await open(null, `?course=${other}`)).toEqual({
			courseId: other,
			folders: ["up-mine", "up-none", "up-other"],
		});
	});
});

describe("#24: progress follows the time that really passed", () => {
	let course = "";
	let learner = "";
	let userId = "";

	const save = async (
		cookie: string,
		body: Record<string, unknown>,
	): Promise<Record<string, any>> => {
		const res = await call("/progress", { cookie, body: { locale: "en", ...body } });
		return { status: res.status, ...(await json(res)) };
	};
	const saved = (lessonId: string) =>
		db
			.select()
			.from(progress)
			.where(and(eq(progress.userId, userId), eq(progress.lessonId, lessonId)))
			.get();
	/** Lets time pass for a lesson: its last update moves back. */
	const pass = (lessonId: string, seconds: number) =>
		env.DB.prepare("UPDATE progress SET updated_at = updated_at - ? WHERE lesson_id = ?")
			.bind(seconds * 1000, lessonId)
			.run();

	beforeAll(async () => {
		course = await makeCourse("progress-course");
		learner = await signIn("prog-learner@academy.test");
		userId = await learnerId("prog-learner@academy.test");
	});

	it("doesn't count more than could have played", async () => {
		const lessonId = await makeLesson(course, "prog-claims");
		const claim = { lessonId, positionSec: 120, watchedSec: 120 };
		expect(await save(learner, claim)).toMatchObject({ status: 200, completed: false });
		for (let i = 0; i < 15; i++)
			expect(await save(learner, claim)).toMatchObject({ completed: false });
		expect((await saved(lessonId))!.watchedSec).toBeLessThan(60);
	});

	it("counts everything at normal speed and at 2x", async () => {
		for (const speed of [1, 2]) {
			const lessonId = await makeLesson(course, `prog-speed-${speed}`);
			await save(learner, { lessonId, positionSec: 0, watchedSec: 0 });
			let position = 0;
			let last: Record<string, any> = {};
			while (position < 120) {
				await pass(lessonId, 10);
				position += 10 * speed;
				last = await save(learner, {
					lessonId,
					positionSec: position,
					watchedSec: 10 * speed,
				});
				expect(last.counted).toBe(10 * speed);
			}
			expect(last.completed).toBe(true);
			expect(await saved(lessonId)).toMatchObject({ watchedSec: 120, positionSec: 120 });
		}
	});

	it("says how much it counted, so the rest can be sent later", async () => {
		const lessonId = await makeLesson(course, "prog-rest");
		// Saving failed for a while: 60 seconds come at once.
		const first = await save(learner, { lessonId, positionSec: 60, watchedSec: 60 });
		expect(first.counted).toBeGreaterThan(0);
		expect(first.counted).toBeLessThan(60);
		await pass(lessonId, 30);
		const rest = 60 - first.counted;
		expect(await save(learner, { lessonId, positionSec: 60, watchedSec: rest })).toMatchObject({
			counted: rest,
		});
		expect((await saved(lessonId))!.watchedSec).toBeCloseTo(60);
	});

	it("uses the lesson's own length, not the one in the request", async () => {
		const long = await makeLesson(course, "prog-long", { durationSec: 600 });
		const unknown = await makeLesson(course, "prog-unknown", { durationSec: null });
		for (const lessonId of [long, unknown]) {
			const res = await save(learner, {
				lessonId,
				positionSec: 9,
				watchedSec: 10,
				durationSec: 10,
			});
			expect(res).toMatchObject({ status: 200, completed: false });
			expect(await saved(lessonId)).toMatchObject({ positionSec: 9, completedAt: null });
		}
	});

	it("refuses lessons the learner can't open", async () => {
		const hidden = await makeCourse("prog-hidden", "hidden");
		const byLink = await makeCourse("prog-link", "link");
		const draft = await makeLesson(course, "prog-draft", { status: "review" });
		const inHidden = await makeLesson(hidden, "prog-in-hidden");
		const inLink = await makeLesson(byLink, "prog-in-link");
		const at = (lessonId: string) => ({ lessonId, positionSec: 5, watchedSec: 5 });
		for (const lessonId of [draft, inHidden]) {
			expect((await save(learner, at(lessonId))).status).toBe(404);
			expect(await saved(lessonId)).toBeUndefined();
			// The team can open both.
			expect((await save(owner, at(lessonId))).status).toBe(200);
		}
		expect((await save(learner, at(inLink))).status).toBe(200);
	});

	it("asks a guest to sign in when watching needs it", async () => {
		const lessonId = await makeLesson(course, "prog-guest");
		const setCookie = await guestCookie(env, db, new Request(ORIGIN), userId);
		const guest = setCookie.split(";")[0];
		const body = { lessonId, positionSec: 5, watchedSec: 5 };
		await setSetting(db, "access.mode", "email");
		expect((await save(guest, body)).status).toBe(401);
		await setSetting(db, "access.mode", "public");
		expect((await save(guest, body)).status).toBe(200);
	});

	it("counts the same time once when two tabs save together, and completes once", async () => {
		const lessonId = await makeLesson(course, "prog-tabs");
		await save(learner, { lessonId, positionSec: 0, watchedSec: 0 });
		await pass(lessonId, 10);
		const both = await Promise.all(
			[1, 2].map(() => save(learner, { lessonId, positionSec: 10, watchedSec: 10 })),
		);
		expect(both.map((r) => r.status)).toEqual([200, 200]);
		const counted = both.reduce((sum, r) => sum + r.counted, 0);
		expect(counted).toBeLessThan(15);
		expect((await saved(lessonId))!.watchedSec).toBeCloseTo(counted);

		await watch(learner, lessonId, 90);
		await pass(lessonId, 30);
		await Promise.all(
			[1, 2].map(() => save(learner, { lessonId, positionSec: 118, watchedSec: 20 })),
		);
		const completions = await db
			.select()
			.from(events)
			.where(and(eq(events.lessonId, lessonId), eq(events.type, "video_completed")))
			.all();
		expect(completions).toHaveLength(1);
		// A tab left behind doesn't undo it.
		expect(await save(learner, { lessonId, positionSec: 3, watchedSec: 0 })).toMatchObject({
			completed: true,
		});
	});

	it("stays completed when the player pauses and ends at the same moment", async () => {
		/** The database as it is when it's far away: every answer takes a moment. */
		const far = (statement: D1PreparedStatement): D1PreparedStatement =>
			new Proxy(statement, {
				get(target, name) {
					const value = Reflect.get(target, name);
					if (typeof value !== "function") return value;
					if (name === "bind") return (...args: unknown[]) => far(target.bind(...args));
					return async (...args: unknown[]) => {
						const answer = await value.apply(target, args);
						await new Promise((done) => setTimeout(done, 10));
						return answer;
					};
				},
			});
		const DB = new Proxy(env.DB, {
			get(target, name) {
				if (name === "prepare") return (query: string) => far(target.prepare(query));
				const value = Reflect.get(target, name);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		/** Both saves at once, the first a moment ahead. The lesson has 18 of its 30 seconds. */
		const together = async (slug: string, seconds: [number, number]) => {
			const lessonId = await makeLesson(course, slug, { durationSec: 30 });
			await save(learner, { lessonId, positionSec: 0, watchedSec: 0 });
			await env.DB.prepare("UPDATE progress SET watched_sec = 18 WHERE lesson_id = ?")
				.bind(lessonId)
				.run();
			await pass(lessonId, 12);
			const ctx = createExecutionContext();
			const replies = await Promise.all(
				seconds.map(async (watchedSec) => {
					const res = await worker.fetch(
						new Request(`${ORIGIN}/api/progress`, {
							method: "POST",
							headers: {
								"content-type": "application/json",
								cookie: learner,
								origin: ORIGIN,
							},
							body: JSON.stringify({ lessonId, positionSec: 30, watchedSec }),
						}) as never,
						{ ...env, DB },
						ctx,
					);
					expect(res.status).toBe(200);
					return (await res.json()) as { counted: number };
				}),
			);
			await waitOnExecutionContext(ctx);
			return { lessonId, counted: replies.map((r) => r.counted) };
		};
		// The pause has the last seconds, and the end has nothing to add.
		const usual = await together("prog-end", [12, 0]);
		expect(await saved(usual.lessonId)).toMatchObject({
			watchedSec: 30,
			completedAt: expect.any(Date),
		});
		expect(usual.counted).toEqual([12, 0]);
		// If they arrive the other way round, the player hears what's missing and sends it again.
		const swapped = await together("prog-end-swapped", [0, 12]);
		const rest = 12 - swapped.counted[1];
		await pass(swapped.lessonId, 12);
		expect(
			await save(learner, { lessonId: swapped.lessonId, positionSec: 30, watchedSec: rest }),
		).toMatchObject({ completed: true });
	});
});

describe("#25: uploads are served as what their name says", () => {
	const PAGE = "<!doctype html><title>Not a video</title>";
	const open = (path: string, headers: Record<string, string> = {}) =>
		exports.default.fetch(new Request(`${ORIGIN}${path}`, { headers }));
	const put = (key: string, contentType: string, customMetadata?: Record<string, string>) =>
		env.FILES.put(key, PAGE, { httpMetadata: { contentType }, customMetadata });
	const type = (res: Response) => res.headers.get("content-type");

	it("ignores the stored type of course media, also of files stored before", async () => {
		const names = {
			"video.mp4": "video/mp4",
			"audio/es.m4a": "audio/mp4",
			"captions/en.vtt": "text/vtt; charset=utf-8",
			"poster.webp": "image/webp",
			"notes.html": "application/octet-stream",
		};
		for (const [name, expected] of Object.entries(names)) {
			const key = `uploads/issue-25/${name}`;
			await put(key, "text/html");
			const url = await signMediaUrl(env, db, key);
			for (const headers of [{}, { range: "bytes=0-9" }] as Record<string, string>[]) {
				const res = await open(url, headers);
				expect(res.status).toBe(headers.range ? 206 : 200);
				expect(type(res), name).toBe(expected);
				expect(res.headers.get("x-content-type-options")).toBe("nosniff");
				const policy = res.headers.get("content-security-policy")!.split("; ");
				expect(policy).toContain("default-src 'none'");
				// Never scripts. A video opened on its own needs its origin to play.
				expect(policy.filter((p) => p.startsWith("sandbox"))).toEqual([
					/^(video|audio)/.test(expected) ? "sandbox allow-same-origin" : "sandbox",
				]);
				expect(policy.join()).not.toContain("script");
				await res.arrayBuffer();
			}
		}
	});

	it("serves logos and old page images by their name, and the library by what it checked", async () => {
		const files: [string, string, string, Record<string, string>?][] = [
			["branding/issue-25.png", "text/html", "image/png"],
			["branding/issue-25.svg", "text/html", "image/svg+xml"],
			["branding/issue-25.ico", "image/vnd.microsoft.icon", "image/x-icon"],
			["pages/issue-25.gif", "text/html", "image/gif"],
			["pages/issue-25.bin", "text/html", "application/octet-stream"],
			// An old image that was replaced in the library keeps its address, with another type.
			["pages/issue-25.jpg", "image/svg+xml", "image/svg+xml", { version: "2" }],
		];
		for (const [key, stored, expected, meta] of files) {
			await put(key, stored, meta);
			const res = await open(`/files/${key}`);
			expect(type(res), key).toBe(expected);
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
			const policy = res.headers.get("content-security-policy") ?? "";
			expect(policy.includes("sandbox"), key).toBe(expected === "image/svg+xml");
			await res.arrayBuffer();
		}
		const library = async (stored: string) => {
			const id = crypto.randomUUID();
			await put(`assets/${id}`, stored, { version: "1" });
			const res = await open(`/files/assets/${id}/guide.html`);
			await res.arrayBuffer();
			return type(res);
		};
		// Not from the name in the address, which anyone can change.
		for (const known of ["application/pdf", "font/woff2", "image/svg+xml", "image/png"])
			expect(await library(known)).toBe(known);
		expect(await library("text/html")).toBe("application/octet-stream");
	});

	it("signs the content type of a file, and of each part of a large one", async () => {
		const keys = {
			...env,
			R2_ACCOUNT_ID: "acc123",
			R2_ACCESS_KEY_ID: "AKID",
			R2_SECRET_ACCESS_KEY: "SECRET",
		};
		const key = "uploads/issue-25/video.mp4";
		for (const sign of [
			(contentType: string) => presignPut(keys, key, contentType),
			(contentType: string) => presignUploadPart(keys, key, "upload-1", 2, contentType),
		]) {
			const url = await sign("video/mp4");
			const { searchParams } = new URL(url);
			expect(searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
			expect(await signatureOf(url, "video/mp4", keys)).toBe(
				searchParams.get("X-Amz-Signature"),
			);
			expect(await signatureOf(url, "text/html", keys)).not.toBe(
				searchParams.get("X-Amz-Signature"),
			);
		}
	});

	it("can't act as a page of the site inside an embed either", async () => {
		// The embed's frame allows scripts and the site's origin. The file's own policy is stricter,
		// and a browser applies both.
		await put("uploads/issue-25/drawing.svg", "text/html");
		await put("branding/issue-25-embed.svg", "text/html");
		for (const path of [
			await signMediaUrl(env, db, "uploads/issue-25/drawing.svg"),
			"/files/branding/issue-25-embed.svg",
		]) {
			const res = await open(path);
			await res.arrayBuffer();
			expect(type(res)).toBe("image/svg+xml");
			const policy = res.headers.get("content-security-policy")!.split("; ");
			expect(policy).toContain("sandbox");
			expect(policy).toContain("default-src 'none'");
			expect(policy.join()).not.toMatch(/allow-|script-src/);
		}
	});
});

/** What R2 works out for a presigned PUT when the browser sends `contentType`. */
async function signatureOf(
	signed: string,
	contentType: string,
	keys: { R2_SECRET_ACCESS_KEY: string },
) {
	const bytes = (text: string) => new TextEncoder().encode(text);
	const hex = (buffer: ArrayBuffer) =>
		[...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
	const hmac = async (key: BufferSource, text: string) => {
		const raw = { name: "HMAC", hash: "SHA-256" };
		const k = await crypto.subtle.importKey("raw", key, raw, false, ["sign"]);
		return crypto.subtle.sign("HMAC", k, bytes(text));
	};
	const url = new URL(signed);
	const encode = (text: string) =>
		encodeURIComponent(text).replace(
			/[!'()*]/g,
			(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
		);
	const query = [...url.searchParams]
		.filter(([name]) => name !== "X-Amz-Signature")
		.map(([name, value]) => `${encode(name)}=${encode(value)}`)
		.sort()
		.join("&");
	const request = [
		"PUT",
		url.pathname,
		query,
		`content-type:${contentType}`,
		`host:${url.host}`,
		"",
		"content-type;host",
		"UNSIGNED-PAYLOAD",
	].join("\n");
	const date = url.searchParams.get("X-Amz-Date")!;
	const day = date.slice(0, 8);
	const text = [
		"AWS4-HMAC-SHA256",
		date,
		`${day}/auto/s3/aws4_request`,
		hex(await crypto.subtle.digest("SHA-256", bytes(request))),
	].join("\n");
	let key: BufferSource = bytes(`AWS4${keys.R2_SECRET_ACCESS_KEY}`);
	for (const part of [day, "auto", "s3", "aws4_request"]) key = await hmac(key, part);
	return hex(await hmac(key, text));
}

describe("#20: a course with certificates stays", () => {
	const issue = async (courseId: string, email: string, revokedAt: Date | null = null) => {
		await signIn(email);
		const id = `YGA-KEEP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
		await db.insert(certificates).values({
			id,
			userId: await learnerId(email),
			courseId,
			nameOnCertificate: "Keep Me",
			nameEditableUntil: new Date(),
			revokedAt,
		});
		return id;
	};
	const kept = (id: string) =>
		db.select().from(certificates).where(eq(certificates.id, id)).get();

	it("isn't deleted, and the answer says why", async () => {
		const id = await makeCourse("keep-course");
		const certificate = await issue(id, "keep-1@academy.test");
		await issue(id, "keep-2@academy.test", new Date());
		const res = await call(`/admin/courses/${id}`, { method: "DELETE", cookie: owner });
		expect(res.status).toBe(409);
		// A revoked certificate's page still has to say that it's revoked.
		expect(await json(res)).toMatchObject({
			error: "course_has_certificates",
			certificates: 2,
		});
		expect(await kept(certificate)).toBeDefined();

		const { token } = await newKey(owner, "write");
		const api = await request(token, `/v1/courses/${id}`, { method: "DELETE" });
		expect(api).toMatchObject({ status: 409, body: { error: "course_has_certificates" } });
		expect(api.body.message).toContain("Hide it");
		expect(await kept(certificate)).toBeDefined();

		const hide = await call(`/admin/courses/${id}`, {
			method: "PATCH",
			cookie: owner,
			body: { visibility: "hidden" },
		});
		expect(hide.status).toBe(200);
		expect(await kept(certificate)).toBeDefined();
	});

	it("can still be deleted without any", async () => {
		const id = await makeCourse("no-certificates");
		const res = await call(`/admin/courses/${id}`, { method: "DELETE", cookie: owner });
		expect(res.status).toBe(200);
		expect(await db.select().from(courses).where(eq(courses.id, id)).get()).toBeUndefined();
	});
});

describe("#21: more than 500 certificates", () => {
	const MANY = 1_203;
	let courseId = "";

	beforeAll(async () => {
		courseId = await makeCourse("many-certificates");
		const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MANY})`;
		await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO users (id, email, locale, news_opt_in, source, created_at, updated_at)
				 ${numbers} SELECT 'many-' || i, 'many-' || i || '@academy.test', 'en', 0, 'website', 1000, 1000 FROM n`,
			),
			// Several at the same moment, so the order can't rest on the time alone.
			env.DB.prepare(
				`INSERT INTO certificates (id, user_id, course_id, name_on_certificate, name_editable_until, locale, verify_views, issued_at)
				 ${numbers} SELECT 'YGA-MANY-' || i, 'many-' || i, ?1, 'Many ' || i, 0, 'en', 0, 1000 * (i / 7) FROM n`,
			).bind(courseId),
		]);
	});

	it("are all in the CSV, newest first", async () => {
		const res = await call(`/admin/certificates.csv?courseId=${courseId}`, { cookie: owner });
		const lines = (await res.text()).trim().split("\r\n").slice(1);
		const ids = lines.map((line) => line.split(",")[0]);
		expect(ids).toHaveLength(MANY);
		expect(new Set(ids).size).toBe(MANY);
		const when = ids.map((id) => Math.floor(Number(id.split("-")[2]) / 7));
		expect(when).toEqual([...when].sort((a, b) => b - a));
	});

	it("are all in the list, page by page, with a total", async () => {
		const page = async (n: number, q = "") =>
			json(
				await call(`/admin/certificates?courseId=${courseId}&page=${n}&q=${q}`, {
					cookie: owner,
				}),
			);
		const first = await page(1);
		expect(first).toMatchObject({ total: MANY, page: 1 });
		const seen = new Set<string>();
		for (let n = 1; n <= first.pages; n++)
			for (const c of (await page(n)).certificates) seen.add(c.id);
		expect(seen.size).toBe(MANY);
		expect((await page(1, "MANY-1203")).total).toBe(1);
	});
});

describe("#19: redirects stay on the site", () => {
	const SITE = "https://academy.test";
	const OTHER = ["//other.test/a", "/\\other.test/a", "\\\\other.test/a", "/\t/other.test/a"];

	it("keeps language redirects and links here", () => {
		for (const path of [...OTHER, "///other.test", "/\n\\other.test", "other.test"]) {
			expect(new URL(ownPath(path), SITE).origin, JSON.stringify(path)).toBe(SITE);
			for (const locale of ["en", "es"] as const)
				expect(new URL(localizedPath(path, locale, "en"), SITE).origin).toBe(SITE);
		}
		expect(ownPath("")).toBe("/");
		expect(ownPath("/courses/intro/first")).toBe("/courses/intro/first");
	});

	it("goes to the default language's address without leaving the site", async () => {
		const location = async (path: string) => {
			const context = {
				get: () => ({
					site: { setupComplete: true, defaultLocale: "en", locales: ["en", "es"] },
				}),
			};
			try {
				await siteLayout({
					params: { lang: "en" },
					request: new Request(`${SITE}${path}`),
					context,
				} as never);
			} catch (thrown) {
				const res = thrown as Response;
				expect(res.status).toBe(301);
				return new URL(res.headers.get("location")!, SITE).href;
			}
			throw new Error("No redirect");
		};
		for (const path of OTHER) expect(await location(`/en${path}`)).toBe(`${SITE}/other.test/a`);
		expect(await location("/en//other.test/a.data")).toBe(`${SITE}/other.test/a`);
		// Encoded slashes are part of a page's name, not of an address.
		expect(await location("/en/%2F%2Fother.test")).toBe(`${SITE}/%2F%2Fother.test`);
		expect(await location("/en")).toBe(`${SITE}/`);
		expect(await location("/en/sign-in?next=%2Fcourses")).toBe(
			`${SITE}/sign-in?next=%2Fcourses`,
		);
	});

	it("returns only to pages of this site after signing in", () => {
		for (const next of [...OTHER, "/.//other.test", "/x/..//other.test", "javascript:alert(1)"])
			expect(safeNext(next, "/home"), JSON.stringify(next)).toBe("/home");
		expect(safeNext("/courses/intro?t=5#notes")).toBe("/courses/intro?t=5#notes");
		expect(safeNext("/%2F%2Fother.test")).toBe("/%2F%2Fother.test");
	});
});
