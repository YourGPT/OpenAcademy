import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type APIRequestContext, type BrowserContext, expect, test } from "@playwright/test";
import { open, reload } from "./helpers";

const SAMPLE = fileURLToPath(new URL("../samples/academy-sample", import.meta.url));

function devVar(name: string): string {
	const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
	const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
	if (!line) throw new Error(`${name} is missing from .dev.vars`);
	return line.slice(name.length + 1).trim();
}

async function lastCode(request: APIRequestContext, email: string): Promise<string> {
	let code = "";
	await expect
		.poll(async () => {
			const res = await request.get(
				`/api/dev/last-code?email=${encodeURIComponent(email.toLowerCase())}`,
			);
			code = res.ok() ? ((await res.json()) as { code: string }).code : "";
			return code;
		})
		.toMatch(/^\d{6}$/);
	return code;
}

/** Signs a browser context in through the API, the same flow the popup uses. */
async function signInContext(context: BrowserContext, email: string) {
	const request = context.request;
	const origin = { origin: test.info().project.use.baseURL! };
	const sent = await request.post("/api/auth/code", { data: { email }, headers: origin });
	expect(sent.ok(), `code request for ${email}`).toBe(true);
	const code = await lastCode(request, email);
	const res = await request.post("/api/auth/verify", { data: { email, code }, headers: origin });
	expect(res.ok()).toBe(true);
}

test.describe.configure({ mode: "serial" });

/**
 * Stands in for YourGPT's widget script in embedded mode: it draws a small chat in the element
 * it's given, and reports the learner's own messages back, as the real one does.
 */
const FAKE_WIDGET = `
window.$yourgptChatbot = {
	listeners: [], actions: {}, sent: null,
	set(t, d) { if (t === "context:data") this.context = d; },
	on(e, cb) { if (e === "message:received") this.listeners.push(cb); else this.actions[e] = cb; },
	act(name, args) {
		return new Promise((respond) => this.actions["ai:action:" + name](
			{ action: { tool: { function: { arguments: JSON.stringify(args) } } } }, { respond }));
	},
	// The real one asks for the site's context as it sends each message, and adds the page itself.
	echo(message) {
		this.sent = { page_url: location.href, page_title: document.title, ...this.context?.() };
		for (const cb of this.listeners) cb({ send_by: "user", message });
	},
};
if (window.YGC_WIDGET_RENDER_MODE === "embedded") window.YGC_WIDGET = {
	renderEmbedded(el) {
		window.chatsDrawn = (window.chatsDrawn || 0) + 1;
		el.innerHTML = '<input aria-label="Chat message"><button type="button">Send chat</button>';
		el.querySelector("button").onclick = () =>
			window.$yourgptChatbot.echo(el.querySelector("input").value);
	},
};`;

/** The admin's signed-in browser state, reused so the second test needn't wait out the resend cooldown. */
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;

test("an admin uploads a folder straight to storage and publishes it", async ({ browser }) => {
	const context = await browser.newContext();
	const page = await context.newPage();
	await signInContext(context, devVar("ADMIN_EMAIL"));
	adminState = await context.storageState();

	await open(page, "/admin/courses");
	await page.getByRole("button", { name: "New course" }).click();
	await page.getByLabel("Title").fill("Getting started");
	await page.getByRole("button", { name: "Create course" }).click();
	await expect(page.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();

	// Public, so it shows on the home page.
	await page.getByRole("radio", { name: /Public/ }).click();
	await expect(page.getByText("Now public")).toBeVisible();

	await page.getByRole("link", { name: "Add video" }).click();
	await expect(page.getByRole("heading", { name: "Add a video" })).toBeVisible();
	await page.locator("input[webkitdirectory]").setInputFiles(SAMPLE);
	await expect(page.getByText("The folder matches the format.")).toBeVisible();
	await page.getByRole("button", { name: "Upload and review" }).click();

	await expect(page.getByRole("heading", { name: "Review the video" })).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByRole("button", { name: "Replace Spanish audio" })).toBeVisible();
	await page.getByLabel("Title", { exact: true }).fill("Welcome to the academy");
	await page
		.getByRole("radiogroup", { name: "Chapter titles language" })
		.getByRole("radio", { name: "Español" })
		.click();
	await page.getByLabel("Chapter 1 title").fill("Introducción");
	await page.getByRole("button", { name: "Publish", exact: true }).click();

	await expect(page.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
	await expect(page.getByRole("row", { name: /^Move Welcome to the academy up/ })).toContainText(
		"Published",
	);
	await context.close();
});

test("edit published video details, hide disabled tracks and restore them without uploading again", async ({
	browser,
}) => {
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, "/admin/courses");
	await page.getByRole("link", { name: "Getting started" }).first().click();
	await page.getByRole("button", { name: "More for Welcome to the academy" }).click();
	await page.getByRole("menuitem", { name: "Edit title and description" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Title").fill("  ");
	await expect(dialog.getByRole("button", { name: "Save changes" })).toBeDisabled();
	await dialog.getByLabel("Title").fill("First walkthrough");
	await dialog
		.getByLabel("Description")
		.fill("Create a workspace.\nInvite a teammate.\nDocs: https://example.com/guide.");
	await dialog.getByRole("button", { name: "Save changes" }).click();
	await expect(dialog).toBeHidden();
	await reload(page);
	await page.getByRole("button", { name: "Edit details for First walkthrough" }).click();
	await expect(dialog.getByLabel("Description")).toHaveValue(
		"Create a workspace.\nInvite a teammate.\nDocs: https://example.com/guide.",
	);
	await dialog.getByLabel("Title").fill("Welcome to the academy");
	await dialog.getByRole("button", { name: "Save changes" }).click();
	await expect(dialog).toBeHidden();
	await open(page, "/admin/languages");
	const spanish = page.getByRole("switch", { name: "Spanish for learners" });
	await spanish.click();
	await expect(spanish).toHaveAttribute("aria-checked", "false");
	const learner = await browser.newContext();
	const lesson = await learner.newPage();
	try {
		await open(lesson, "/courses/getting-started");
		await lesson.getByRole("link", { name: "Start the course" }).click();
		await expect(lesson.getByText("Create a workspace. Invite a teammate.")).toBeVisible();
		await expect(
			lesson.getByRole("link", { name: "https://example.com/guide", exact: true }),
		).toHaveAttribute("href", "https://example.com/guide");
		for (const name of ["English", "Captions"]) {
			await lesson.locator("main").getByRole("button", { name, exact: true }).click();
			await expect(lesson.getByRole("menuitemradio", { name: /English/ })).toBeVisible();
			await expect(lesson.getByRole("menuitemradio", { name: /Español/ })).toHaveCount(0);
			await lesson.keyboard.press("Escape");
		}
	} finally {
		await spanish.click();
		await expect(spanish).toHaveAttribute("aria-checked", "true");
		await admin.close();
		await learner.close();
	}
});

test("a learner watches it in Español with captions, resumes, and asks the tutor", async ({
	browser,
	baseURL,
}) => {
	// The admin connects a chatbot. A stand-in for the YourGPT widget records what the page sends it.
	const admin = await browser.newContext({ storageState: adminState });
	const saved = await admin.request.put("/api/admin/tutor", {
		data: {
			widgetId: "e2e-widget",
		},
		headers: { origin: baseURL! },
	});
	expect(saved.ok()).toBe(true);
	const settings = await admin.newPage();
	await open(settings, "/admin/tutor");
	await expect(settings.getByLabel("Widget ID")).toHaveValue("e2e-widget");
	await expect(settings.getByText("get_current_page", { exact: true })).toBeVisible();
	await expect(settings.getByText("Agent Persona", { exact: true }).last()).toBeVisible();
	await admin.close();

	const context = await browser.newContext();
	await context.route("https://widget.yourgpt.ai/script.js", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: FAKE_WIDGET,
		}),
	);
	await signInContext(context, "learner.e2e@playwright.test");
	const page = await context.newPage();

	await open(page, "/es");
	// The course card (the hero's lesson card also names the course).
	await page.getByRole("link", { name: /^Getting started/ }).click();
	await expect(page.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
	await page.getByRole("link", { name: "Empezar el curso" }).click();

	await expect(
		page.getByRole("heading", { name: "Welcome to the academy", level: 1 }),
	).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
	// Spanish audio and Spanish captions, with no fallback notice.
	await expect(page.getByRole("button", { name: "Español" }).first()).toBeVisible();
	await expect(page.getByRole("status").filter({ hasText: "Se reproduce en" })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Capítulos" })).toBeVisible();
	await expect(page.getByRole("button", { name: /Capítulo 1 Introducción/ })).toBeVisible();

	await page.getByRole("button", { name: "Reproducir" }).first().click();
	// The caption over the video, in Spanish.
	await expect(page.locator('video ~ div span[lang="es"]')).toHaveText(
		"Te damos la bienvenida a la lección de ejemplo.",
		{
			timeout: 10_000,
		},
	);
	await page.waitForTimeout(5000);
	await page.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
	await page.waitForTimeout(800);

	// The learner comes back later and picks up where they were.
	await reload(page);
	await page.waitForLoadState("networkidle");
	await expect(page.getByText(/Seguimos en 0:0[3-9]/)).toBeVisible();
	expect(
		await page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime),
	).toBeGreaterThan(3);

	// The transcript is in Spanish and comes from the captions.
	await page.getByRole("tab", { name: "Transcripción" }).click();
	await expect(page.getByRole("tabpanel")).toContainText(
		"Así funciona: el video tiene el audio original.",
	);

	// The chatbot's chat is inside the tutor panel, and nothing floats over the page.
	await expect(page.getByRole("button", { name: "Abrir el tutor del curso" })).toHaveCount(0);
	const tutor = page.getByRole("complementary", { name: "Tutor del curso" });
	await expect(tutor.getByLabel("Chat message")).toBeVisible();
	await tutor.getByLabel("Chat message").fill("¿Y los subtítulos?");
	/** What goes to the chatbot with a message: the last one, or one that's sent now. */
	const sent = (message?: string) =>
		page.evaluate((text) => {
			const { $yourgptChatbot: widget } = window as unknown as {
				$yourgptChatbot: { echo: (m: string) => void; sent: Record<string, string> };
			};
			if (text) widget.echo(text);
			return widget.sent;
		}, message);
	await tutor.getByRole("button", { name: "Send chat" }).click();
	expect(await sent()).toEqual({
		academy_now: expect.stringMatching(
			/^The lesson \[Welcome to the academy\]\(.+\), in the course "Getting started"\.[\s\S]*\nThe video is at 0:\d\d of 0:30/,
		),
		academy_language: "es",
		page_url: page.url(),
		page_title: await page.title(),
	});
	// It reads the open video when it needs to, and can play it from a moment.
	const act = (name: string, args: object) =>
		page.evaluate(
			([n, a]) =>
				(
					window as unknown as {
						$yourgptChatbot: { act: (n: unknown, a: unknown) => Promise<string> };
					}
				).$yourgptChatbot.act(n, a),
			[name, args] as const,
		);
	const video = await act("get_current_page", {});
	expect(video).toContain("Video: Welcome to the academy (0:30 long)");
	expect(video).toContain("0:00 Introducción");
	expect(video).toMatch(/1\. \[Welcome to the academy\]\(http.+\) \(open now\)/);
	expect(video).toContain("Te damos la bienvenida a la lección de ejemplo.");
	expect(await act("go_to_time", { seconds: 21 })).toBe("The video is playing from 0:21.");
	await expect
		.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime))
		.toBeGreaterThanOrEqual(21);
	expect(await act("get_current_page", {})).toMatch(/The learner is at 0:2\d/);
	// The next message has the moment the video is at by then.
	expect((await sent("¿Y esto?")).academy_now).toMatch(/\nThe video is at 0:2\d of 0:30/);
	// On the other pages the same chat opens from a bubble, and knows the courses instead.
	await page.getByRole("link", { name: "Getting started" }).first().click();
	await expect(page.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
	await page.getByRole("button", { name: "Abrir el tutor del curso" }).click();
	const popup = page.getByRole("dialog", { name: "Tutor del curso" });
	await expect(popup.getByLabel("Chat message")).toHaveValue("¿Y los subtítulos?");
	expect(
		await page.evaluate(() => (window as unknown as { chatsDrawn: number }).chatsDrawn),
	).toBe(1);
	// A message from here has this page, and nothing of the last video.
	expect(await sent("¿Qué curso sigue?")).toEqual({
		academy_now: expect.stringMatching(
			/^The page \[Getting started.*\]\(.+\)\. It has no video\.\nWhat it shows: [\s\S]*Continuar[\s\S]*\nLinks on it:[\s\S]*\n- 1 · Welcome to the academy .*: http.+\/es\/courses\/getting-started\/./,
		),
		academy_language: "es",
		page_url: page.url(),
		page_title: await page.title(),
	});
	const courses = await act("get_current_page", {});
	// What the page says, and every course. A chatbot set up with the action's first name works too.
	expect(courses).toMatch(/What the page says:[\s\S]*\nContinuar\n/);
	// "Do you offer certification?" has an answer, and so does "where was I?".
	expect(courses).toContain("Certificates: no course has an exam or a certificate yet.");
	expect(courses).toMatch(/\[Welcome to the academy\]\(.+\) \(0:30 long, stopped at 0:\d\d\)/);
	expect(await act("get_current_video", {})).toBe(courses);
	expect(courses).toContain(`- [Welcome to the academy](${baseURL}/es/courses/getting-started/`);
	expect(await act("go_to_time", { seconds: 5 })).toContain("no video on this page");
	await page.keyboard.press("Escape");
	await expect(popup).toBeHidden();
	// A lesson the tutor links to opens in this tab, and the conversation goes on there.
	await page.getByRole("button", { name: "Abrir el tutor del curso" }).click();
	const lesson = courses.match(/\[Welcome to the academy\]\((.+?)\)/)?.[1] ?? "";
	await popup.getByLabel("Chat message").evaluate((el, href) => {
		const a = document.createElement("a");
		a.href = href;
		a.target = "_blank";
		a.textContent = "Suggested lesson";
		el.after(a);
	}, lesson);
	await popup.getByRole("link", { name: "Suggested lesson" }).click();
	await expect(tutor.getByLabel("Chat message")).toHaveValue("¿Y los subtítulos?");
	expect(context.pages()).toHaveLength(1);

	// The admin sees the question, once.
	const staff = await browser.newContext({ storageState: adminState });
	const asked = await staff.newPage();
	await open(asked, "/admin/tutor");
	await expect(asked.getByText("¿Y los subtítulos?")).toHaveCount(1);
	// When the admin turns it off, the academy sends nothing about what's open.
	const sending = asked.getByRole("switch", { name: /with each question/ });
	await sending.click();
	await expect(sending).toBeEnabled();
	await expect(sending).not.toBeChecked();
	await reload(page);
	await expect(tutor.getByLabel("Chat message")).toBeVisible();
	expect(await sent("¿Y ahora?")).toEqual({
		page_url: page.url(),
		page_title: await page.title(),
	});
	await sending.click();
	await expect(sending).toBeChecked();
	await staff.close();
	await context.close();

	// A visitor gets the bubble too, and signs in to chat. Nothing loads from YourGPT before that.
	const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } });
	const requests: string[] = [];
	await visitor.route("https://widget.yourgpt.ai/**", (route) => {
		requests.push(route.request().url());
		return route.abort();
	});
	const home = await visitor.newPage();
	await open(home, "/");
	await home.getByRole("button", { name: "Open the course tutor" }).click();
	await home.getByRole("button", { name: "Sign in to ask" }).click();
	await expect(home.getByRole("textbox", { name: /email/i })).toBeVisible();
	expect(requests).toEqual([]);
	await visitor.close();
});
