import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { open } from "./helpers";

const PICTURE = fileURLToPath(new URL("../samples/academy-sample/poster.webp", import.meta.url));
const adminState = () =>
	JSON.parse(readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"));

test("a course gets its own cover, on its card, its page and shared links", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await open(page, "/admin/courses");
	await page.getByRole("link", { name: /^Getting started/ }).click();
	await page.getByRole("tab", { name: "Details" }).click();
	const cover = page.getByRole("region", { name: "Cover" });
	await expect(cover.getByRole("button", { name: "Remove" })).toHaveCount(0);

	// What's being typed beside it stays.
	const summary = page.getByLabel("Summary");
	const before = await summary.inputValue();
	await summary.fill("Not saved yet");

	await cover.getByLabel("Cover image").setInputFiles({
		name: "broken.png",
		mimeType: "image/png",
		buffer: Buffer.from("not a picture"),
	});
	await expect(page.getByText("This image can't be used.")).toBeVisible();
	await cover.getByLabel("Cover image").setInputFiles(PICTURE);
	await expect(page.getByText("Cover added")).toBeVisible();
	const picture = cover.getByRole("img", { name: "The course's cover" });
	await expect(picture).toHaveAttribute("src", /\/media\/courses\/.+\/cover-\w+\.webp\?/);
	const file = /cover-\w+\.webp/.exec((await picture.getAttribute("src"))!)![0];
	await expect(summary).toHaveValue("Not saved yet");
	await summary.fill(before);

	const site = await admin.newPage();
	await open(site, "/courses");
	const card = site.getByRole("link", { name: /Getting started/ }).first();
	await expect(card.locator(`[style*="${file}"]`)).toBeVisible();
	await card.click();
	const shown = site.locator(`main img[src*="${file}"]`);
	await expect(shown).toBeVisible();
	expect(await shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
	await expect(site.locator('meta[property="og:image"]')).toHaveAttribute(
		"content",
		new RegExp(`^http.+${file}`),
	);

	page.on("dialog", (d) => d.accept());
	await cover.getByRole("button", { name: "Remove" }).click();
	await expect(page.getByText("Cover removed")).toBeVisible();
	await expect(cover.getByRole("button", { name: "Upload cover" })).toBeVisible();
	await open(site, "/courses");
	await expect(site.locator(`[style*="${file}"]`)).toHaveCount(0);
	await admin.close();
});
