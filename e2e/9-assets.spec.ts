import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { open, reload } from "./helpers";

// The asset library: upload, pick, replace and delete, and SVG that can't run scripts. Uses the
// admin's session from 4-growth.spec.ts.

test.describe.configure({ mode: "serial" });
test.use({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright needs the pattern
	storageState: async ({}, use) => {
		const file = new URL("../.wrangler/e2e/admin-state.json", import.meta.url);
		await use(JSON.parse(readFileSync(file, "utf8")));
	},
	permissions: ["clipboard-read", "clipboard-write"],
});

const svg = (color: string) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40" width="80" height="40"><rect width="80" height="40" fill="${color}"/><script>document.documentElement.setAttribute("data-ran", "yes")</script></svg>`;
const file = (name: string, mimeType: string, content: string | Buffer) => ({
	name,
	mimeType,
	buffer: Buffer.from(content as string),
});
const FONT = readFileSync(
	new URL(
		"../node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2",
		import.meta.url,
	),
);

const card = (page: Page, name: string) =>
	page.getByRole("region", { name: "Files" }).getByRole("button", { name });
const saved = (page: Page) =>
	expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 10_000 });

let pageId = "";

test("uploads files, and an SVG opened on its own runs no scripts", async ({ page, context }) => {
	await open(page, "/admin/settings/assets");
	await expect(page.getByText("No files yet")).toBeVisible();
	const input = page.getByLabel("Upload files");
	await input.setInputFiles([
		file("Team logo.svg", "image/svg+xml", svg("#16A34A")),
		file("Price list.pdf", "application/pdf", "%PDF-1.4\n%%EOF"),
		file("fake.png", "image/png", "<html><script>1</script></html>"),
	]);
	await expect(page.getByText("2 files uploaded.")).toBeVisible();
	await expect(page.getByText(/^fake\.png: Use a PNG/)).toBeVisible();
	await expect(card(page, "Team logo")).toContainText("SVG");
	await page.getByRole("radio", { name: "PDFs" }).click();
	await expect(card(page, "Team logo")).toHaveCount(0);
	await expect(card(page, "Price list")).toBeVisible();
	await page.getByRole("radio", { name: "All" }).click();
	await page.getByLabel("Search files by name").fill("logo");
	await expect(card(page, "Price list")).toHaveCount(0);

	await card(page, "Team logo").click();
	const dialog = page.getByRole("dialog", { name: "Team logo" });
	await dialog.getByLabel("What it shows · English").fill("Fernway's logo");
	await dialog.getByRole("radio", { name: /^Español/ }).click();
	await dialog.getByLabel("What it shows · Español").fill("El logo de Fernway");
	await dialog.getByRole("button", { name: "Copy address" }).click();
	await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
	const address = await page.evaluate(() => navigator.clipboard.readText());
	expect(address).toMatch(
		/^http:\/\/localhost:\d+\/files\/assets\/[0-9a-f-]{36}\/team-logo\.svg$/,
	);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);

	// The second time, the browser asks whether its copy is still good.
	const tab = await context.newPage();
	for (const visit of [() => tab.goto(address), () => tab.reload()]) {
		const res = await visit();
		expect(res!.headers()["content-security-policy"]).toContain("sandbox");
		await expect(tab.locator("rect")).toHaveCount(1);
		await expect(tab.locator("svg[data-ran]")).toHaveCount(0);
	}
	await tab.close();
});

test("picks files in the page builder, and learners get them", async ({ page, baseURL }) => {
	test.setTimeout(90_000);
	const made = await page.request.post("/api/admin/pages", {
		headers: { origin: baseURL! },
		data: { name: "Prices", slug: "prices", starter: "blank" },
	});
	pageId = ((await made.json()) as { id: string }).id;
	await open(page, `/admin/pages/${pageId}`);
	await page.getByRole("button", { name: /^Hero/ }).click();
	await page.getByLabel("Heading · English", { exact: true }).fill("Our prices");
	await page.getByRole("button", { name: "Library" }).click();
	const images = page.getByRole("dialog", { name: "Pick an image" });
	await expect(images.getByRole("button", { name: "Price list" })).toHaveCount(0);
	await images.getByRole("button", { name: "Team logo" }).click();
	await expect(images).toHaveCount(0);
	await page.getByLabel("Button text · English").fill("See the list");
	await page.getByRole("button", { name: "Pick a file" }).first().click();
	await page
		.getByRole("dialog", { name: "Link to a file" })
		.getByRole("button", { name: "Price list" })
		.click();
	await expect(page.getByLabel("Button link")).toHaveValue(/price-list\.pdf\?v=/);
	await page.getByRole("button", { name: "Add section" }).click();
	await page.getByRole("button", { name: /^Custom HTML/ }).click();
	const html = page.getByLabel("HTML and CSS · English");
	await html.fill(
		'<p style="font-family:var(--font-heading)">In a sandbox</p><img alt="Inserted" src=""',
	);
	await html.press("ArrowLeft");
	await page.getByRole("button", { name: "Insert a file's address" }).click();
	await page
		.getByRole("dialog", { name: "Insert a file's address" })
		.getByRole("button", { name: "Team logo" })
		.click();
	await expect(html).toHaveValue(/src="\/files\/assets\/[^"]+team-logo\.svg\?v=\w+"$/);
	await html.press("End");
	await html.pressSequentially(">");
	await saved(page);
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await expect(page.getByText("Published. Learners see it within a minute.")).toBeVisible();

	await open(page, "/es/prices");
	const image = page.getByRole("img", { name: "El logo de Fernway" });
	await expect(image).toBeVisible();
	expect(await image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
	const inserted = page.frameLocator("iframe").getByRole("img", { name: "Inserted" });
	await expect
		.poll(() => inserted.evaluate((el: HTMLImageElement) => el.naturalWidth))
		.toBeGreaterThan(0);
	// A file has no language, and opens as a file.
	const href = await page.getByRole("link", { name: "See the list" }).getAttribute("href");
	expect(href).toMatch(/^\/files\/assets\//);
	const pdf = await page.request.get(href!);
	expect(pdf.headers()["content-type"]).toBe("application/pdf");
});

test("replaces a file everywhere, and keeps one in use from being deleted", async ({ page }) => {
	await open(page, "/prices");
	const image = page.getByRole("img", { name: "Fernway's logo" });
	const before = await image.getAttribute("src");

	await open(page, "/admin/settings/assets");
	await expect(card(page, "Team logo")).toContainText("Used in 1 place");
	await card(page, "Team logo").click();
	const dialog = page.getByRole("dialog", { name: "Team logo" });
	await expect(dialog.getByRole("link", { name: "Prices" })).toHaveAttribute(
		"href",
		`/admin/pages/${pageId}`,
	);
	await expect(dialog.getByRole("button", { name: "Delete file" })).toBeDisabled();
	await dialog
		.getByLabel("Replace")
		.setInputFiles(file("new.pdf", "application/pdf", "%PDF-1.4\n%%EOF"));
	await expect(page.getByText(/like the file it replaces/)).toBeVisible();
	await dialog
		.getByLabel("Replace")
		.setInputFiles(file("new.svg", "image/svg+xml", svg("#DC2626")));
	await expect(page.getByText("File replaced.")).toBeVisible();

	await open(page, "/prices");
	await expect(image).toBeVisible();
	const after = await image.getAttribute("src");
	expect(after).not.toBe(before);
	expect(await (await page.request.get(after!)).text()).toContain("#DC2626");
});

test("shows the academy's own font on the learner site", async ({ page, baseURL }) => {
	const publish = async () => {
		await page.getByRole("button", { name: "Publish changes" }).click();
		// The message of the time before can still be there.
		await expect(page.getByText(/Published\. Learners see it/).last()).toBeVisible();
	};
	await open(page, "/admin/appearance");
	await page.getByRole("button", { name: "Fonts" }).click();
	const upload = page.getByLabel("Upload", { exact: true });
	await upload.first().setInputFiles(file("Fernway Serif.woff2", "", FONT));
	const heading = page.getByLabel("Your own font for headings");
	await expect(heading.locator("option:checked")).toHaveText("Fernway Serif (one weight)");
	// Still there after another panel was open.
	await page.getByRole("button", { name: "Colors" }).click();
	await expect(heading).toHaveCount(0);
	await page.getByRole("button", { name: "Fonts" }).click();
	await expect(heading.locator("option:checked")).toHaveText("Fernway Serif (one weight)");
	await publish();

	// Renamed while this editor is open: publishing takes over the new name.
	const { assets } = (await (await page.request.get("/api/admin/assets")).json()) as {
		assets: { id: string; name: string }[];
	};
	const renamed = await page.request.patch(
		`/api/admin/assets/${assets.find((f) => f.name === "Fernway Serif")!.id}`,
		{ headers: { origin: baseURL! }, data: { name: "Fernway Display" } },
	);
	expect(renamed.ok()).toBe(true);
	await page.getByLabel("Your own font for text").selectOption({ index: 1 });
	await expect(page.getByText("Unsaved changes")).toBeVisible();
	await publish();
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);
	await expect(heading.locator("option:checked")).toHaveText("Fernway Display (one weight)");

	await open(page, "/prices");
	const title = page.getByRole("heading", { level: 1, name: "Our prices" });
	await expect(title).toHaveCSS("font-family", /^"?Academy Heading/);
	// Custom HTML runs in a sandbox without an origin, and still gets the font.
	await expect(page.frameLocator("iframe").getByText("In a sandbox")).toBeVisible();
	const loaded = () =>
		[...document.fonts].some(
			(f) => f.family.includes("Academy Heading") && f.status === "loaded",
		);
	expect(page.frames()).toHaveLength(2);
	for (const frame of page.frames()) await expect.poll(() => frame.evaluate(loaded)).toBe(true);

	// Back to the template's fonts, for the tests after this one.
	await open(page, "/admin/appearance");
	await page.getByRole("button", { name: "Fonts" }).click();
	await heading.selectOption({ label: "None" });
	await page.getByLabel("Your own font for text").selectOption({ label: "None" });
	await publish();
	await open(page, "/admin/settings/assets");
	await card(page, "Fernway Display").click();
	const dialog = page.getByRole("dialog", { name: "Fernway Display" });
	await dialog.getByRole("button", { name: "Delete file" }).click();
	await dialog.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(page.getByText("File deleted.")).toBeVisible();
	await reload(page);
	await expect(card(page, "Price list")).toBeVisible();
	await expect(card(page, "Fernway Display")).toHaveCount(0);
});

test("keeps what was typed during an upload, and inserts files one after another", async ({
	page,
	baseURL,
}) => {
	test.setTimeout(90_000);
	/** Holds uploads back until the function it gives is called. */
	const holdUploads = async () => {
		let release = () => {};
		const held = new Promise<void>((done) => {
			release = done;
		});
		await page.route("**/api/admin/assets", async (route) => {
			if (route.request().method() === "POST") await held;
			await route.continue();
		});
		return async () => {
			const answer = page.waitForResponse(
				(r) => r.url().endsWith("/api/admin/assets") && r.request().method() === "POST",
			);
			release();
			expect((await answer).ok()).toBe(true);
			await page.unroute("**/api/admin/assets");
		};
	};
	const made = await page.request.post("/api/admin/pages", {
		headers: { origin: baseURL! },
		data: { name: "Uploads", slug: "uploads", starter: "blank" },
	});
	const { id } = (await made.json()) as { id: string };
	await open(page, `/admin/pages/${id}`);

	// The image and the button's link are saved together.
	await page.getByRole("button", { name: /^Hero/ }).click();
	let finish = await holdUploads();
	await page
		.locator('input[type="file"]')
		.first()
		.setInputFiles(file("Late.svg", "image/svg+xml", svg("#2563EB")));
	await page.getByLabel("Button link").first().fill("/courses");
	await finish();
	await expect(page.getByRole("button", { name: "Remove the image" })).toBeVisible();
	await expect(page.getByLabel("Button link").first()).toHaveValue("/courses");

	await page.getByRole("button", { name: "Add section" }).click();
	await page.getByRole("button", { name: /^Custom HTML/ }).click();
	const html = page.getByLabel("HTML and CSS · English");
	const insert = page.getByRole("button", { name: "Insert a file's address" });
	const picker = page.getByRole("dialog", { name: "Insert a file's address" });
	await html.fill("PLACEHOLDER end");
	await html.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 11));
	await insert.click();
	await picker.getByRole("button", { name: "Price list" }).click();
	await insert.click();
	await picker.getByRole("button", { name: "Late" }).click();
	await expect(html).toHaveValue(
		/^\/files\/assets\/[0-9a-f-]{36}\/price-list\.pdf\?v=\w{8}\/files\/assets\/[0-9a-f-]{36}\/late\.svg\?v=\w{8} end$/,
	);

	// Closing the picker drops its upload.
	finish = await holdUploads();
	await insert.click();
	await picker
		.getByLabel("Upload", { exact: true })
		.setInputFiles(file("Later.pdf", "application/pdf", "%PDF-1.4\n%%EOF"));
	await page.keyboard.press("Escape");
	await expect(picker).toHaveCount(0);
	await html.fill("Typed since");
	await finish();
	await saved(page);
	await expect(html).toHaveValue("Typed since");
	await insert.click();
	await expect(picker.getByRole("button", { name: "Later" })).toBeVisible();
	await page.keyboard.press("Escape");
});

test("takes only images that show in email apps for an email", async ({ page }) => {
	await open(page, "/admin/emails/welcome");
	await page.getByRole("button", { name: "Add block" }).click();
	await page.getByRole("button", { name: /^Image/ }).click();
	const webp = file("logo.png", "image/png", "RIFF0000WEBPVP8 ");
	await page.locator('input[type="file"]').first().setInputFiles(webp);
	await expect(page.getByText("Use a PNG, JPEG or GIF image.")).toBeVisible();
	await page.getByRole("button", { name: "Library" }).click();
	const picker = page.getByRole("dialog", { name: "Pick an image" });
	await expect(picker.getByText(/a PNG, JPEG or GIF image up to/)).toBeVisible();
	const answer = page.waitForResponse(
		(r) => r.url().endsWith("/api/admin/assets") && r.request().method() === "POST",
	);
	await picker.getByLabel("Upload", { exact: true }).setInputFiles(webp);
	expect((await answer).status()).toBe(422);
	await expect(picker).toBeVisible();
});
