import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { localizedPath, safeNext, splitLocale } from "../app/lib/paths";
import { translate } from "../locales";
import { getDb } from "../server/db";
import { emailSenders, sendEmail } from "../server/lib/email";
import { can, canManageRole, PERMISSIONS, ROLES } from "../server/lib/permissions";
import { presignPut, r2KeyPresence } from "../server/lib/r2";
import { hit } from "../server/lib/rate-limit";
import { parseWidgetId } from "../server/lib/tutor";

describe("roles", () => {
	it("follows the design's permission grid", () => {
		expect(ROLES).toEqual(["owner", "admin", "editor", "support", "viewer"]);
		expect(can("owner", "system.manage")).toBe(true);
		expect(can("admin", "system.manage")).toBe(false);
		expect(can("admin", "settings.edit")).toBe(true);
		expect(can("editor", "videos.publish")).toBe(true);
		expect(can("editor", "settings.edit")).toBe(false);
		expect(can("support", "certificates.revoke")).toBe(true);
		expect(can("support", "courses.edit")).toBe(false);
		expect(can("viewer", "exports.download")).toBe(true);
		expect(can("viewer", "audiences.manage")).toBe(false);
		expect(can(null, "admin.access")).toBe(false);
		expect(can("owner", "components.scripts")).toBe(true);
		expect(can("admin", "components.scripts")).toBe(false);
		// Every role can open the admin and see reports.
		for (const role of ROLES) expect(can(role, "admin.access")).toBe(true);
		expect(Object.keys(PERMISSIONS).length).toBeGreaterThan(10);
	});

	it("doesn't let Admins change the Owner", () => {
		expect(canManageRole("admin", "owner")).toBe(false);
		expect(canManageRole("admin", "editor")).toBe(true);
		expect(canManageRole("owner", "owner")).toBe(true);
		expect(canManageRole("editor", "viewer")).toBe(false);
	});
});

describe("languages", () => {
	it("uses singular question and attempt labels on small exams", () => {
		expect(translate("en", "exam.cardQuestions", { count: 1, min: 5 })).toBe(
			"1 question · about 5 min",
		);
		expect(translate("en", "exam.cardQuestions", { count: 2, min: 5 })).toBe(
			"2 questions · about 5 min",
		);
		expect(translate("en", "exam.cardPass", { count: 1, pct: 100 })).toBe(
			"100% to pass · 1 try",
		);
		expect(translate("en", "exam.cardPass", { count: 3, pct: 80 })).toBe(
			"80% to pass · 3 tries",
		);
		expect(translate("es", "exam.cardQuestions", { count: 1, min: 5 })).toContain(
			"1 pregunta ·",
		);
		expect(translate("he", "exam.cardQuestions", { count: 1, min: 5 })).toContain("שאלה אחת");
		expect(translate("hi", "exam.cardPass", { count: 1, pct: 100 })).toContain("1 मौका");
	});

	it("translates with plurals and falls back to English", () => {
		expect(translate("en", "signIn.errors.mismatch", { count: 1 })).toBe(
			"That code doesn't match. 1 try left.",
		);
		expect(translate("en", "signIn.errors.mismatch", { count: 2 })).toBe(
			"That code doesn't match. 2 tries left.",
		);
		expect(translate("es", "signIn.errors.mismatch", { count: 2 })).toContain("2 intentos");
		expect(translate("he", "common.signIn")).toBe("כניסה");
		expect(translate("es", "email.subject", { academy: "A", code: "123 456" })).toBe(
			"Tu código de A: 123 456",
		);
	});

	it("keeps the default language at the root", () => {
		expect(localizedPath("/sign-in", "en", "en")).toBe("/sign-in");
		expect(localizedPath("/sign-in", "es", "en")).toBe("/es/sign-in");
		expect(localizedPath("/", "he", "en")).toBe("/he");
		expect(splitLocale("/es/sign-in", ["en", "es"], "en")).toEqual({
			locale: "es",
			rest: "/sign-in",
			prefixed: true,
		});
		expect(splitLocale("/sign-in", ["en", "es"], "en")).toEqual({
			locale: "en",
			rest: "/sign-in",
			prefixed: false,
		});
		expect(splitLocale("/fr/x", ["en", "es"], "en").prefixed).toBe(false);
	});

	it("only redirects to paths on this site after sign-in", () => {
		expect(safeNext("/my-learning")).toBe("/my-learning");
		expect(safeNext("//evil.test")).toBe("/");
		expect(safeNext("https://evil.test")).toBe("/");
		expect(safeNext("/\\evil.test")).toBe("/");
		expect(safeNext(null, "/es")).toBe("/es");
	});
});

describe("tutor widget code", () => {
	it("finds the widget ID in the pasted code", () => {
		expect(
			parseWidgetId(
				'<script src="https://widget.yourgpt.ai/script.js" id="yourgpt-chatbot" data-widget="w-123"></script>',
			),
		).toBe("w-123");
		expect(
			parseWidgetId(
				'<script src="/script.js" id="yourgpt-chatbot" widget="abcd1234"></script>',
			),
		).toBe("abcd1234");
		expect(parseWidgetId('window.YGC_WIDGET_ID = "legacy-id";')).toBe("legacy-id");
		expect(parseWidgetId("just-the-id-42")).toBe("just-the-id-42");
		expect(parseWidgetId('data-widget="<YOUR_WIDGET_ID>"')).toBeNull();
		expect(parseWidgetId("<p>nothing</p>")).toBeNull();
	});
});

describe("R2 uploads", () => {
	it("needs all three keys", () => {
		expect(r2KeyPresence(env).all).toBe(false);
		expect(
			r2KeyPresence({
				...env,
				R2_ACCOUNT_ID: "acc",
				R2_ACCESS_KEY_ID: "id",
				R2_SECRET_ACCESS_KEY: "s",
			}).all,
		).toBe(true);
	});

	it("signs a PUT for one key that expires in 15 minutes", async () => {
		const url = new URL(
			await presignPut(
				{
					...env,
					R2_ACCOUNT_ID: "acc123",
					R2_ACCESS_KEY_ID: "AKID",
					R2_SECRET_ACCESS_KEY: "SECRET",
				},
				"courses/intro/lesson 1/video.mp4",
			),
		);
		expect(url.host).toBe("acc123.r2.cloudflarestorage.com");
		expect(url.pathname).toBe("/academy-test-files/courses/intro/lesson%201/video.mp4");
		expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
		expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe("rate limits", () => {
	it("counts within a window and resets after it", async () => {
		const db = getDb(env.DB);
		expect((await hit(db, "t:key", 2, 60)).ok).toBe(true);
		expect((await hit(db, "t:key", 2, 60)).ok).toBe(true);
		const third = await hit(db, "t:key", 2, 60);
		expect(third.ok).toBe(false);
		expect(third.retryAfter).toBeGreaterThan(0);
		await env.DB.prepare("UPDATE rate_limits SET reset_at = 0 WHERE key = 't:key'").run();
		expect(await hit(db, "t:key", 2, 60)).toMatchObject({ ok: true, count: 1 });
	});
});

describe("email senders", () => {
	it("tries Email Sending, then SMTP, then the logs", async () => {
		expect(emailSenders(env)).toEqual(["email-sending", "log"]);
		expect(emailSenders({ ...env, SMTP_URL: "smtp://u:p@smtp.test:587" })).toEqual([
			"email-sending",
			"smtp",
			"log",
		]);
		const noBinding = { ...env, EMAIL: undefined as unknown as SendEmail };
		expect(emailSenders(noBinding)).toEqual(["log"]);
		const logged = await sendEmail(
			noBinding,
			null,
			{ to: "a@b.test", subject: "s", text: "t", html: "h" },
			"line",
		);
		expect(logged.via).toBe("log");
	});

	it("falls back to the logs when Email Sending refuses", async () => {
		const failing = {
			...env,
			EMAIL: {
				send: async () => {
					throw Object.assign(new Error("not verified"), {
						code: "E_SENDER_NOT_VERIFIED",
					});
				},
			} as unknown as SendEmail,
		};
		const result = await sendEmail(
			failing,
			null,
			{ to: "a@b.test", subject: "s", text: "t", html: "h" },
			"line",
		);
		expect(result.via).toBe("log");
		expect(result.errors[0]).toContain("E_SENDER_NOT_VERIFIED");
	});
});
