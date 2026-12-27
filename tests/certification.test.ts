import { createMessageBatch } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
	courses,
	courseTranslations,
	examAttempts,
	examQuestions,
	lessonMedia,
	lessons,
	progress,
} from "../db/schema";
import { csvLine, parseCsv } from "../server/api/certification-admin";
import { normalizeDesign } from "../server/certificates/design";
import { getDb } from "../server/db";
import { queue } from "../server/jobs";
import { newCertificateId, normalizeCertificateId } from "../server/services/certificates";
import { drawQuestions, loadBank } from "../server/services/exams";
import { call, json, ORIGIN, signIn } from "./helpers";

const db = getDb(env.DB);

function file(path: string, init?: RequestInit) {
	return exports.default.fetch(new Request(`${ORIGIN}${path}`, init));
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(bytes: Uint8Array) {
	const v = new DataView(bytes.buffer, bytes.byteOffset);
	return { width: v.getUint32(16), height: v.getUint32(20) };
}

function bankCsv(count: number, locale: "en" | "es") {
	const rows = [
		[
			"id",
			"question",
			"answer_a",
			"answer_b",
			"answer_c",
			"answer_d",
			"correct",
			"why",
			"lesson",
			"chapter",
		],
	];
	for (let i = 1; i <= count; i++) {
		const q = locale === "en" ? `Question ${i}?` : `¿Pregunta ${i}?`;
		rows.push([
			"",
			q,
			`Right ${i}`,
			`Wrong ${i}a`,
			`Wrong ${i}b`,
			`Wrong ${i}c`,
			"A",
			`Because ${i}`,
			String(((i - 1) % 2) + 1),
			"",
		]);
	}
	return rows.map((r) => csvLine(r)).join("\n");
}

describe("certificate IDs and CSV", () => {
	it("makes random IDs in the YGA-XXXX-XXXX shape", () => {
		const ids = new Set(Array.from({ length: 500 }, () => newCertificateId()));
		expect(ids.size).toBe(500);
		for (const id of ids) expect(id).toMatch(/^YGA-[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}$/);
	});

	it("reads IDs the way people type them", () => {
		expect(normalizeCertificateId("yga-7k3m-92qd")).toBe("YGA-7K3M-92QD");
		expect(normalizeCertificateId("YGA 7K3M 92QD")).toBe("YGA-7K3M-92QD");
		expect(normalizeCertificateId("7K3M92QD")).toBe("YGA-7K3M-92QD");
		expect(normalizeCertificateId("YGA-7K3M-92QO")).toBe("YGA-7K3M-92Q0");
		expect(normalizeCertificateId("YGA-7K3M")).toBeNull();
		expect(normalizeCertificateId("<script>")).toBeNull();
	});

	it("parses quoted CSV and escapes formulas on export", () => {
		expect(parseCsv('a,"b, c","say ""hi"""\r\n\r\n1,2,3\n')).toEqual([
			["a", "b, c", 'say "hi"'],
			["1", "2", "3"],
		]);
		expect(csvLine(["=SUM(A1)", "plain", 'with "quote"'])).toBe(
			`'=SUM(A1),plain,"with ""quote"""`,
		);
	});

	it("fills in a design's defaults and drops bad values", () => {
		const d = normalizeDesign({
			template: "badge",
			accent: "nope",
			show: { qr: false },
			text: { xx: { title: "x" }, es: { title: " Título " } },
			custom: { backgroundKey: "../etc" },
		});
		expect(d.template).toBe("badge");
		expect(d.accent).toBe("theme");
		expect(d.show.qr).toBe(false);
		expect(d.show.logo).toBe(true);
		expect(d.text).toEqual({ es: { title: "Título" } });
		expect(d.custom.backgroundKey).toBeNull();
	});

	it("draws unseen questions first", () => {
		const bank = Array.from({ length: 24 }, (_, i) => ({
			id: `q${i}`,
			position: i,
			correctOption: 0,
			lessonId: null,
			chapterId: null,
			translations: new Map(),
		}));
		const seen = new Set(bank.slice(0, 15).map((q) => q.id));
		const drawn = drawQuestions(bank, 15, seen, true);
		expect(drawn).toHaveLength(15);
		expect(new Set(drawn).size).toBe(15);
		expect(drawn.filter((id) => !seen.has(id))).toHaveLength(9);
	});
});

describe("exam and certificate", () => {
	let admin: string;
	let learner: string;
	let courseId: string;
	const slug = "certified-course";
	let lessonIds: string[] = [];
	let certId = "";

	beforeAll(async () => {
		admin = await signIn("cert-admin@academy.test");
		await env.DB.prepare(
			"UPDATE users SET role = 'admin' WHERE email = 'cert-admin@academy.test'",
		).run();
		learner = await signIn("cert-learner@academy.test");
		const [course] = await db
			.insert(courses)
			.values({ slug, originalLocale: "en", visibility: "public" })
			.returning();
		courseId = course.id;
		await db.insert(courseTranslations).values([
			{ courseId, locale: "en", title: "Launch your first AI agent" },
			{ courseId, locale: "es", title: "Lanza tu primer agente de IA" },
		]);
		const rows = await db
			.insert(lessons)
			.values(
				[1, 2].map((n) => ({
					courseId,
					slug: `lesson-${n}`,
					position: n,
					status: "published" as const,
					durationSec: 600,
					originalLocale: "en",
				})),
			)
			.returning();
		lessonIds = rows.map((r) => r.id);
	});

	/** What the course tutor is told about this course. */
	async function tutorKnows(cookie?: string) {
		const res = await json(await call("/tutor/courses?locale=en", { cookie }));
		return res.courses.find((c: { slug: string }) => c.slug === slug);
	}

	it("needs a full bank before the exam can go live", async () => {
		expect((await tutorKnows(learner)).exam).toBeNull();
		const small = await call(`/admin/courses/${courseId}/exam/import`, {
			cookie: admin,
			body: { locale: "en", csv: bankCsv(10, "en") },
		});
		expect((await json(small)).added).toBe(10);
		const enable = await call(`/admin/courses/${courseId}/exam`, {
			method: "PUT",
			cookie: admin,
			body: { enabled: true },
		});
		expect(enable.status).toBe(422);
		expect(
			await call(`/admin/courses/${courseId}/exam/import`, {
				cookie: learner,
				body: { csv: "x" },
			}),
		).toHaveProperty("status", 403);

		const rest = await call(`/admin/courses/${courseId}/exam/import`, {
			cookie: admin,
			body: { locale: "en", csv: bankCsv(14, "en") },
		});
		expect((await json(rest)).added).toBe(14);
		const live = await call(`/admin/courses/${courseId}/exam`, {
			method: "PUT",
			cookie: admin,
			body: { enabled: true },
		});
		expect(live.status).toBe(200);

		const detail = await json(await call(`/admin/courses/${courseId}/exam`, { cookie: admin }));
		expect(detail.questions).toHaveLength(24);
		expect(detail.languages).toEqual(["en"]);
		expect(detail.counts.es).toBe(0);
		expect(detail.questions[0].lessonId).toBe(lessonIds[0]);
	});

	it("offers a language only when every question has it", async () => {
		const exported = await call(`/admin/courses/${courseId}/exam/questions.csv?locale=es`, {
			cookie: admin,
		});
		const rows = parseCsv(await exported.text());
		expect(rows).toHaveLength(25);
		const translated = rows.map((r, i) =>
			i === 0
				? r
				: [
						r[0],
						`¿Pregunta ${i}?`,
						`Bien ${i}`,
						"Mal a",
						"Mal b",
						"Mal c",
						"",
						"Porque",
						"",
						"",
					],
		);
		const partial = translated
			.slice(0, 20)
			.map((r) => csvLine(r))
			.join("\n");
		await call(`/admin/courses/${courseId}/exam/import`, {
			cookie: admin,
			body: { locale: "es", csv: partial },
		});
		let state = await json(await call(`/courses/${slug}/exam`, { cookie: learner }));
		expect(state.state.languages).toEqual(["en"]);
		const all = translated.map((r) => csvLine(r)).join("\n");
		const done = await json(
			await call(`/admin/courses/${courseId}/exam/import`, {
				cookie: admin,
				body: { locale: "es", csv: all },
			}),
		);
		expect(done.updated).toBe(24);
		state = await json(await call(`/courses/${slug}/exam`, { cookie: learner }));
		expect(state.state.languages).toEqual(["en", "es"]);
	});

	it("unlocks after every lesson is watched", async () => {
		const locked = await json(await call(`/courses/${slug}/exam`, { cookie: learner }));
		expect(locked.state.status).toBe("locked");
		expect(locked.rules).toMatchObject({
			questionCount: 15,
			passMark: 12,
			passPct: 80,
			maxAttempts: 3,
			cooldownHours: 24,
			bankSize: 24,
		});
		const start = await call(`/courses/${slug}/exam/start`, {
			cookie: learner,
			body: { name: "Ana García" },
		});
		expect(start.status).toBe(409);
		const userId = (await env.DB.prepare(
			"SELECT id FROM users WHERE email = 'cert-learner@academy.test'",
		).first<{ id: string }>())!.id;
		await db.insert(progress).values(
			lessonIds.map((lessonId) => ({
				userId,
				lessonId,
				positionSec: 600,
				watchedSec: 600,
				completedAt: new Date(),
			})),
		);
		const ready = await json(await call(`/courses/${slug}/exam`, { cookie: learner }));
		expect(ready.state.status).toBe("ready");
	});

	it("tells the tutor about the exam, and never its questions", async () => {
		// Only one lesson has Hindi, and the tutor hears of it.
		const added = await db
			.insert(lessonMedia)
			.values(
				(["audio", "captions"] as const).map((kind) => ({
					lessonId: lessonIds[0],
					locale: "hi",
					kind,
					key: `lessons/x/${kind}.hi`,
				})),
			)
			.returning();
		const known = await tutorKnows(learner);
		await db.delete(lessonMedia).where(
			inArray(
				lessonMedia.id,
				added.map((m) => m.id),
			),
		);
		expect(known).toMatchObject({
			title: "Launch your first AI agent",
			durationSec: 1200,
			lessons: [
				{
					slug: "lesson-1",
					watched: true,
					audio: ["English", "हिन्दी"],
					captions: ["हिन्दी"],
				},
				{ slug: "lesson-2", watched: true, audio: ["English"], captions: [] },
			],
			exam: {
				status: "ready",
				questionCount: 15,
				passMark: 12,
				maxAttempts: 3,
				attemptsUsed: 0,
				cooldownHours: 24,
				languages: ["English", "Español"],
				certificate: null,
			},
		});
		// A visitor gets the rules and nobody's progress.
		const visitor = await tutorKnows();
		expect(visitor.exam).toMatchObject({ status: "locked", watched: 0 });
		expect(visitor.lessons[0].watched).toBe(false);
		expect(JSON.stringify([visitor, await tutorKnows(learner)])).not.toMatch(
			/Question \d|Right \d|Because|correct/i,
		);
	});

	it("tells the tutor about a link-only course only while it's open, and never a hidden one", async () => {
		const slugs = async (query = "") =>
			(await json(await call(`/tutor/courses?locale=en${query}`))).courses.map(
				(c: { slug: string }) => c.slug,
			);
		try {
			await db.update(courses).set({ visibility: "link" }).where(eq(courses.id, courseId));
			expect(await slugs()).not.toContain(slug);
			expect(await slugs(`&open=${slug}`)).toContain(slug);
			await db.update(courses).set({ visibility: "hidden" }).where(eq(courses.id, courseId));
			expect(await slugs(`&open=${slug}`)).not.toContain(slug);
		} finally {
			await db.update(courses).set({ visibility: "public" }).where(eq(courses.id, courseId));
		}
	});

	async function answerAll(attemptId: string, rightCount: number) {
		const row = (await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, attemptId))
			.get())!;
		const bank = await loadBank(db, row.examId);
		const correct = new Map(bank.map((q) => [q.id, q.correctOption]));
		for (const [i, id] of row.questionIds.entries()) {
			const order = row.optionOrder?.[id] ?? [0, 1, 2, 3];
			const right = order.indexOf(correct.get(id)!);
			const answer = i < rightCount ? right : (right + 1) % 4;
			const saved = await call(`/exam-attempts/${attemptId}/answer`, {
				method: "PUT",
				cookie: learner,
				body: { questionId: id, answer, flagged: i === 0 },
			});
			expect(saved.status).toBe(200);
		}
	}

	it("fails with 10 of 15, then waits 24 hours", async () => {
		const noName = await call(`/courses/${slug}/exam/start`, {
			cookie: learner,
			body: { name: " " },
		});
		expect(noName.status).toBe(422);
		const started = await json(
			await call(`/courses/${slug}/exam/start`, {
				cookie: learner,
				body: { name: "Ana García", locale: "es" },
			}),
		);
		const attempt = await json(
			await call(`/exam-attempts/${started.attemptId}`, { cookie: learner }),
		);
		expect(attempt.attempt.questions).toHaveLength(15);
		expect(attempt.attempt.locale).toBe("es");
		expect(attempt.attempt.questions[0].prompt).toMatch(/^¿Pregunta/);
		expect(JSON.stringify(attempt)).not.toMatch(/correct/i);
		// Starting again returns the same open attempt.
		const again = await json(
			await call(`/courses/${slug}/exam/start`, { cookie: learner, body: {} }),
		);
		expect(again.attemptId).toBe(started.attemptId);

		await answerAll(started.attemptId, 10);
		const saved = await json(
			await call(`/exam-attempts/${started.attemptId}`, { cookie: learner }),
		);
		expect(
			saved.attempt.questions.filter((q: { answer: number | null }) => q.answer !== null),
		).toHaveLength(15);
		expect(saved.attempt.questions[0].flagged).toBe(true);

		const submitted = await json(
			await call(`/exam-attempts/${started.attemptId}/submit`, { cookie: learner, body: {} }),
		);
		expect(submitted.result).toMatchObject({
			passed: false,
			score: 10,
			total: 15,
			triesLeft: 2,
			certificateId: null,
		});
		expect(submitted.result.missed).toHaveLength(5);
		expect(submitted.result.missed[0].rightAnswer).toBeNull();
		expect(submitted.result.missed[0].watch.lessonSlug).toMatch(/^lesson-/);
		expect(submitted.result.nextAt - Date.now()).toBeGreaterThan(23 * 3_600_000);

		const waiting = await call(`/courses/${slug}/exam/start`, { cookie: learner, body: {} });
		expect(waiting.status).toBe(409);
		expect((await json(waiting)).error).toBe("waiting");
		const late = await call(`/exam-attempts/${started.attemptId}/answer`, {
			method: "PUT",
			cookie: learner,
			body: { questionId: "x", answer: 0 },
		});
		expect(late.status).toBe(409);
	});

	it("passes on the next try and issues a certificate", async () => {
		await env.DB.prepare(
			"UPDATE exam_attempts SET submitted_at = submitted_at - 25 * 3600000",
		).run();
		// The wait is over: learners who get course emails hear about it once.
		await env.DB.prepare(
			"UPDATE users SET news_opt_in = 1 WHERE email = 'cert-learner@academy.test'",
		).run();
		const runReminders = () =>
			queue(
				createMessageBatch("yourgpt-academy-jobs", [
					{
						id: "r1",
						timestamp: new Date(),
						attempts: 1,
						body: {
							kind: "exam-reminders",
							runId: crypto.randomUUID(),
							queuedAt: Date.now(),
						},
					},
				]),
				env,
			);
		await runReminders();
		await runReminders();
		const reminded = await env.DB.prepare(
			"SELECT count(*) AS n FROM exam_attempts WHERE reminded_at IS NOT NULL",
		).first<{ n: number }>();
		expect(reminded?.n).toBe(1);
		const first = (await db.select().from(examAttempts).all())[0];
		const started = await json(
			await call(`/courses/${slug}/exam/start`, { cookie: learner, body: { locale: "en" } }),
		);
		const row = (await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, started.attemptId))
			.get())!;
		const fresh = row.questionIds.filter((id) => !first.questionIds.includes(id));
		expect(fresh).toHaveLength(9);

		await answerAll(started.attemptId, 13);
		const submitted = await json(
			await call(`/exam-attempts/${started.attemptId}/submit`, { cookie: learner, body: {} }),
		);
		expect(submitted.result).toMatchObject({ passed: true, score: 13, total: 15, pct: 87 });
		expect(submitted.result.missed).toHaveLength(2);
		expect(submitted.result.missed[0].rightAnswer).toMatch(/^Right/);
		certId = submitted.result.certificateId;
		expect(certId).toMatch(/^YGA-/);
		expect((await tutorKnows(learner)).exam).toMatchObject({
			status: "passed",
			certificate: { id: certId, status: "valid" },
		});

		const state = await json(await call(`/courses/${slug}/exam`, { cookie: learner }));
		expect(state.state.status).toBe("passed");
		expect(state.state.certificateId).toBe(certId);
	});

	it("serves the PDF, the 3508 × 2480 image and a preview", async () => {
		const mine = await json(await call(`/certificates/${certId}`, { cookie: learner }));
		expect(mine.certificate).toMatchObject({
			id: certId,
			name: "Ana García",
			pct: 87,
			editable: true,
			status: "valid",
		});
		expect(mine.certificate.linkedInAdd).toContain("startTask=CERTIFICATION_NAME");
		expect(mine.certificate.linkedInAdd).toContain(encodeURIComponent(certId));
		expect(mine.certificate.share.x).toContain("x.com/intent/post");
		expect((await call(`/certificates/${certId}`, { cookie: admin })).status).toBe(404);

		const pdf = await file(`/files/certificates/${certId}/certificate.pdf`);
		expect(pdf.status).toBe(200);
		expect(pdf.headers.get("content-type")).toBe("application/pdf");
		expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");

		const png = await file(
			`/files/certificates/${certId.toLowerCase()}/certificate.png?download`,
		);
		expect(png.status).toBe(200);
		expect(png.headers.get("content-disposition")).toContain("attachment");
		expect(pngSize(new Uint8Array(await png.arrayBuffer()))).toEqual({
			width: 3508,
			height: 2480,
		});

		const preview = await file(`/files/certificates/${certId}/preview.png`);
		expect(pngSize(new Uint8Array(await preview.arrayBuffer())).width).toBe(1600);
		expect((await file(`/files/certificates/${certId}/other.txt`)).status).toBe(404);
	}, 60_000);

	it("lets the learner fix their name for 7 days", async () => {
		const before = (await env.DB.prepare("SELECT image_key FROM certificates WHERE id = ?")
			.bind(certId)
			.first<{ image_key: string }>())!.image_key;
		const fixed = await call(`/certificates/${certId}`, {
			method: "PATCH",
			cookie: learner,
			body: { name: "Ana María García" },
		});
		expect(fixed.status).toBe(200);
		expect((await json(fixed)).certificate.name).toBe("Ana María García");
		const png = await file(`/files/certificates/${certId}/certificate.png`);
		expect(png.status).toBe(200);
		const after = (await env.DB.prepare("SELECT image_key FROM certificates WHERE id = ?")
			.bind(certId)
			.first<{ image_key: string }>())!.image_key;
		expect(after).not.toBe(before);

		await env.DB.prepare("UPDATE certificates SET name_editable_until = ? WHERE id = ?")
			.bind(Date.now() - 1000, certId)
			.run();
		const locked = await call(`/certificates/${certId}`, {
			method: "PATCH",
			cookie: learner,
			body: { name: "Someone Else" },
		});
		expect(locked.status).toBe(409);
	}, 60_000);

	it("records shares", async () => {
		expect(
			(
				await call(`/certificates/${certId}/shared`, {
					cookie: learner,
					body: { via: "linkedin-profile" },
				})
			).status,
		).toBe(200);
		expect(
			(
				await call(`/certificates/${certId}/shared`, {
					cookie: learner,
					body: { via: "myspace" },
				})
			).status,
		).toBe(422);
		const list = await json(
			await call(`/admin/certificates?courseId=${courseId}`, { cookie: admin }),
		);
		expect(list.certificates[0]).toMatchObject({
			id: certId,
			email: "cert-learner@academy.test",
			sharedVia: ["linkedin-profile"],
			status: "valid",
		});
	});

	it("confirms the certificate on the public verify lookup", async () => {
		const valid = await json(await call(`/verify/${certId.toLowerCase().replace(/-/g, "")}`));
		expect(valid.certificate).toMatchObject({
			status: "valid",
			id: certId,
			name: "Ana María García",
			academy: expect.any(String),
		});
		expect(valid.certificate.course.title).toBe("Launch your first AI agent");
		expect(valid.certificate.test).toEqual({ count: 15, bank: 24, pct: 80 });
		const unknown = await json(await call("/verify/YGA-0000-0000"));
		expect(unknown.certificate.status).toBe("unknown");
	});

	it("shows a revoked ID as revoked", async () => {
		expect(
			(await call(`/admin/certificates/${certId}/revoke`, { cookie: learner, body: {} }))
				.status,
		).toBe(403);
		const revoked = await call(`/admin/certificates/${certId}/revoke`, {
			cookie: admin,
			body: { reason: "Shared exam answers" },
		});
		expect(revoked.status).toBe(200);
		expect((await tutorKnows(learner)).exam.certificate.status).toBe("revoked");
		const lookup = await json(await call(`/verify/${certId}`));
		expect(lookup.certificate.status).toBe("revoked");
		expect(lookup.certificate.files).toBeNull();
		expect((await file(`/files/certificates/${certId}/certificate.pdf`)).status).toBe(410);

		const csv = await call(`/admin/certificates.csv?courseId=${courseId}`, { cookie: admin });
		const rows = parseCsv((await csv.text()).replace(/^\uFEFF/, ""));
		expect(rows[1]).toEqual(expect.arrayContaining([certId, "revoked", "Shared exam answers"]));

		const overview = await json(await call("/admin/certification", { cookie: admin }));
		expect(overview.stats).toMatchObject({
			issued: 1,
			live: 1,
			takers: 1,
			passRate: 100,
			firstTry: 0,
		});
		const row = overview.courses.find((r: { courseId: string }) => r.courseId === courseId);
		expect(row).toMatchObject({ status: "live", bank: 24, issued: 1 });
	});

	it("draws a design preview for the admin", async () => {
		const res = await call("/admin/certificate-design/preview", {
			cookie: admin,
			body: { courseId, design: { template: "modern" }, width: 800 },
		});
		expect(res.status).toBe(200);
		expect(pngSize(new Uint8Array(await res.arrayBuffer())).width).toBe(800);
		const saved = await call("/admin/certificate-design", {
			method: "PUT",
			cookie: admin,
			body: { scope: "course", courseId, design: { template: "badge", accent: "violet" } },
		});
		expect(saved.status).toBe(200);
		const design = await json(
			await call(`/admin/certificate-design?courseId=${courseId}`, { cookie: admin }),
		);
		expect(design.course.template).toBe("badge");
		expect(design.academy.template).toBe("classic");
	}, 60_000);

	it("sends a live exam back to draft when its bank shrinks", async () => {
		const q = (await db.select().from(examQuestions).all())[0];
		for (const row of (await db.select().from(examQuestions).all()).slice(0, 10)) {
			await call(`/admin/exam-questions/${row.id}`, { method: "DELETE", cookie: admin });
		}
		const detail = await json(await call(`/admin/courses/${courseId}/exam`, { cookie: admin }));
		expect(detail.exam.enabled).toBe(false);
		expect(detail.questions.some((x: { id: string }) => x.id === q.id)).toBe(false);
	});
});
