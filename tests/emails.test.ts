import { createExecutionContext, createMessageBatch } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq, like } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	certificates,
	courses,
	courseTranslations,
	emailSends,
	emailTemplates,
	examAttempts,
	exams,
	languages,
	lessons,
	lessonTranslations,
	progress,
	teamInvites,
	users,
} from "../db/schema";
import { LOCALES, localeDir } from "../locales";
import { getDb } from "../server/db";
import type { AppEnv } from "../server/env";
import { queue } from "../server/jobs";
import { defaultEmail, EMAIL_TEXTS } from "../server/lib/email-defaults";
import {
	cleanEmailDoc,
	DEFAULT_BRAND,
	EMAIL_LIMITS,
	EMAILS,
	type EmailDoc,
	type EmailKind,
	emailDef,
	emailProblems,
	newBlock,
	sampleVars,
} from "../server/lib/email-model";
import { renderEmail, textOn } from "../server/lib/email-render";
import { can } from "../server/lib/permissions";
import { getSetting, setSetting } from "../server/lib/settings";
import { ensureLearner, findOrCreateUser } from "../server/services/accounts";
import {
	courseCompleted,
	emailInactive,
	emailNewVideo,
	examFinished,
	uploadReady,
	uploadRejected,
	weeklySummary,
	welcomeLearner,
} from "../server/services/email-events";
import { deliver, notify, sweepEmails } from "../server/services/emails";
import { inviteMembers, resendInvite } from "../server/services/team";
import { call, json, ORIGIN, signIn } from "./helpers";
import worker from "./worker";

const db = getDb(env.DB);
const KINDS = EMAILS.map((e) => e.id) as EmailKind[];

type Sent = { to: string; subject: string; html: string; text: string; headers?: object };

/** The app's bindings with a mailbox instead of a sender, and a queue that only collects. */
function mailbox(
	refuse: (to: string) => Error | null = () => null,
	siteUrl: string = env.SITE_URL,
) {
	const sent: Sent[] = [];
	const jobs: { kind: string; emailId?: string; lessonId?: string }[] = [];
	/** The size of each batch. A real queue takes 100 messages at most. */
	const batches: number[] = [];
	const box = {
		...env,
		SITE_URL: siteUrl,
		EMAIL: {
			send: async (m: Sent) => {
				const error = refuse(m.to);
				if (error) throw error;
				sent.push(m);
			},
		},
		JOBS: {
			send: async (m: (typeof jobs)[0]) => void jobs.push(m),
			sendBatch: async (list: { body: (typeof jobs)[0] }[]) => {
				batches.push(list.length);
				jobs.push(...list.map((m) => m.body));
			},
		},
	} as unknown as AppEnv;
	/** Runs what's queued, and returns the message ids to try again. */
	const run = async () => {
		const batch = createMessageBatch(
			"yourgpt-academy-jobs",
			jobs.splice(0).map((body, i) => ({
				id: `${i}`,
				timestamp: new Date(),
				attempts: 1,
				body,
			})),
		);
		const retried: string[] = [];
		for (const m of batch.messages)
			m.retry = () => void retried.push((m.body as { emailId: string }).emailId);
		await queue(batch, box);
		return retried;
	};
	return { env: box, sent, jobs, batches, run };
}

function render(
	doc: EmailDoc,
	vars: Record<string, string>,
	locale: "en" | "es" | "hi" | "he" = "en",
) {
	return renderEmail(doc, {
		locale,
		dir: localeDir(locale),
		defaultLocale: "en",
		vars: { academy: "Acme", ...vars },
		brand: DEFAULT_BRAND,
		origin: "https://academy.test",
		logo: null,
	});
}

const textDoc = (text: string, subject = "Hi"): EmailDoc => ({
	subject: { en: subject },
	preheader: {},
	blocks: [newBlock("text", { text: { en: { text } } })],
});

describe("drawing an email", () => {
	it("has a complete default for every email in every language", () => {
		for (const kind of KINDS)
			for (const locale of LOCALES) {
				const doc = defaultEmail(kind);
				expect(emailProblems(kind, doc, locale), `${kind} ${locale}`).toEqual([]);
				const out = render(doc, sampleVars(kind, "Acme"), locale);
				expect(out.subject.length, `${kind} ${locale}`).toBeGreaterThan(3);
				expect(`${out.subject}${out.text}${out.html}`, `${kind} ${locale}`).not.toMatch(
					/\{\w+\}/,
				);
			}
	});

	it("writes Hebrew right to left", () => {
		const he = render(defaultEmail("welcome"), sampleVars("welcome", "Acme"), "he");
		expect(he.html).toContain('<html lang="he" dir="rtl">');
		expect(he.html).toContain("text-align:right");
		const en = render(defaultEmail("welcome"), sampleVars("welcome", "Acme"));
		expect(en.html).toContain('dir="ltr"');
		expect(en.html).not.toContain("text-align:right");
	});

	it("escapes variables and typed text", () => {
		const out = render(textDoc("Hi {name} <script>alert(1)</script>"), {
			name: '<img src=x onerror="alert(1)">',
		});
		expect(out.html).not.toMatch(/<script|<img/);
		expect(out.html).toContain("&#60;img src=x onerror=&#34;alert(1)&#34;&#62;");
	});

	it("a variable can't add a link or formatting", () => {
		const out = render(textDoc("Hi {name}"), { name: "[free](https://evil.test) **x**" });
		expect(out.html).not.toMatch(/<a |<strong>/);
		expect(out.html).toContain("[free](https://evil.test) **x**");
	});

	it("drops unsafe links", () => {
		const doc = textDoc("[tap](javascript:alert(1)) [ok](https://ok.test/?q={name})");
		doc.blocks.push(
			newBlock("button", {
				data: { url: "{link}" },
				text: { en: { label: "Go" } },
			}),
		);
		const out = render(doc, { name: 'a&b="', link: "javascript:alert(1)" });
		expect(out.html).not.toContain('href="javascript');
		expect(out.html).toContain('href="https://ok.test/?q=a%26b%3D%22"');
		expect(out.html).not.toContain(">Go</a>");
	});

	it("a subject can't add a header", () => {
		const out = render(textDoc("x", "For {name}"), { name: "Ana\r\nBcc: all@evil.test" });
		expect(out.subject).toBe("For Ana Bcc: all@evil.test");
		expect(cleanEmailDoc(textDoc("x", "A\r\nBcc: b@evil.test")).subject.en).not.toMatch(
			/[\r\n]/,
		);
	});

	it("leaves out a line whose variable is empty, and formats the rest", () => {
		const out = render(textDoc("Hi {name},\n\n**Bold** and [site](https://a.test)"), {
			name: "",
		});
		expect(out.text).toBe("Bold and site (https://a.test)\n");
		expect(out.html).toContain("<strong>Bold</strong>");
	});

	it("falls back to the default language, and keeps button text readable", () => {
		expect(render(textDoc("Only English"), {}, "es").text).toContain("Only English");
		expect(textOn("#FFFFFF")).toBe("#09090B");
		expect(textOn("#18181B")).toBe("#FFFFFF");
	});

	it("finds what stops a template from working", () => {
		const codes = (kind: EmailKind, doc: EmailDoc) =>
			emailProblems(kind, doc, "en").map((p) => p.code);
		expect(codes("welcome", textDoc("Hi {nmae}"))).toEqual(["unknown_variable"]);
		expect(codes("welcome", textDoc("[x](javascript:alert(1))"))).toContain("bad_link");
		expect(codes("welcome", { ...textDoc("x"), subject: {} })).toEqual(["subject_required"]);
		expect(codes("sign-in-code", textDoc("x"))).toEqual(["code_in_subject", "code_required"]);
		expect(codes("team-invite", textDoc("x"))).toEqual(["link_required"]);
		const svg = textDoc("x");
		svg.blocks.push(newBlock("image", { data: { src: "https://a.test/x.svg" } }));
		expect(codes("welcome", svg)).toEqual(["bad_image"]);
	});
});

describe("the email module", () => {
	let owner: string;
	let ownerId: string;
	let courseId: string;
	let lessonIds: string[];

	const rowsOf = (kind: EmailKind) =>
		db.select().from(emailSends).where(eq(emailSends.kind, kind)).all();
	const rowsOfTemplates = () => db.select().from(emailTemplates).all();
	const person = async (email: string, more: Partial<typeof users.$inferInsert> = {}) =>
		(
			await db
				.insert(users)
				.values({ email, locale: "en", ...more })
				.returning()
		)[0];
	const set = (kind: EmailKind, enabled: boolean, cookie = owner) =>
		call(`/admin/emails/${kind}/switch`, { method: "PUT", cookie, body: { enabled } });

	beforeAll(async () => {
		owner = await signIn("mail-owner@academy.test");
		await db
			.update(users)
			.set({ role: "owner" })
			.where(eq(users.email, "mail-owner@academy.test"));
		ownerId = (await db.select().from(users).where(eq(users.role, "owner")).get())!.id;
		await db.delete(languages);
		await db.insert(languages).values([
			{ code: "en", enabled: true, isDefault: true, position: 0 },
			{ code: "es", enabled: true, isDefault: false, position: 1 },
			{ code: "he", enabled: true, isDefault: false, position: 2 },
		]);
		const [course] = await db
			.insert(courses)
			.values({ slug: "mail-course", visibility: "public", originalLocale: "en" })
			.returning();
		courseId = course.id;
		await db.insert(courseTranslations).values([
			{ courseId, locale: "en", title: "Agents 101" },
			{ courseId, locale: "es", title: "Agentes 101" },
		]);
		const made = await db
			.insert(lessons)
			.values(
				[1, 2].map((n) => ({
					courseId,
					slug: `v${n}`,
					position: n,
					status: "published" as const,
					publishedAt: new Date(),
					originalLocale: "en",
				})),
			)
			.returning();
		lessonIds = made.map((l) => l.id);
		await db.insert(lessonTranslations).values(
			lessonIds.map((lessonId, i) => ({
				lessonId,
				locale: "en",
				title: `Video ${i + 1}`,
			})),
		);
		const academy = await getSetting(db, "academy");
		await setSetting(db, "academy", {
			...academy,
			contactEmail: "team@academy.test",
			timeZone: "UTC",
		});
	});
	beforeEach(async () => {
		await db.delete(emailSends);
		await db.delete(emailTemplates);
	});

	it("only Owners and Admins can change emails", async () => {
		expect(
			["owner", "admin", "editor", "support", "viewer"].filter((r) =>
				can(r as "owner", "emails.edit"),
			),
		).toEqual(["owner", "admin"]);
		const learner = await signIn("mail-nobody@academy.test");
		const editor = await signIn("mail-editor@academy.test");
		await db
			.update(users)
			.set({ role: "editor" })
			.where(eq(users.email, "mail-editor@academy.test"));
		for (const cookie of [learner, editor]) {
			expect((await set("welcome", false, cookie)).status).toBe(403);
			for (const [path, method] of [
				["/admin/emails/welcome/template", "PUT"],
				["/admin/emails/welcome/template", "DELETE"],
				["/admin/emails/welcome/test", "POST"],
				["/admin/emails/settings", "PUT"],
			])
				expect((await call(path, { method, cookie, body: {} })).status, path).toBe(403);
		}
		expect(
			(
				await call("/admin/emails/nope/switch", {
					method: "PUT",
					cookie: owner,
					body: { enabled: true },
				})
			).status,
		).toBe(404);
	});

	it("codes and team invites can't be switched off", async () => {
		for (const kind of ["sign-in-code", "test-code", "team-invite"] as const) {
			expect((await set(kind, false)).status).toBe(409);
			// Even a row written some other way doesn't switch one off.
			await db.insert(emailTemplates).values({ kind, enabled: false });
		}
		const box = mailbox();
		const status = await notify(box.env, db, {
			kind: "team-invite",
			key: "t1",
			to: "new@academy.test",
			locale: "en",
			vars: { inviter: "Ana", role: "an Editor", link: "http://academy.test/x" },
		});
		expect(status).toBe("queued");
		await box.run();
		expect(box.sent[0].subject).toBe(
			"Ana invited you to run Your academy".replace(
				"Your academy",
				(await getSetting(db, "academy")).name,
			),
		);
	});

	it("shares its switches with the older settings", async () => {
		expect((await set("upload-ready", false)).status).toBe(200);
		expect((await getSetting(db, "notifications")).upload).toBe(false);
		expect((await set("call-booked", false)).status).toBe(200);
		expect((await getSetting(db, "booking")).emailInvitees).toBe(false);
		await set("upload-ready", true);
		await set("call-booked", true);
		expect((await getSetting(db, "notifications")).upload).toBe(true);
	});

	it("sends an edited template in the learner's language, then the default after a reset", async () => {
		const doc = defaultEmail("welcome");
		doc.subject.es = "Hola desde {academy}";
		doc.blocks.push(newBlock("quote", { text: { en: { text: "PS: extra" } } }));
		const saved = await call("/admin/emails/welcome/template", {
			method: "PUT",
			cookie: owner,
			body: { doc },
		});
		expect(saved.status).toBe(200);
		const box = mailbox();
		const name = (await getSetting(db, "academy")).name;
		await welcomeLearner(box.env, db, await person("es1@academy.test", { locale: "es" }));
		await box.run();
		expect(box.sent[0].subject).toBe(`Hola desde ${name}`);
		expect(box.sent[0].html).toContain("PS: extra");
		expect(box.sent[0].html).toContain("http://academy.test/es/");

		await call("/admin/emails/welcome/template", { method: "DELETE", cookie: owner });
		await welcomeLearner(box.env, db, await person("es2@academy.test", { locale: "es" }));
		await box.run();
		expect(box.sent[1].subject).toBe(
			EMAIL_TEXTS.es.emails.welcome.subject.replace("{academy}", name),
		);
	});

	it("refuses a broken template and a test of one", async () => {
		const body = { doc: { ...defaultEmail("sign-in-code"), blocks: [] } };
		const res = await call("/admin/emails/sign-in-code/template", {
			method: "PUT",
			cookie: owner,
			body,
		});
		expect(res.status).toBe(422);
		expect((await json(res)).problems[0].code).toBe("code_required");
		const test = await call("/admin/emails/sign-in-code/test", { cookie: owner, body });
		expect(test.status).toBe(422);
	});

	it("a test goes only to the person who asked", async () => {
		const res = await json(
			await call("/admin/emails/inactivity/test", {
				cookie: owner,
				body: { doc: defaultEmail("inactivity"), locale: "he", to: "other@academy.test" },
			}),
		);
		expect(res).toMatchObject({ ok: true, to: "mail-owner@academy.test" });
	});

	it("saves the shared look, and checks it", async () => {
		const save = (body: unknown) =>
			call("/admin/emails/settings", { method: "PUT", cookie: owner, body });
		expect((await save({ inactiveDays: 1 })).status).toBe(422);
		await save({
			brand: { accent: "red;}", background: "#FFEEDD", footer: { en: "1 Main St", xx: "x" } },
		});
		expect(await getSetting(db, "emails.brand")).toEqual({
			accent: DEFAULT_BRAND.accent,
			background: "#FFEEDD",
			showLogo: true,
			footer: { en: "1 Main St" },
		});
	});

	it("a repeated event sends once, even with two queue messages for it", async () => {
		const box = mailbox();
		const user = await person("once@academy.test");
		await welcomeLearner(box.env, db, user);
		await welcomeLearner(box.env, db, user);
		expect(box.jobs).toHaveLength(1);
		box.jobs.push({ ...box.jobs[0] });
		await box.run();
		expect(box.sent).toHaveLength(1);
		const [row] = await rowsOf("welcome");
		expect(row).toMatchObject({ status: "sent", attempts: 1, vars: null });
		expect(await deliver(box.env, db, row.id)).toBeNull();
		await Promise.all([1, 2].map(() => welcomeLearner(box.env, db, user)));
		expect(box.jobs).toHaveLength(0);
	});

	it("one failed send is retried alone and doesn't stop the others", async () => {
		let down = true;
		const box = mailbox((to) =>
			down && to === "bad@academy.test" ? new Error("E_DELIVERY_FAILED") : null,
		);
		for (const n of ["bad", "good1", "good2"])
			await welcomeLearner(box.env, db, await person(`${n}@academy.test`));
		const retried = await box.run();
		expect(box.sent.map((m) => m.to).sort()).toEqual([
			"good1@academy.test",
			"good2@academy.test",
		]);
		const bad = (await rowsOf("welcome")).find((r) => r.email.startsWith("bad"))!;
		expect(retried).toEqual([bad.id]);
		expect(bad.status).toBe("queued");
		expect(bad.error).toContain("E_DELIVERY_FAILED");
		down = false;
		expect(await deliver(box.env, db, bad.id)).toBe("sent");
		expect(box.sent).toHaveLength(3);
	});

	it("gives up after four tries, or at once when the address is blocked", async () => {
		const box = mailbox(() => new Error("down"));
		await welcomeLearner(box.env, db, await person("never@academy.test"));
		const id = box.jobs[0].emailId!;
		const seen = [];
		for (let i = 0; i < 5; i++) seen.push(await deliver(box.env, db, id));
		expect(seen).toEqual(["queued", "queued", "queued", "failed", null]);
		const blocked = mailbox(() =>
			Object.assign(new Error("no"), { code: "E_RECIPIENT_SUPPRESSED" }),
		);
		await welcomeLearner(blocked.env, db, await person("blocked@academy.test"));
		expect(await deliver(blocked.env, db, blocked.jobs[0].emailId!)).toBe("failed");
	});

	it("at the daily limit the rest wait, and go out when there's room again", async () => {
		let room = 2;
		const full = Object.assign(new Error("Daily limit exceeded"), {
			code: "E_DAILY_LIMIT_EXCEEDED",
		});
		const box = mailbox(() => (room-- > 0 ? null : full));
		for (let i = 0; i < 5; i++)
			await welcomeLearner(box.env, db, await person(`limit${i}@academy.test`));
		// Trying again in a minute can't help, so the queue isn't asked to.
		expect(await box.run()).toEqual([]);
		expect(box.sent).toHaveLength(2);
		const waiting = async () =>
			(await rowsOf("welcome")).filter((r) => r.status === "queued" && r.vars);
		expect(await waiting()).toHaveLength(3);
		expect((await waiting())[0].error).toContain("daily email limit");

		// Still full, for longer than an email's four tries.
		const later = async (hours: number) => {
			await sweepEmails(box.env, db, Date.now() + hours * 3600_000);
			return box.run();
		};
		for (let hour = 1; hour <= 6; hour++) expect(await later(hour)).toEqual([]);
		expect((await waiting()).map((r) => r.attempts)).toEqual([0, 0, 0]);

		room = 10;
		await later(7);
		expect(new Set(box.sent.map((m) => m.to)).size).toBe(5);
		expect(box.sent).toHaveLength(5);
		expect(await waiting()).toHaveLength(0);
	});

	it("sending too fast is tried again soon, and doesn't use up an email's tries", async () => {
		let busy = true;
		const box = mailbox(() => (busy ? new Error("E_RATE_LIMIT_EXCEEDED") : null));
		await welcomeLearner(box.env, db, await person("fast@academy.test"));
		const id = box.jobs[0].emailId!;
		for (let i = 0; i < 6; i++) expect(await deliver(box.env, db, id)).toBe("queued");
		busy = false;
		expect(await deliver(box.env, db, id)).toBe("sent");
	});

	it("the hourly job takes more than one batch of waiting emails", async () => {
		const box = mailbox();
		const rows = Array.from({ length: 230 }, (_, i) => ({
			kind: "welcome",
			dedupeKey: `backlog:${i}`,
			email: `backlog${i}@academy.test`,
			vars: {},
		}));
		for (let i = 0; i < rows.length; i += 10)
			await db.insert(emailSends).values(rows.slice(i, i + 10));
		await sweepEmails(box.env, db, Date.now() + 3600_000);
		expect(new Set(box.jobs.map((j) => j.emailId)).size).toBe(230);
		expect(Math.max(...box.batches)).toBeLessThanOrEqual(100);
	});

	it("the hourly job picks up lost messages, and never resends a half-sent one", async () => {
		const box = mailbox();
		await welcomeLearner(box.env, db, await person("lost@academy.test"));
		await welcomeLearner(box.env, db, await person("crash@academy.test"));
		box.jobs.splice(0);
		await db
			.update(emailSends)
			.set({ status: "sending" })
			.where(eq(emailSends.email, "crash@academy.test"));
		await sweepEmails(box.env, db);
		expect(box.jobs).toHaveLength(0);
		await sweepEmails(box.env, db, Date.now() + 2 * 3600_000);
		expect(box.jobs).toHaveLength(1);
		await box.run();
		expect(box.sent.map((m) => m.to)).toEqual(["lost@academy.test"]);
		const crash = (await rowsOf("welcome")).find((r) => r.email.startsWith("crash"));
		expect(crash?.status).toBe("failed");
	});

	it("switched off, nothing goes out, even what was already queued", async () => {
		const box = mailbox();
		await welcomeLearner(box.env, db, await person("off1@academy.test"));
		await set("welcome", false);
		await welcomeLearner(box.env, db, await person("off2@academy.test"));
		await box.run();
		expect(box.sent).toEqual([]);
		expect((await rowsOf("welcome")).map((r) => r.status)).toEqual(["skipped"]);
	});

	it("signing up sends the welcome once", async () => {
		await signIn("fresh@academy.test");
		const count = async () =>
			(await rowsOf("welcome")).filter((r) => r.email === "fresh@academy.test").length;
		expect(await count()).toBe(1);
	});

	it("finishing a course and both exam results send once each", async () => {
		const box = mailbox();
		const user = await person("exam@academy.test", { name: "Ana" });
		await courseCompleted(box.env, db, user.id, courseId);
		await courseCompleted(box.env, db, user.id, courseId);
		const [exam] = await db.insert(exams).values({ courseId, enabled: true }).returning();
		const attempt = async (passed: boolean) =>
			(
				await db
					.insert(examAttempts)
					.values({
						examId: exam.id,
						userId: user.id,
						locale: "en",
						questionIds: [],
						score: passed ? 13 : 9,
						total: 15,
						passed,
						submittedAt: new Date("2026-01-05T10:00:00Z"),
						expiresAt: new Date(),
					} as typeof examAttempts.$inferInsert)
					.returning()
			)[0].id;
		const failed = await attempt(false);
		await examFinished(box.env, db, failed);
		await examFinished(box.env, db, failed);
		const passed = await attempt(true);
		await db.insert(certificates).values({
			id: "YGA-TEST-0001",
			userId: user.id,
			courseId,
			attemptId: passed,
			nameOnCertificate: "Ana",
			nameEditableUntil: new Date(),
			score: 13,
			total: 15,
			locale: "en",
		} as typeof certificates.$inferInsert);
		await examFinished(box.env, db, passed);
		await box.run();
		expect(box.sent.map((m) => m.subject)).toEqual([
			"You finished Agents 101",
			"Your Agents 101 exam result",
			"You passed the Agents 101 exam",
		]);
		expect(box.sent[1].text).toContain("Tries left: 2");
		expect(box.sent[1].text).toMatch(/try again from January 6, 2026/);
		expect(box.sent[2].html).toContain("http://academy.test/certificates/YGA-TEST-0001");
	});

	it("a new video reaches opted-in learners who started the course, once", async () => {
		const fan = await person("fan@academy.test", { newsOptIn: true, locale: "es" });
		const quiet = await person("quiet@academy.test");
		await person("elsewhere@academy.test", { newsOptIn: true });
		await db
			.insert(progress)
			.values([fan, quiet].map((u) => ({ userId: u.id, lessonId: lessonIds[0] })));
		const box = mailbox(undefined, "https://academy.test");
		await emailNewVideo(box.env, db, lessonIds[1]);
		await emailNewVideo(box.env, db, lessonIds[1]);
		await box.run();
		expect(box.sent.map((m) => m.to)).toEqual(["fan@academy.test"]);
		expect(box.sent[0].subject).toContain("Agentes 101");
		expect(box.sent[0].html).toContain("https://academy.test/es/unsubscribe?u=");
		expect(box.sent[0].headers).toMatchObject({
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		});
	});

	it("publishing announces a video the first time only", async () => {
		const [lesson] = await db
			.insert(lessons)
			.values({ courseId, slug: "v3", position: 3, status: "draft", originalLocale: "en" })
			.returning();
		const box = mailbox();
		for (const status of ["published", "draft", "published"]) {
			const res = await worker.fetch(
				new Request(`${ORIGIN}/api/admin/lessons/${lesson.id}`, {
					method: "PATCH",
					headers: {
						"content-type": "application/json",
						cookie: owner,
						origin: ORIGIN,
					},
					body: JSON.stringify({ status }),
				}) as Request<unknown, IncomingRequestCfProperties>,
				box.env,
				createExecutionContext(),
			);
			expect(res.status).toBe(200);
		}
		expect(box.jobs).toMatchObject([{ kind: "email-new-video", lessonId: lesson.id }]);
		await db.delete(lessons).where(eq(lessons.id, lesson.id));
	});

	it("reminds a learner who stopped, once per break", async () => {
		const now = Date.now();
		const days = (n: number) => new Date(now - n * 86_400_000);
		const idle = await person("idle@academy.test", { newsOptIn: true, lastActiveAt: days(15) });
		const active = await person("active@academy.test", {
			newsOptIn: true,
			lastActiveAt: days(2),
		});
		const optedOut = await person("out@academy.test", { lastActiveAt: days(15) });
		const done = await person("done@academy.test", { newsOptIn: true, lastActiveAt: days(15) });
		await db.insert(progress).values([
			...[idle, active, optedOut, done].map((u) => ({
				userId: u.id,
				lessonId: lessonIds[0],
				completedAt: new Date(),
			})),
			{ userId: done.id, lessonId: lessonIds[1], completedAt: new Date() },
		]);
		const box = mailbox();
		await emailInactive(box.env, db, now);
		await emailInactive(box.env, db, now + 3600_000);
		await box.run();
		expect(box.sent.map((m) => m.to)).toEqual(["idle@academy.test"]);
		expect(box.sent[0].text).toContain("Video 2");
		expect(box.sent[0].text).toContain("/courses/mail-course/v2");
	});

	it("tells the team about folders and the week", async () => {
		const box = mailbox();
		const upload = { id: "u1", folder: "intro", courseId };
		await uploadReady(box.env, db, upload);
		await uploadReady(box.env, db, upload);
		for (let i = 0; i < 2; i++)
			await uploadRejected(box.env, db, { ...upload, problems: ["video.mp4 is missing"] });
		const monday = Date.parse("2026-01-05T09:00:00Z");
		expect(await weeklySummary(box.env, db, monday)).toContain("off");
		await set("weekly-summary", true);
		expect(await weeklySummary(box.env, db, monday - 86_400_000)).toContain("isn't Monday");
		await weeklySummary(box.env, db, monday);
		await weeklySummary(box.env, db, monday + 3600_000);
		await box.run();
		expect(box.sent.map((m) => m.to)).toEqual(Array(3).fill("team@academy.test"));
		expect(box.sent.map((m) => m.subject).slice(0, 2)).toEqual([
			"Ready for review: intro",
			"Problem with the folder intro",
		]);
		expect(box.sent[1].text).toContain("video.mp4 is missing");
	});

	it("refuses content over a limit instead of cutting it", async () => {
		const save = (doc: EmailDoc) =>
			call("/admin/emails/welcome/template", { method: "PUT", cookie: owner, body: { doc } });
		const problems = async (doc: EmailDoc) => {
			const res = await save(doc);
			expect(res.status).toBe(422);
			return (await json(res)).problems;
		};
		const { text, line, blocks, footer } = EMAIL_LIMITS;
		expect(await problems(textDoc("x".repeat(text + 500)))).toMatchObject([
			{ code: "too_long", detail: "Text", locale: "en", max: text },
		]);
		expect(await problems(textDoc("Hi", "s".repeat(line + 40)))).toMatchObject([
			{ code: "too_long", detail: "Subject", locale: "en", max: line },
		]);
		const many = {
			...textDoc("Hi"),
			blocks: Array.from({ length: blocks + 8 }, () => newBlock("divider")),
		};
		expect(await problems(many)).toMatchObject([{ code: "too_many_blocks", max: blocks }]);
		expect(await rowsOfTemplates()).toHaveLength(0);

		// Right at the limits, everything is kept.
		const full = textDoc("x".repeat(text), "s".repeat(line));
		full.blocks.push(...Array.from({ length: blocks - 1 }, () => newBlock("divider")));
		const saved = await json<{ doc: EmailDoc }>(await save(full));
		expect(saved.doc.blocks).toHaveLength(blocks);
		expect(saved.doc.blocks[0].text.en.text).toHaveLength(text);
		expect(saved.doc.subject.en).toHaveLength(line);

		const before = await getSetting(db, "emails.brand");
		const res = await call("/admin/emails/settings", {
			method: "PUT",
			cookie: owner,
			body: { brand: { ...DEFAULT_BRAND, footer: { en: "f".repeat(footer + 1) } } },
		});
		expect(res.status).toBe(422);
		expect(await getSetting(db, "emails.brand")).toEqual(before);
	});

	it("says which team invites didn't go out", async () => {
		const box = mailbox((to) =>
			to.startsWith("bad") ? new Error("E_RECIPIENT_SUPPRESSED") : null,
		);
		const actor = { id: ownerId, name: "Owner", email: "mail-owner@academy.test" };
		const result = await inviteMembers(box.env, db, {
			emails: ["good-invite@academy.test", "bad-invite@academy.test"],
			role: "viewer",
			courseAccess: null,
			actor: { ...actor, role: "owner" },
			origin: ORIGIN,
		});
		expect(result.invited).toHaveLength(2);
		expect(result.unsent).toEqual(["bad-invite@academy.test"]);
		for (const [email, sent] of [
			["good-invite@academy.test", true],
			["bad-invite@academy.test", false],
		] as const) {
			const invite = (await db
				.select()
				.from(teamInvites)
				.where(eq(teamInvites.email, email))
				.get())!;
			expect(await resendInvite(box.env, db, invite, actor, ORIGIN), email).toBe(sent);
		}
	});

	it("an invited learner's language is the academy's until they first sign in", async () => {
		await db.update(languages).set({ isDefault: false });
		await db.update(languages).set({ isDefault: true }).where(eq(languages.code, "es"));
		const invited = await ensureLearner(db, "lang@academy.test", { source: "invite" });
		await db.update(languages).set({ isDefault: false });
		await db.update(languages).set({ isDefault: true }).where(eq(languages.code, "en"));
		expect(invited.locale).toBe("es");

		const enter = (locale: string) =>
			findOrCreateUser(db, invited.email, { newsOptIn: false, locale });
		const first = await enter("he");
		expect(first).toMatchObject({ locale: "he", firstSignIn: true });
		const box = mailbox();
		await welcomeLearner(box.env, db, first);
		await box.run();
		expect(box.sent[0].html).toContain('dir="rtl"');
		// Later sign-ins keep the language they have.
		expect(await enter("en")).toMatchObject({ locale: "he", firstSignIn: false });
	});

	it("the folder notice says a file is missing", async () => {
		const files = ["sample.mp4", "poster.webp", "captions/en.vtt"].map((path) => ({
			path: `sample/${path}`,
			size: 10,
		}));
		const started = await call("/admin/uploads", {
			cookie: owner,
			body: { courseId, folder: "sample", files },
		});
		expect(started.status).toBe(200);
		const { uploadId } = await json(started);
		const done = await call(`/admin/uploads/${uploadId}/complete`, { cookie: owner, body: {} });
		expect(done.status).toBe(422);
		const [row] = await rowsOf("upload-missing");
		expect(row.vars?.problems).toContain("poster.webp: This file is missing.");
	});

	it("unsubscribes with one click, without signing in, and can be undone", async () => {
		const user = await person("news@academy.test", { newsOptIn: true });
		await db.insert(progress).values({ userId: user.id, lessonId: lessonIds[0] });
		const box = mailbox();
		await emailNewVideo(box.env, db, lessonIds[1]);
		await box.run();
		const mail = box.sent.find((m) => m.to === "news@academy.test")!;
		const query = /unsubscribe(\?u=\S+)/.exec(mail.text)![1];
		const opted = async () =>
			(await db.select().from(users).where(eq(users.id, user.id)).get())!.newsOptIn;
		const post = (path: string, q = query) =>
			call(`/email/${path}${q}`, { method: "POST", origin: null });

		expect((await post("unsubscribe", `${query.slice(0, -1)}!`)).status).toBe(403);
		expect((await post("unsubscribe", query.replace(user.id, ownerId))).status).toBe(403);
		expect(await opted()).toBe(true);
		expect((await post("unsubscribe")).status).toBe(200);
		expect(await opted()).toBe(false);

		// Already queued when they unsubscribed: skipped.
		await notify(box.env, db, {
			kind: "inactivity",
			key: "late",
			to: user.email,
			userId: user.id,
			locale: "en",
			vars: {},
		});
		const before = box.sent.length;
		await box.run();
		expect(box.sent).toHaveLength(before);
		const late = await db
			.select()
			.from(emailSends)
			.where(and(eq(emailSends.userId, user.id), like(emailSends.dedupeKey, "late")))
			.get();
		expect(late?.status).toBe("skipped");
		const undo = await call(`/email/resubscribe${query}`, { method: "POST" });
		expect(undo.status).toBe(200);
		expect(await opted()).toBe(true);
	});

	it("every optional email carries the unsubscribe link, and no other does", () => {
		for (const kind of KINDS)
			expect(!!emailDef(kind).optional, kind).toBe(emailDef(kind).group === "news");
	});
});
