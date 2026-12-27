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
			widgetCode:
				'<script src="https://widget.yourgpt.ai/script.js" id="yourgpt-chatbot" data-widget="e2e-widget"></script>',
		},
		headers: { origin: baseURL! },
	});
	expect(saved.ok()).toBe(true);
	await admin.close();

	const context = await browser.newContext();
	await context.route("https://widget.yourgpt.ai/script.js", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: "window.$yourgptChatbot = { calls: [], execute(c, p) { this.calls.push([c, p]); }, set(t, d) { this.calls.push([t, d]); }, on() {} };",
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

	// Ask the tutor: the question goes to the chatbot with the lesson's context.
	await page
		.getByLabel("Pregunta lo que quieras, en cualquier idioma")
		.fill("¿Cómo subo mi propia carpeta?");
	await page.getByRole("button", { name: "Enviar" }).click();
	await expect(page.getByText("La respuesta se abre en la ventana del chat.")).toBeVisible();
	const calls = (await page.evaluate(
		() =>
			(window as unknown as { $yourgptChatbot: { calls: unknown[] } }).$yourgptChatbot.calls,
	)) as [string, Record<string, unknown>][];
	expect(calls).toContainEqual([
		"message:send",
		{ text: "¿Cómo subo mi propia carpeta?", send: true },
	]);
	const context_ = calls.find(([kind]) => kind === "session:data")?.[1];
	expect(context_).toMatchObject({
		academy_lesson: "Welcome to the academy",
		academy_language: "es",
	});
	await context.close();
});
