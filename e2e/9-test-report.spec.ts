import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { open, reload, signInContext } from "./helpers";

// The hands-on test's report. Uses the admin's session from 4-growth.spec.ts, and the published
// "Getting started" course.

test.describe.configure({ mode: "serial" });
test.use({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright needs the pattern
	storageState: async ({}, use) => {
		const file = new URL("../.wrangler/e2e/admin-state.json", import.meta.url);
		await use(JSON.parse(readFileSync(file, "utf8")));
	},
});

const EMAIL = "stranger.e2e@playwright.test";

test("“Invited people only” keeps out someone who wasn't invited", async ({
	page,
	browser,
	baseURL,
}) => {
	const headers = { origin: baseURL! };
	const access = async (accessMode: string) =>
		expect(
			(
				await page.request.put("/api/admin/settings/general", {
					headers,
					data: { accessMode },
				})
			).ok(),
		).toBe(true);
	await open(page, "/courses/getting-started");
	const href = await page
		.locator('main a[href^="/courses/getting-started/"]:not([href$="/exam"])')
		.first()
		.getAttribute("href");
	const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
	const theirs = await visitor.newPage();
	const transcript = theirs.getByRole("tab", { name: "Transcript" });
	try {
		await access("invite");
		await open(theirs, href!);
		await expect(theirs.getByText("Sign in to watch")).toBeVisible();
		await expect(transcript).toHaveCount(0);

		await signInContext(visitor, EMAIL);
		await reload(theirs);
		await expect(theirs.getByText("Invited people only")).toBeVisible();
		await expect(theirs.getByText(EMAIL)).toBeVisible();
		await expect(theirs.locator("video")).toHaveCount(0);
		await expect(transcript).toHaveCount(0);

		const invited = await page.request.post("/api/admin/learners/invite", {
			headers,
			data: { emails: EMAIL },
		});
		expect(invited.ok()).toBe(true);
		await reload(theirs);
		await expect(theirs.locator("video")).toBeVisible();
		await expect(transcript).toBeVisible();
	} finally {
		await access("public");
		await visitor.close();
	}
});

test("a page keeps an edit made just before leaving, and lists its empty sections", async ({
	page,
	baseURL,
}) => {
	const made = await page.request.post("/api/admin/pages", {
		headers: { origin: baseURL! },
		data: { name: "Last edit", slug: "last-edit", starter: "blank" },
	});
	const { id } = (await made.json()) as { id: string };
	await open(page, `/admin/pages/${id}`);
	await page.getByRole("button", { name: /^Quote/ }).click();
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Some sections aren't finished" });
	await dialog.getByRole("button", { name: /Quote isn't filled in yet/ }).click();
	await page.getByRole("textbox", { name: "Quote" }).fill("Written at the last moment");
	await page.getByRole("link", { name: "Back to Pages" }).click();
	await expect(page).toHaveURL(/\/admin\/settings\/pages$/);
	await open(page, `/admin/pages/${id}`);
	await page
		.getByRole("button", { name: /^Quote/ })
		.first()
		.click();
	await expect(page.getByRole("textbox", { name: "Quote" })).toHaveValue(
		"Written at the last moment",
	);

	// When it can't be saved, leaving asks.
	await page.route(`**/api/admin/pages/${id}`, (route) => route.abort());
	await page.getByRole("textbox", { name: "Quote" }).fill("Never saved");
	await page.getByRole("link", { name: "Back to Pages" }).click();
	const leave = page.getByRole("dialog", { name: "Leave without saving?" });
	await expect(leave).toBeVisible();
	await leave.getByRole("button", { name: "Leave" }).click();
	await expect(page).toHaveURL(/\/admin\/settings\/pages$/);
});

async function component(page: Page, origin: string, data: Record<string, unknown>) {
	const res = await page.request.post("/api/admin/components", { headers: { origin }, data });
	expect(res.ok()).toBe(true);
	return ((await res.json()) as { id: string }).id;
}

test("the component editors ask before dropping changes", async ({ page, baseURL }) => {
	const leave = page.getByRole("dialog", { name: "Leave without saving?" });
	const back = page.getByRole("link", { name: "Back to Components" });

	const code = await component(page, baseURL!, { name: "Box", kind: "code", html: "<p>Hi</p>" });
	await open(page, `/admin/components/${code}`);
	await page.getByLabel("Component name").fill("Bigger box");
	await back.click();
	await leave.getByRole("button", { name: "Stay" }).click();
	await expect(page.getByLabel("Component name")).toHaveValue("Bigger box");
	await page.getByRole("button", { name: /^Save/ }).click();
	await expect(page.getByRole("button", { name: /^Save/ })).toBeDisabled();
	await back.click();
	await expect(page).toHaveURL(/\/admin\/settings\/components$/);

	const section = await component(page, baseURL!, {
		name: "Saying",
		kind: "section",
		section: {
			id: "s1",
			type: "quote",
			style: {},
			show: {},
			data: {},
			text: { en: { quote: "Hello" } },
		},
	});
	await open(page, `/admin/components/${section}`);
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);
	await page.getByRole("textbox", { name: "Quote" }).fill("Changed");
	await expect(page.getByText("Unsaved changes")).toBeVisible();
	await back.click();
	await leave.getByRole("button", { name: "Leave" }).click();
	await expect(page).toHaveURL(/\/admin\/settings\/components$/);
});

test("a question saves the text of every language tab", async ({ page, baseURL }) => {
	await open(page, "/admin/courses");
	await page.getByRole("link", { name: "Getting started" }).first().click();
	await expect(page).toHaveURL(/\/admin\/courses\/[\w-]+$/);
	const courseId = page.url().split("/").pop();
	await open(page, `/admin/certification/${courseId}`);
	await page.getByRole("button", { name: "Add question" }).first().click();
	const box = page.getByRole("textbox", { name: "Question", exact: true });
	await box.fill("Two languages?");
	await page.getByRole("tab", { name: "es", exact: true }).click();
	await box.fill("¿Dos idiomas?");
	await page.getByRole("tab", { name: "en", exact: true }).click();
	await page.getByRole("button", { name: "Save question" }).click();
	await expect(page.getByText("Question saved")).toBeVisible();
	await expect(page.getByRole("heading", { name: "New question" })).toHaveCount(0);
	const exam = await (await page.request.get(`/api/admin/courses/${courseId}/exam`)).json();
	const saved = exam.questions.find(
		(q: { translations: { en?: { prompt: string } } }) =>
			q.translations.en?.prompt === "Two languages?",
	);
	expect(saved.translations.es.prompt).toBe("¿Dos idiomas?");
	const gone = await page.request.delete(`/api/admin/exam-questions/${saved.id}`, {
		headers: { origin: baseURL! },
	});
	expect(gone.ok()).toBe(true);
});
