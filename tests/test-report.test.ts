/**
 * Fixes from the hands-on test of 24 December: who counts as invited, dates that don't exist,
 * clearing a question's rewatch link, and saving a question in several languages at once.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
	courses,
	courseTranslations,
	examQuestions,
	examQuestionTranslations,
	lessons,
	shareLinks,
	users,
} from "../db/schema";
import { getDb } from "../server/db";
import { parseDate } from "../server/lib/dates";
import { setSetting } from "../server/lib/settings";
import { watchGate } from "../server/services/access";
import { toSessionUser } from "../server/services/accounts";
import { call, json, signIn } from "./helpers";
import { member, newKey, request } from "./key-helpers";

const db = getDb(env.DB);
let owner = "";
let token = "";
let courseId = "";
let lessonId = "";

beforeAll(async () => {
	owner = (await member("owner", "report-owner@academy.test")).cookie;
	token = (await newKey(owner, "write")).token;
	const [course] = await db
		.insert(courses)
		.values({ slug: "report-course", visibility: "public", originalLocale: "en" })
		.returning();
	courseId = course.id;
	await db.insert(courseTranslations).values({ courseId, locale: "en", title: "Report" });
	const [lesson] = await db
		.insert(lessons)
		.values({
			courseId,
			slug: "report-lesson",
			position: 1,
			status: "published",
			durationSec: 60,
			originalLocale: "en",
			videoKey: "uploads/test/report.mp4",
		})
		.returning();
	lessonId = lesson.id;
});

describe("who can watch", () => {
	const gate = async (email: string) => {
		const row = await db.select().from(users).where(eq(users.email, email)).get();
		return watchGate(db, toSessionUser(row!));
	};

	it("lets in only invited people and the team when it's invite only", async () => {
		const cookie = await signIn("stranger@academy.test");
		await member("viewer", "report-viewer@academy.test");
		const watch = () =>
			call("/progress", { cookie, body: { lessonId, positionSec: 5, watchedSec: 5 } });

		await setSetting(db, "access.mode", "email", null);
		expect(await watchGate(db, null)).toBe("sign-in");
		expect(await gate("stranger@academy.test")).toBeNull();

		await setSetting(db, "access.mode", "invite", null);
		expect(await watchGate(db, null)).toBe("sign-in");
		expect(await gate("stranger@academy.test")).toBe("not-invited");
		expect(await gate("report-viewer@academy.test")).toBeNull();
		expect((await watch()).status).toBe(403);

		// Someone who signed up first can be invited later, and keeps how they arrived.
		const invite = await call("/admin/learners/invite", {
			cookie: owner,
			body: { emails: "stranger@academy.test new@academy.test" },
		});
		expect(invite.status).toBe(200);
		expect(await gate("stranger@academy.test")).toBeNull();
		expect(await gate("new@academy.test")).toBeNull();
		expect((await watch()).status).toBe(200);
		const row = await db
			.select()
			.from(users)
			.where(eq(users.email, "stranger@academy.test"))
			.get();
		expect(row?.source).toBe("website");

		await setSetting(db, "access.mode", "public", null);
		expect(await watchGate(db, null)).toBeNull();
	});
});

describe("share link dates and languages", () => {
	it("knows a real date", () => {
		expect(parseDate("2026-02-28")?.toISOString()).toBe("2026-02-28T00:00:00.000Z");
		expect(parseDate("2028-02-29T10:00:00Z")).not.toBeNull();
		expect(parseDate(1_800_000_000_000)).not.toBeNull();
		for (const bad of ["2026-13-45", "2026-02-30", "2027-02-29", "soon"])
			expect(parseDate(bad), bad).toBeNull();
	});

	it("refuses what it would drop, in the admin and with a key", async () => {
		const send = (body: Record<string, unknown>) =>
			call("/admin/share-links", { cookie: owner, body: { name: "Dated", ...body } });
		const date = await send({ expiresAt: "2026-13-45" });
		expect([date.status, (await json(date)).error]).toEqual([422, "invalid_date"]);
		const language = await send({ locale: "fr" });
		expect([language.status, (await json(language)).error]).toEqual([422, "bad_locale"]);

		const res = await request(token, "/v1/share-links", {
			body: { name: "Dated", target: "before_call", expiresAt: "2026-02-30" },
		});
		expect(res.status).toBe(422);
		expect(res.body.issues).toEqual(["expiresAt isn't a real date."]);

		const { id } = await json(await send({ slug: "dated", expiresAt: "2030-01-31" }));
		const change = await call(`/admin/share-links/${id}`, {
			method: "PUT",
			cookie: owner,
			body: { expiresAt: "2026-13-45" },
		});
		expect(change.status).toBe(422);
		const row = await db.select().from(shareLinks).where(eq(shareLinks.id, id)).get();
		expect(row?.expiresAt?.toISOString()).toBe("2030-01-31T00:00:00.000Z");
	});
});

describe("exam questions", () => {
	const text = (prompt: string) => ({
		prompt,
		options: ["A", "B", "C", "D"],
		explanation: "",
	});
	const question = async (id: string) => ({
		row: await db.select().from(examQuestions).where(eq(examQuestions.id, id)).get(),
		texts: Object.fromEntries(
			(
				await db
					.select()
					.from(examQuestionTranslations)
					.where(eq(examQuestionTranslations.questionId, id))
					.all()
			).map((t) => [t.locale, t.prompt]),
		),
	});

	it("saves every language sent, and clears the rewatch link", async () => {
		const path = `/admin/courses/${courseId}/exam/questions`;
		const none = await call(path, {
			cookie: owner,
			body: { correctOption: 0, texts: { es: { ...text(""), options: [] } } },
		});
		expect((await json(none)).error).toBe("prompt_required");
		const { id } = await json(
			await call(path, {
				cookie: owner,
				body: {
					correctOption: 0,
					lessonId,
					texts: { en: text("Why?"), es: text("¿Por qué?") },
				},
			}),
		);
		expect((await question(id)).texts).toEqual({ en: "Why?", es: "¿Por qué?" });

		const put = (body: Record<string, unknown>) =>
			call(`/admin/exam-questions/${id}`, { method: "PUT", cookie: owner, body });
		expect((await put({ texts: { es: text("¿Para qué?") } })).status).toBe(200);
		const kept = await question(id);
		expect(kept.texts).toEqual({ en: "Why?", es: "¿Para qué?" });
		expect(kept.row?.lessonId).toBe(lessonId);

		expect((await put({ correctOption: 2, texts: { fr: text("Non") } })).status).toBe(422);
		expect((await question(id)).row?.correctOption).toBe(0);

		expect((await put({ lessonId: null })).status).toBe(200);
		expect((await question(id)).row?.lessonId).toBeNull();

		await put({ lessonId });
		const res = await request(token, `/v1/exam-questions/${id}`, {
			method: "PATCH",
			body: { lessonId: null },
		});
		expect(res.status).toBe(200);
		expect(await question(id)).toMatchObject({
			row: { lessonId: null },
			texts: { en: "Why?", es: "¿Para qué?" },
		});
	});
});
