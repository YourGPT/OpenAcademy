/**
 * Fixes from the hands-on UI test pass (1.2.1): language switching after a data request, the
 * course tutor for editors limited to some courses, course details, the course's
 * Learners tab and where a component's changes show up.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { localizedPath, pagePath, splitLocale } from "../app/lib/paths";
import { courses, courseTranslations, lessons, users } from "../db/schema";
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
		[, lessonB] = ls.map((l) => l.id);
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
			body: { sendContext: false },
		});
		expect(widget.status).toBe(403);
		// The Owner still can.
		const ok = await call("/admin/tutor", {
			method: "PUT",
			cookie: owner,
			body: { widgetId: "academy-bot-1" },
		});
		expect(await json(ok)).toMatchObject({ ok: true, widgetId: "academy-bot-1" });
		// Saving something else keeps the chatbot, an ID that can't be one is refused, and an
		// empty one disconnects it.
		const put = (body: unknown) => call("/admin/tutor", { method: "PUT", cookie: owner, body });
		expect(await json(await put({ sendContext: true }))).toMatchObject({
			widgetId: "academy-bot-1",
		});
		expect((await put({ widgetId: "<p>nothing</p>" })).status).toBe(422);
		expect(await json(await put({ widgetId: "" }))).toMatchObject({ widgetId: null });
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
