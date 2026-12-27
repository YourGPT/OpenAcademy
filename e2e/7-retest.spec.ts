import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { open, reload, signInContext } from "./helpers";

// Runs after the other specs: "Getting started" has one video and a live exam. The admin's session
// is the one 4-growth.spec.ts saved, since sign-in codes are limited per email.

/** Three pictures: Intro to 4 s, Details to 9 s, Closing to 12 s. */
const CHAPTER_ORDER = fileURLToPath(new URL("fixtures/chapter-order", import.meta.url));
const SAMPLE = fileURLToPath(new URL("../samples/academy-sample", import.meta.url));

test.describe.configure({ mode: "serial" });

const adminState = () =>
	JSON.parse(readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"));
let courseUrl = "";

async function openCourse(page: Page) {
	await open(page, "/admin/courses");
	await page.getByRole("link", { name: "Getting started" }).first().click();
	await expect(page.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
	courseUrl = page.url();
}

async function reviewFolder(page: Page, folder: string) {
	await openCourse(page);
	await page.getByRole("link", { name: "Add video" }).click();
	await page.locator("input[webkitdirectory]").setInputFiles(folder);
	await page.getByRole("button", { name: "Upload and review" }).click();
	await expect(page.getByRole("heading", { name: "Review the video" })).toBeVisible({
		timeout: 30_000,
	});
}

async function discard(page: Page) {
	page.once("dialog", (dialog) => dialog.accept());
	await page.getByRole("button", { name: "Discard" }).click();
	await expect(page.getByRole("heading", { name: "Review the video" })).toHaveCount(0);
}

test("chapter order and times come from the video, not the file names", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await reviewFolder(page, CHAPTER_ORDER);
	await expect(page.getByText("3 chapters", { exact: true })).toBeVisible();
	await expect(page.getByText("Start times set", { exact: true })).toBeVisible();
	for (const [i, [title, start]] of [
		["Intro", "0:00"],
		["Details", "0:05"], // where the captions say it; the picture changes at 0:04
		["Closing", "0:09"], // never said: where the picture changes
	].entries()) {
		await expect(page.getByLabel(`Chapter ${i + 1} title`)).toHaveValue(title);
		await expect(page.getByLabel(`Chapter ${i + 1} start`)).toHaveValue(start);
	}
	await discard(page);

	// The sample is a looping test pattern, and its chapter images all look alike.
	await reviewFolder(page, SAMPLE);
	const warning = page.getByText("Some start times are estimates. Check them.");
	await expect(warning).toBeVisible();
	await expect(page.getByLabel("Chapter 2 start")).toHaveValue("0:10");
	await page.getByLabel("Chapter 2 start").fill("0:11");
	await expect(warning).toBeVisible();
	await page.getByLabel("Chapter 3 start").fill("0:21");
	await expect(page.getByText("3 chapters", { exact: true })).toBeVisible();
	await expect(page.getByText("Start times set", { exact: true })).toBeVisible();
	await discard(page);
	await admin.close();
});

test("a failed exam shows its result when there's no wait between tries", async ({ browser }) => {
	test.setTimeout(150_000);
	const headers = { origin: test.info().project.use.baseURL! };
	const admin = await browser.newContext({ storageState: adminState() });
	const exam = `/api/admin/courses/${courseUrl.split("/").pop()}/exam`;
	const { lessons } = await (await admin.request.get(exam)).json();
	const set = async (cooldownHours: number) =>
		expect((await admin.request.put(exam, { data: { cooldownHours }, headers })).ok()).toBe(
			true,
		);
	await set(0);
	const learner = await browser.newContext();
	try {
		await signInContext(learner, "fails.e2e@playwright.test");
		await learner.request.post("/api/progress", {
			data: { lessonId: lessons[0].id, positionSec: 30, watchedSec: 30, durationSec: 30 },
			headers,
		});
		const page = await learner.newPage();
		await open(page, "/courses/getting-started/exam");
		await page.getByLabel("Name on your certificate").fill("Fail Check");
		await page.getByRole("button", { name: "Start the exam" }).click();
		await expect(page.getByText("Question 1 of 15")).toBeVisible();
		await page.getByRole("button", { name: "Submit exam" }).first().click();
		await page.getByRole("dialog").getByRole("button", { name: "Submit exam" }).click();

		const result = page.getByRole("heading", { name: "Almost: 0 of 15" });
		await expect(result).toBeVisible();
		await expect(page.getByRole("heading", { name: "The 15 you missed" })).toBeVisible();
		await reload(page);
		await expect(result).toBeVisible();
		await page.getByRole("button", { name: "Try again" }).click();
		await expect(page.getByText(/Attempt 2 of 3/)).toBeVisible();
		await page.getByRole("button", { name: "Start the exam" }).click();
		await expect(page.getByText("Question 1 of 15")).toBeVisible();
	} finally {
		await set(24);
		await learner.close();
		await admin.close();
	}
});

test("a course with videos says how to delete it, and Hidden shows as Hidden", async ({
	browser,
}) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await openCourse(page);
	const main = page.getByRole("main");
	await page.getByRole("radio", { name: /Hidden/ }).click();
	try {
		await expect(main.getByText("Hidden", { exact: true }).first()).toBeVisible();
		const title = page.getByRole("heading", { name: "Getting started", level: 1 });
		await expect(title.locator("..")).toContainText("Hidden");
		await expect(title.locator("..")).not.toContainText("Published");
	} finally {
		await page.getByRole("radio", { name: /Public/ }).click();
		await expect(page.getByText("Now public")).toBeVisible();
	}
	await page
		.getByRole("button", { name: "Details", exact: true })
		.or(page.getByRole("tab", { name: "Details" }))
		.click();
	await expect(page.getByRole("button", { name: "Delete course" })).toBeDisabled();
	await expect(page.getByText("Delete its videos first")).toBeVisible();
	await main.getByRole("button", { name: "Videos", exact: true }).last().click();
	await expect(page.getByRole("heading", { name: "Videos", exact: true })).toBeVisible();
	await admin.close();
});

test("Hebrew lines up with the other languages, and there's a default favicon", async ({
	browser,
}) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await open(page, "/admin/languages");
	const name = await page.getByText("עברית", { exact: true }).first().boundingBox();
	const english = await page.getByText("Hebrew", { exact: true }).first().boundingBox();
	expect(Math.abs(name!.x - english!.x)).toBeLessThan(2);
	const icon = await admin.request.get("/favicon.ico");
	expect(icon.status()).toBe(200);
	expect(icon.headers()["content-type"]).toContain("image/svg+xml");
	await admin.close();
});
