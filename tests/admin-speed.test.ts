import { env } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loader as audiencesPage } from "../app/routes/admin/audiences";
import { loader as certificationPage } from "../app/routes/admin/certification";
import { loader as coursesPage } from "../app/routes/admin/courses";
import { loader as languagesPage } from "../app/routes/admin/languages";
import { loader as learnersPage } from "../app/routes/admin/learners";
import { loader as overviewPage } from "../app/routes/admin/overview";
import { loader as sharePage } from "../app/routes/admin/share";
import { loader as tutorPage } from "../app/routes/admin/tutor";
import * as schema from "../db/schema";
import { appContext } from "../server/context";
import { getDb } from "../server/db";
import { setSetting } from "../server/lib/settings";
import { defaultTheme } from "../server/lib/theme";
import { getSiteInfo } from "../server/services/site";
import { countWaits } from "./d1-waits";

const NOW = Date.UTC(2026, 11, 25, 12);
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR);

const PAGES = {
	overview: overviewPage,
	courses: coursesPage,
	languages: languagesPage,
	learners: learnersPage,
	tutor: tutorPage,
	certification: certificationPage,
	audiences: audiencesPage,
	share: sharePage,
} as Record<string, (args: never) => Promise<unknown>>;

const db = getDb(env.DB);

/** Courses `from` to `to`, each with two published videos, an exam and results. */
async function addCourses(from: number, to: number) {
	for (let i = from; i < to; i++) {
		const c = `course-${i}`;
		await db.insert(schema.courses).values({
			id: c,
			slug: c,
			visibility: "public",
			position: i,
			newestFirst: i % 2 === 1,
			createdAt: at(900 - i),
		});
		await db.insert(schema.courseTranslations).values([
			{ courseId: c, locale: "en", title: `Course ${i}` },
			{ courseId: c, locale: "es", title: `Curso ${i}` },
		]);
		for (const n of [0, 1, 2]) {
			const l = `${c}-lesson-${n}`;
			await db.insert(schema.lessons).values({
				id: l,
				courseId: c,
				slug: `lesson-${n}`,
				position: n,
				status: n === 2 ? "review" : "published",
				durationSec: 60 + n,
				createdAt: at(800 - i * 3 - n),
			});
			await db.insert(schema.lessonTranslations).values([
				{ lessonId: l, locale: "en", title: `Lesson ${i}.${n}`, questions: ["Why?"] },
				{ lessonId: l, locale: "es", title: `Lección ${i}.${n}` },
			]);
			await db.insert(schema.lessonMedia).values([
				{ id: `${l}-a`, lessonId: l, locale: "es", kind: "audio", key: "a" },
				...(n || i !== 1
					? [
							{
								id: `${l}-c`,
								lessonId: l,
								locale: "en",
								kind: "captions" as const,
								key: "c",
							},
						]
					: []),
			]);
		}
		if (i === 2) continue; // One course without an exam.
		const e = `exam-${i}`;
		await db.insert(schema.exams).values({
			id: e,
			courseId: c,
			questionCount: 2,
			passMark: 1,
			enabled: i % 2 === 0,
		});
		for (const n of [0, 1]) {
			const q = `${e}-q${n}`;
			await db.insert(schema.examQuestions).values({
				id: q,
				examId: e,
				position: n,
				correctOption: 0,
				createdAt: at(500 - n),
			});
			await db.insert(schema.examQuestionTranslations).values([
				{ questionId: q, locale: "en", prompt: "P", options: ["a", "b", "c", "d"] },
				{
					questionId: q,
					locale: "es",
					prompt: n && i === 1 ? "" : "P",
					options: ["a", "b", "c", "d"],
				},
			]);
		}
		for (const [n, user] of ["ana", "ben"].entries()) {
			await db.insert(schema.examAttempts).values({
				id: `${e}-${user}`,
				examId: e,
				userId: user,
				locale: "en",
				questionIds: [`${e}-q0`, `${e}-q1`],
				answers: {},
				optionOrder: {},
				score: n ? 0 : 2,
				total: 2,
				passed: !n,
				startedAt: at(50 - n - i),
				submittedAt: at(49 - n - i),
			} as typeof schema.examAttempts.$inferInsert);
		}
		await db.insert(schema.certificates).values({
			id: `CERT-${i}`,
			userId: "ana",
			courseId: c,
			nameOnCertificate: "Ana",
			nameEditableUntil: at(-100),
			score: 2,
			total: 2,
			verifyViews: i,
			sharedVia: i ? ["link"] : null,
			issuedAt: at(40 - i),
		});
	}
}

async function open(name: string) {
	const { db: counted, stats } = countWaits(env.DB);
	const site = await getSiteInfo(db);
	const session = {
		sessionId: "s",
		user: { id: "owner", email: "owner@academy.test", name: "Owner", role: "owner" },
	};
	const context = new RouterContextProvider(
		new Map([
			[
				appContext,
				{
					env: { ...env, DB: counted },
					db: getDb(counted),
					session,
					site,
					theme: defaultTheme("classic"),
				},
			],
		]) as never,
	);
	const request = new Request(`http://academy.test/admin/${name}`);
	const result = await PAGES[name]({ context, request, params: {} } as never);
	return { ...stats, result };
}

beforeAll(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
	await db.insert(schema.users).values([
		{ id: "owner", email: "owner@academy.test", role: "owner", createdAt: at(1000) },
		{ id: "ana", email: "ana@academy.test", newsOptIn: true, createdAt: at(600) },
		{ id: "ben", email: "ben@academy.test", locale: "es", createdAt: at(500) },
		{ id: "cai", email: "cai@academy.test", source: "call", createdAt: at(400) },
	]);
	await setSetting(db, "beforeCall", { courseId: "course-0" } as never);
	await addCourses(0, 3);
	await db.insert(schema.progress).values(
		["course-0-lesson-0", "course-0-lesson-1", "course-1-lesson-0"].flatMap((lessonId, i) =>
			["ana", "ben"].map((userId, n) => ({
				userId,
				lessonId,
				watchedSec: 50,
				locale: n ? "es" : "en",
				completedAt: n && i ? null : at(20 + i),
				updatedAt: at(10 + i + n),
			})),
		),
	);
	await db.insert(schema.tutorQuestions).values([
		{
			id: "q1",
			userId: "ana",
			lessonId: "course-0-lesson-0",
			question: "How?",
			createdAt: at(5),
		},
		{ id: "q2", userId: "ben", question: "how? ", handedOff: true, createdAt: at(6) },
	]);
	await db.insert(schema.events).values(
		(["course_started", "course_completed", "video_halfway"] as const).flatMap((type, i) =>
			["ana", "ben"].slice(0, 2 - (i % 2)).map((userId, n) => ({
				type,
				userId,
				courseId: "course-0",
				createdAt: at(30 + i * 30 + n),
			})),
		),
	);
	await db.insert(schema.audiences).values(
		[0, 1, 2, 3].map((i) => ({
			id: `aud-${i}`,
			name: `Audience ${i}`,
			rules: { match: "all", rules: i ? [{ type: "canEmail" }] : [] },
			lastStatus: i === 3 ? "failed: 500" : null,
			createdAt: at(100 - i),
		})),
	);
	await db.insert(schema.audienceSends).values([
		{ id: "s1", audienceId: "aud-1", status: "failed", count: 1, createdAt: at(9) },
		{ id: "s2", audienceId: "aud-1", status: "sent", count: 2, createdAt: at(8) },
		{ id: "s3", audienceId: "aud-2", status: "sent", count: 3, createdAt: at(7) },
	]);
	await db.insert(schema.shareLinks).values([
		{
			id: "l1",
			slug: "hello",
			name: "Hello",
			target: "course",
			courseId: "course-1",
			createdAt: at(90),
		},
		{
			id: "l2",
			slug: "cal-1",
			kind: "personal",
			userId: "ana",
			openedAt: at(1),
			createdAt: at(80),
		},
		{ id: "l3", slug: "cal-2", kind: "personal", userId: "ben", createdAt: at(70) },
		{ id: "l4", slug: "cal-3", kind: "personal", userId: "ana", createdAt: at(60) },
		{ id: "l5", slug: "cal-4", kind: "personal", cancelClickedAt: at(2), createdAt: at(50) },
	]);
});

afterAll(() => {
	vi.useRealTimers();
});

/** One wait for each page's own data. Learners needs the list before it can open a learner. */
const WAITS: Record<string, number> = { learners: 2 };

async function expectFast() {
	for (const name of Object.keys(PAGES)) {
		const { waits, connections } = await open(name);
		expect(waits, `${name}: waits for D1 in a row`).toBe(WAITS[name] ?? 1);
		expect(connections, `${name}: D1 connections at once`).toBeLessThanOrEqual(6);
	}
}

describe("admin pages and the database", () => {
	it("open without waiting for D1 again and again, however many courses there are", async () => {
		await expectFast();
		await addCourses(3, 13);
		await expectFast();
	});

	it("still show the right numbers", async () => {
		const certification = (await open("certification")).result as Awaited<
			ReturnType<typeof certificationPage>
		>;
		expect(certification.courses).toHaveLength(13);
		expect(certification.courses.slice(0, 3)).toMatchObject([
			{ status: "live", bank: 2, passRate: 50, issued: 1 },
			{ status: "draft", bank: 2, passRate: 50, issued: 1 },
			{ status: "none", bank: 0, passRate: null, issued: 0 },
		]);
		const complete = (i: number) =>
			certification.courses[i].languages.filter((l) => l.complete).map((l) => l.code);
		expect(complete(0)).toEqual(["en", "es"]);
		// One Spanish question of this exam is empty.
		expect(complete(1)).toEqual(["en"]);
		expect(certification.stats).toMatchObject({ issued: 12, takers: 24, passRate: 50 });

		const overview = (await open("overview")).result as Awaited<
			ReturnType<typeof overviewPage>
		>;
		// Two of the calls are Ana's, who watched every primer video. Ben watched one of two.
		expect(overview.calls).toMatchObject({
			bookings: 4,
			opened: 1,
			cancelled: 1,
			watchedAll: 2,
			askedTutor: 2,
		});
		expect(overview.topQuestions).toMatchObject([{ n: 2 }]);

		const audiences = (await open("audiences")).result as Awaited<
			ReturnType<typeof audiencesPage>
		>;
		expect(audiences.audiences.map((a) => a.lastSend?.count ?? null)).toEqual([
			null,
			2,
			3,
			null,
		]);
		expect(audiences.audiences.map((a) => a.people)).toEqual([3, 1, 1, 1]);
	});
});
