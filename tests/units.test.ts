import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { splitLinks } from "../app/components/linked-text";
import { type Frame, matchFrame, placeChapters, titleSpokenAt } from "../app/lib/chapter-times";
import { localizedPath, safeNext, splitLocale } from "../app/lib/paths";
import { updatePrompt } from "../app/lib/update-prompt";
import { translate } from "../locales";
import pkg from "../package.json";
import { getDb } from "../server/db";
import { type AppEnv, WORKER_NAME } from "../server/env";
import { emailSenders, sendEmail } from "../server/lib/email";
import { can, canManageRole, PERMISSIONS, ROLES } from "../server/lib/permissions";
import { presignPut, r2KeyPresence } from "../server/lib/r2";
import { hit } from "../server/lib/rate-limit";
import { parseWidgetId } from "../server/lib/tutor";
import { liveVariables } from "../server/services/status";
import { addWorkflowUrl, ownRepo, updateWorkflowUrl } from "../server/services/updates";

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

describe("tutor widget ID", () => {
	it("takes the ID alone or finds it in the pasted install code", () => {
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
				"video/mp4",
			),
		);
		expect(url.host).toBe("acc123.r2.cloudflarestorage.com");
		expect(url.pathname).toBe("/academy-test-files/courses/intro/lesson%201/video.mp4");
		expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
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

describe("links in descriptions", () => {
	it("finds web addresses and leaves the sentence's punctuation out", () => {
		expect(splitLinks("Docs: https://a.test/x?y=1. (See https://b.test/w_(z)) end")).toEqual([
			{ text: "Docs: " },
			{ text: "https://a.test/x?y=1", href: "https://a.test/x?y=1" },
			{ text: ". (See " },
			{ text: "https://b.test/w_(z)", href: "https://b.test/w_(z)" },
			{ text: ") end" },
		]);
	});
	it("never links anything but http and https", () => {
		const text = "javascript:alert(1) data:text/html,x <b>hi</b> ftp://a.test";
		expect(splitLinks(text)).toEqual([{ text }]);
	});
});

describe("chapter times from the video", () => {
	/** Four pictures, 10 seconds each, a frame a second. */
	const picture = (n: number) => Array.from({ length: 30 }, (_, i) => (i * 7 + n * 90) % 256);
	const frames: Frame[] = Array.from({ length: 40 }, (_, time) => ({
		time,
		pixels: picture(Math.floor(time / 10)),
	}));
	const image = (file: string, title: string, n: number) => ({ file, title, pixels: picture(n) });

	it("orders chapters by the video, and starts them at the change of picture", () => {
		const images = [
			image("chapters/end.webp", "End", 2),
			image("chapters/intro.webp", "Intro", 0),
			image("chapters/middle.webp", "Middle", 1),
		];
		const found = placeChapters(frames, images, []);
		expect(found?.map((c) => c.file)).toEqual([
			"chapters/intro.webp",
			"chapters/middle.webp",
			"chapters/end.webp",
		]);
		expect(found?.map((c) => c.startSec)).toEqual([0, 10, 20]);
	});
	it("starts a chapter where the captions say its title, even across two cues", () => {
		const cues = [
			{ start: 1, text: "Live now" }, // before the previous chapter's image: not this one
			{ start: 6.4, text: "Next: live" },
			{ start: 7, text: "now, in the app." },
		];
		expect(titleSpokenAt(cues, "Live now", 3, 12)).toBe(6.4);
		const middle = [image("a", "Intro", 0), image("b", "Live now", 1)];
		const late = frames.map((f) => (f.time < 3 ? f : { ...f, pixels: picture(1) }));
		expect(placeChapters(late, middle, [{ start: 2.7, text: "Live now" }])?.[1].startSec).toBe(
			2,
		);
	});
	it("gives up when an image isn't in the video, or two show the same moment", () => {
		expect(
			matchFrame(
				frames,
				picture(0).map((v) => 255 - v),
			),
		).toBeNull();
		expect(placeChapters(frames, [image("a", "A", 0), image("b", "B", 0)], [])).toBeNull();
	});
});

describe("the update workflow's address", () => {
	it("points to the deployer's own repo, never ours", () => {
		expect(updateWorkflowUrl()).toBe(
			"https://github.com/acme/academy/actions/workflows/update-academy.yml",
		);
		expect(updateWorkflowUrl("yourgpt/openacademy")).toBeNull();
		expect(updateWorkflowUrl("")).toBeNull();
	});
	it("adds the workflow only when the repo doesn't have it", () => {
		expect(addWorkflowUrl()).toBe("https://github.com/acme/academy/new/main?filename=a.yml");
		expect(addWorkflowUrl("")).toBe("https://github.com/YourGPT/OpenAcademy#updating");
		expect(addWorkflowUrl("acme/academy", "")).toBeNull();
	});
});

describe("the update prompt", () => {
	const input = {
		current: "1.3.1",
		latest: "1.4.0",
		repo: ownRepo(),
		worker: WORKER_NAME,
		address: "https://learn.acme.com",
		variables: { SITE_URL: "https://learn.acme.com", R2_ACCOUNT_ID: "abc123" },
	};

	it("names the academy's own repo, Worker and live variables", () => {
		const prompt = updatePrompt(input);
		expect(prompt).toContain("from version 1.3.1 to the latest release, which was 1.4.0");
		expect(prompt).toContain('gh pr create --repo acme/academy"');
		expect(prompt).toContain('"name" must be "acme-academy"');
		expect(prompt).toContain("- SITE_URL: https://learn.acme.com\n- R2_ACCOUNT_ID: abc123\n");
		expect(prompt).not.toMatch(/undefined|null/);
	});

	it("keeps variables that are only in the Cloudflare dashboard", () => {
		expect(updatePrompt(input)).toContain('"keep_vars" must be true');
	});

	it("asks for the repo when it isn't known, and never uses ours", () => {
		const prompt = updatePrompt({ ...input, repo: ownRepo("YourGPT/OpenAcademy") });
		expect(prompt).toContain("- Code: ask me for it.");
		expect(prompt).not.toContain("--repo");
		expect(prompt).not.toMatch(/undefined|null/);
	});

	it("only runs scripts that exist", () => {
		const used = [...updatePrompt(input).matchAll(/npm run ([\w:]+)/g)].map((m) => m[1]);
		expect(new Set(used)).toEqual(new Set(["build", "deploy"]));
		for (const name of used) expect(pkg.scripts).toHaveProperty(name!);
	});

	it("never has a secret", () => {
		const names = Object.keys(
			liveVariables({
				...env,
				SITE_URL: "https://learn.acme.com",
				R2_ACCOUNT_ID: "abc123",
				R2_ACCESS_KEY_ID: "secret",
				R2_SECRET_ACCESS_KEY: "secret",
				SMTP_URL: "secret",
				STREAM_API_TOKEN: "secret",
				TURNSTILE_SECRET: "secret",
				TURNSTILE_SITE_KEY: "public",
			} as unknown as AppEnv),
		);
		expect(names).toEqual(
			expect.arrayContaining([
				"ADMIN_EMAIL",
				"SITE_URL",
				"R2_ACCOUNT_ID",
				"TURNSTILE_SITE_KEY",
			]),
		);
		for (const name of names) expect(name).not.toMatch(/SECRET|TOKEN|KEY_ID|SMTP/);
	});
});
