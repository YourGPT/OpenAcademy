import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { open } from "./helpers";

// The team's Appearance and Pages report. Uses the admin's session from 4-growth.spec.ts, and the
// published "Getting started" course.

test.describe.configure({ mode: "serial" });
test.use({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright needs the pattern
	storageState: async ({}, use) => {
		const file = new URL("../.wrangler/e2e/admin-state.json", import.meta.url);
		await use(JSON.parse(readFileSync(file, "utf8")));
	},
	timezoneId: "Asia/Kolkata",
});

const create = async (page: Page, origin: string, name: string, slug: string, starter: string) => {
	const res = await page.request.post("/api/admin/pages", {
		headers: { origin },
		data: { name, slug, starter },
	});
	expect(res.ok()).toBe(true);
	return ((await res.json()) as { id: string }).id;
};
const status = async (page: Page, path: string) =>
	(await page.request.get(path, { maxRedirects: 0 })).status();

test("a live page moves when published, with its menu link, and is gone once deleted", async ({
	page,
	baseURL,
}) => {
	test.setTimeout(120_000);
	const id = await create(page, baseURL!, "Open house", "open-house", "landing");
	await open(page, `/admin/pages/${id}`);
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Some sections aren't finished" });
	await expect(dialog.getByRole("button", { name: /goes nowhere/ })).toBeVisible();
	await dialog.getByRole("button", { name: "Publish anyway" }).click();
	await expect(page.getByText("Published. Learners see it within a minute.")).toBeVisible();

	// Add it to the header menu, and a course by its title.
	await open(page, "/admin/appearance");
	await page.getByRole("button", { name: "Menus" }).click();
	const add = page.getByLabel("Add a page, course or link").first();
	await add.selectOption({ label: "Open house" });
	await add.selectOption({ label: "Getting started" });
	await expect(page.getByLabel("Label · English").nth(4)).toHaveValue("Getting started");
	await page.getByRole("button", { name: "Publish changes" }).click();
	await expect(page.getByText(/Published\. Learners see it/)).toBeVisible();
	for (const path of ["/open-house", "/es/open-house"])
		expect(await status(page, path)).toBe(200);

	// A new address waits for Publish.
	await open(page, `/admin/pages/${id}`);
	await page.getByLabel("Address").fill("open-day");
	await expect(page.getByText(/Changes when you publish/)).toBeVisible();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 10_000 });
	expect(await status(page, "/open-day")).toBe(404);
	expect(await status(page, "/open-house")).toBe(200);
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await dialog.getByRole("button", { name: "Publish anyway" }).click();
	await expect(page.getByText(/Updated 1 menu link to the new address/)).toBeVisible();

	await open(page, "/es/open-house?a=1");
	await expect(page).toHaveURL(/\/es\/open-day\?a=1$/);
	await open(page, "/open-house");
	await expect(page).toHaveURL(/\/open-day$/);
	await expect(page.locator('header a[href="/open-day"]').first()).toBeVisible();

	await open(page, `/admin/pages/${id}`);
	await page.getByRole("button", { name: "More" }).click();
	await page.getByRole("menuitem", { name: "Delete page" }).click();
	const confirm = page.getByRole("dialog", { name: /^Delete/ });
	await expect(confirm.getByText("Header menu: Open house")).toBeVisible();
	await confirm.getByRole("button", { name: "Delete page" }).click();
	await expect(page).toHaveURL(/\/admin\/settings\/pages$/);
	for (const path of ["/open-day", "/es/open-day", "/open-house", "/es/open-house"])
		expect(await status(page, path)).toBe(404);
	await open(page, "/");
	await expect(page.getByRole("link", { name: "Getting started" }).first()).toBeVisible();
	await expect(page.locator('header a[href="/open-day"]')).toHaveCount(0);
});

test("Hebrew: text boxes are right-to-left and English text keeps its punctuation", async ({
	page,
	baseURL,
}) => {
	const id = await create(page, baseURL!, "Hebrew test", "hebrew-test", "landing");
	await page.request.post(`/api/admin/pages/${id}/publish`, {
		headers: { origin: baseURL! },
		data: {},
	});
	await open(page, "/he/hebrew-test");
	const text = page.getByText("Say in one or two sentences what people get from this page.");
	await expect(text).toBeVisible();
	const css = (el: Element) => getComputedStyle(el).direction;
	expect(await text.evaluate(css)).toBe("ltr");
	expect(await text.evaluate((el) => getComputedStyle(el.parentElement!).direction)).toBe("rtl");

	await open(page, `/admin/pages/${id}`);
	await page.getByRole("radio", { name: /^עברית/ }).click();
	await expect(page.getByLabel("Title · עברית")).toHaveCSS("direction", "rtl");
	await expect(page.getByLabel("Address")).toHaveCSS("direction", "ltr");
	await page.getByRole("button", { name: /^Hero/ }).click();
	await expect(page.getByLabel("Heading · עברית", { exact: true })).toHaveCSS("direction", "rtl");
	await expect(page.getByLabel("Button link")).toHaveCSS("direction", "ltr");
	await open(page, "/admin/appearance");
	await page.getByRole("radio", { name: "עברית" }).click();
	await page.getByRole("button", { name: "Menus" }).click();
	await expect(page.getByLabel("Label · עברית").first()).toHaveCSS("direction", "rtl");
});

test("the Pages list shows when a page goes live in local time, and explains each chip", async ({
	page,
	baseURL,
}) => {
	const id = await create(page, baseURL!, "Later", "later-page", "blank");
	const year = new Date().getUTCFullYear() + 1;
	const res = await page.request.post(`/api/admin/pages/${id}/publish`, {
		headers: { origin: baseURL! },
		data: { publishAt: `${year}-03-04T20:30:00Z` },
	});
	expect(res.ok()).toBe(true);
	await open(page, "/admin/settings/pages");
	// 20:30 UTC is 2:00 the next morning in India.
	await expect(page.getByRole("row", { name: /Later/ })).toContainText(
		/Goes live Mar 5, 2:00\sAM/,
	);
	await expect(page.getByText("Not written yet")).toBeVisible();
	await open(page, `/admin/pages/${id}`);
	await expect(page.getByText(/Goes live Mar 5, 2:00\sAM/)).toBeVisible();
	await open(page, "/");
	const certificates = page.locator("footer").getByRole("link", { name: "Certificates" });
	await expect(certificates).toHaveAttribute("href", "/my-learning");
});
