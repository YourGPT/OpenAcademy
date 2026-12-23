/**
 * Fixes from the hands-on UI test pass (1.2.1): language switching after a data request, the
 * course tutor for editors limited to some courses, handoffs, course details, the course's
 * Learners tab and where a component's changes show up.
 */
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { localizedPath, pagePath, splitLocale } from "../app/lib/paths";
import { courses, courseTranslations, lessons, tutorQuestions, users } from "../db/schema";
import { getDb } from "../server/db";
import { newSection } from "../server/lib/page-model";
import { componentReach } from "../server/services/components";
import { courseLearners } from "../server/services/learners";
import { call, json, signIn } from "./helpers";

const db = getDb(env.DB);

describe("page paths behind data requests", () => {
	it("maps every data request back to its page", () => {
		// React Router asks for "/" as /_.data, and for any path ending in a slash the same way.
		expect(pagePath("/_.data")).toBe("/");
		expect(pagePath("/es/_.data")).toBe("/es");
		expect(pagePath("/_root.data")).toBe("/");
		expect(pagePath("/es.data")).toBe("/es");
		expect(pagePath("/courses/intro.data")).toBe("/courses/intro");
		expect(pagePath("/es/courses")).toBe("/es/courses");
	});

	it("switches the home page's language to /es, not /es/_", () => {
		const locales = ["en", "es", "he"];
		const { rest } = splitLocale(pagePath("/_.data"), locales, "en");
		expect(localizedPath(rest, "es", "en")).toBe("/es");
		const fromEs = splitLocale("/es", locales, "en");
		expect(localizedPath(fromEs.rest, "en", "en")).toBe("/");
	});
});

describe("fixes from the UI test pass", () => {
	let owner = "";
	let editor = "";
	let learner = "";
	let courseA = "";
	let courseB = "";
	let lessonA = "";
	let lessonB = "";

	beforeAll(async () => {
		owner = await signIn("fix-owner@academy.test");
		await db
			.update(users)
			.set({ role: "owner" })
			.where(eq(users.email, "fix-owner@academy.test"));
		const rows = await db
			.insert(courses)
			.values([
				{ slug: "fix-a", visibility: "public", originalLocale: "en" },
				{ slug: "fix-b", visibility: "link", originalLocale: "en" },
			])
			.returning();
		[courseA, courseB] = rows.map((r) => r.id);
		await db.insert(courseTranslations).values([
			{ courseId: courseA, locale: "en", title: "Fix A" },
			{ courseId: courseB, locale: "en", title: "Fix B" },
		]);
		const ls = await db
			.insert(lessons)
			.values(
				[courseA, courseB].map((courseId, i) => ({
					courseId,
					slug: `fix-${i}`,
					position: 1,
					status: "published" as const,
					durationSec: 60,
					originalLocale: "en",
				})),
			)
			.returning();
		[lessonA, lessonB] = ls.map((l) => l.id);
		await call("/admin/team/invite", {
			cookie: owner,
			body: { emails: "fix-editor@academy.test", role: "editor", courseAccess: [courseA] },
		});
		editor = await signIn("fix-editor@academy.test");
		learner = await signIn("fix-learner@academy.test");
	});

	it("keeps the academy-wide tutor away from editors limited to some courses", async () => {
		const widget = await call("/admin/tutor", {
			method: "PUT",
			cookie: editor,
			body: { handoffEmail: "editor@academy.test" },
		});
		expect(widget.status).toBe(403);
		expect((await call("/admin/tutor/sync", { cookie: editor, body: {} })).status).toBe(403);
		const theirs = await call("/admin/tutor/questions", {
			method: "PUT",
			cookie: editor,
			body: { lessonId: lessonA, locale: "en", questions: ["What is this?"] },
		});
		expect(theirs.status).toBe(200);
		const other = await call("/admin/tutor/questions", {
			method: "PUT",
			cookie: editor,
			body: { lessonId: lessonB, locale: "en", questions: ["Not mine"] },
		});
		expect(other.status).toBe(403);
		const missing = await call("/admin/tutor/questions", {
			method: "PUT",
			cookie: editor,
			body: { locale: "en", questions: [] },
		});
		expect(missing.status).toBe(403);
		// The Owner still can.
		const ok = await call("/admin/tutor", {
			method: "PUT",
			cookie: owner,
			body: { handoffEmail: "team@academy.test" },
		});
		expect(ok.status).toBe(200);
	});

	it("marks the asked question as handed off instead of counting it twice", async () => {
		const question = "Can I export my progress?";
		await call("/tutor/questions", {
			cookie: learner,
			body: { lessonId: lessonA, atSec: 5, locale: "es", question },
		});
		const handed = await call("/tutor/handoff", {
			cookie: learner,
			body: { lessonId: lessonA, atSec: 6, locale: "es", question },
		});
		expect(handed.status).toBe(200);
		const rows = await db
			.select()
			.from(tutorQuestions)
			.where(and(eq(tutorQuestions.question, question), eq(tutorQuestions.lessonId, lessonA)))
			.all();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ handedOff: true, locale: "es" });

		// A handoff with no question asked first is still recorded, once.
		await call("/tutor/handoff", {
			cookie: learner,
			body: { lessonId: lessonA, atSec: 7, locale: "es", question: "Straight to a person" },
		});
		const direct = await db
			.select()
			.from(tutorQuestions)
			.where(eq(tutorQuestions.question, "Straight to a person"))
			.all();
		expect(direct).toHaveLength(1);
		expect(direct[0]).toMatchObject({ handedOff: true, locale: "es" });
	});

	it("refuses an empty course title without changing anything else", async () => {
		const res = await call(`/admin/courses/${courseA}`, {
			method: "PATCH",
			cookie: owner,
			body: { title: "  ", visibility: "hidden" },
		});
		expect(res.status).toBe(400);
		expect(await json(res)).toMatchObject({ error: "title_required" });
		const course = await db.select().from(courses).where(eq(courses.id, courseA)).get();
		expect(course?.visibility).toBe("public");
	});

	it("lists who watched a course, in which language", async () => {
		const saved = await call("/progress", {
			cookie: learner,
			body: { lessonId: lessonB, positionSec: 10, watchedSec: 10, locale: "es" },
		});
		expect(saved.status).toBe(200);
		// Team members who watch aren't learners.
		await call("/progress", {
			cookie: owner,
			body: { lessonId: lessonB, positionSec: 10, watchedSec: 10, locale: "en" },
		});
		const list = await courseLearners(db, courseB);
		expect(list.count).toBe(1);
		expect(list.rows[0]).toMatchObject({
			email: "fix-learner@academy.test",
			locale: "es",
			done: 0,
			total: 1,
			pct: 0,
			passed: false,
			certificateId: null,
		});
		expect((await courseLearners(db, courseA)).rows).toHaveLength(0);
	});

	it("says which pages a component changes now and which wait for a publish", async () => {
		const made = await call("/admin/components", {
			cookie: owner,
			body: {
				kind: "section",
				name: "Fix banner",
				section: newSection("cta", { text: { heading: "Hello" } }),
			},
		});
		const { id } = await json<{ id: string }>(made);
		const created = await call("/admin/pages", {
			cookie: owner,
			body: { name: "Fix page", slug: "fix-page" },
		});
		const page = await json<{ id: string }>(created);
		const shared = { ...newSection("component"), componentId: id };
		await call(`/admin/pages/${page.id}`, {
			method: "PUT",
			cookie: owner,
			body: { doc: { title: { en: "Fix" }, description: {}, sections: [shared] } },
		});
		expect(await componentReach(db, id)).toEqual({ live: 0, drafts: 1 });
		await call(`/admin/pages/${page.id}/publish`, { cookie: owner, body: {} });
		expect(await componentReach(db, id)).toEqual({ live: 1, drafts: 0 });
	});
});
