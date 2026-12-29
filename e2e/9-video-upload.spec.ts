import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { open, reload } from "./helpers";

// One MP4 without a folder. Workers AI is played by e2e/fake-ai, which always hears the same words.

const TALK = fileURLToPath(
	new URL("../samples/academy-sample/academy-sample.mp4", import.meta.url),
);
const SPANISH = fileURLToPath(new URL("../samples/academy-sample/audio/es.m4a", import.meta.url));
const NO_SOUND = fileURLToPath(new URL("fixtures/no-sound.mp4", import.meta.url));
/** Where the page sends a file's bytes. */
const SENDING = /\/file\?/;

test.describe.configure({ mode: "serial" });

const adminState = () =>
	JSON.parse(readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"));
let courseUrl = "";

async function upload(page: Page, file: string) {
	await open(page, courseUrl);
	await page.getByRole("link", { name: "Add video" }).click();
	await page.locator('input[accept="video/mp4,.mp4"]').setInputFiles(file);
	await expect(
		page.getByText("The academy makes the captions from the video's sound"),
	).toBeVisible();
	await page.getByRole("button", { name: "Upload and review" }).click();
	await expect(page.getByRole("heading", { name: "Review the video" })).toBeVisible({
		timeout: 30_000,
	});
}

test("an MP4 gets captions, which can be fixed before and after publishing", async ({
	browser,
}) => {
	test.setTimeout(90_000);
	const admin = await browser.newContext({
		storageState: adminState(),
		permissions: ["clipboard-read", "clipboard-write"],
	});
	const page = await admin.newPage();
	await open(page, "/admin/courses");
	await page.getByRole("button", { name: "New course" }).click();
	await page.getByLabel("Title").fill("Plain videos");
	await page.getByRole("button", { name: "Create course" }).click();
	await expect(page.getByRole("heading", { name: "Plain videos", level: 1 })).toBeVisible();
	courseUrl = page.url();

	await upload(page, TALK);
	const captions = page.getByRole("region", { name: "Captions" });
	await expect(captions.getByText("Making the captions…")).toBeVisible();
	await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Copy prompt" })).toBeDisabled();
	const first = captions.getByRole("textbox", { name: "Caption at 0:01" });
	await expect(first).toHaveValue("Welcome to Your GBT academy.", { timeout: 40_000 });

	// Not saved: leaving asks first.
	await first.fill("Welcome to the YourGPT academy.");
	await page.getByRole("link", { name: "Replace video" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Stay" }).click();

	await captions.getByRole("button", { name: "Play from 0:06" }).click();
	await expect
		.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime))
		.toBeGreaterThanOrEqual(6);

	const more = page.getByRole("region", { name: "Do more with CoAnimator" });
	await more.getByRole("button", { name: "Copy prompt" }).click();
	const prompt = await page.evaluate(() => navigator.clipboard.readText());
	expect(prompt).toContain("captions/es.vtt");
	// Its links work without signing in, as they must for CoAnimator.
	const links = [...prompt.matchAll(/^- (?:Video|English captions): (\S+)$/gm)].map((m) => m[1]);
	expect(links).toHaveLength(2);
	const checker = /Download (\S+) and run/.exec(prompt)?.[1];
	const outside = await browser.newContext();
	for (const link of [...links, checker!])
		expect((await outside.request.get(new URL(link).href)).status(), link).toBe(200);
	await outside.close();

	// Publishing saves the edit.
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const row = page.getByRole("row", { name: /^Move Academy sample up/ });
	await expect(row).toContainText("Published");

	// With videos and no certificates, the course says how to delete it.
	await page.getByRole("tab", { name: "Details" }).click();
	await expect(page.getByRole("button", { name: "Delete course" })).toBeDisabled();
	await expect(page.getByText("Delete its videos first")).toBeVisible();
	await page
		.getByRole("main")
		.getByRole("button", { name: "Videos", exact: true })
		.last()
		.click();

	await page.getByRole("button", { name: /^More for/ }).click();
	await page.getByRole("menuitem", { name: "Edit video", exact: true }).click();
	await expect(first).toHaveValue("Welcome to the YourGPT academy.");
	await captions.getByRole("button", { name: "Remove the caption at 0:06" }).click();
	await captions.getByRole("button", { name: "Save captions" }).click();
	await expect(page.getByText("Captions saved")).toBeVisible();
	await reload(page);
	await expect(first).toBeVisible();
	await expect(captions.getByRole("listitem")).toHaveCount(1);
	await admin.close();
});

test("a published video's languages, audio, cover and chapters can be changed", async ({
	browser,
}) => {
	test.setTimeout(90_000);
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	const edit = async () => {
		await open(page, courseUrl);
		await page.getByRole("button", { name: "More for Academy sample" }).click();
		await page.getByRole("menuitem", { name: "Edit video", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Edit the video" })).toBeVisible();
	};
	await edit();
	// It's public already: nothing here may take it offline.
	await expect(page.getByRole("button", { name: "Save for review" })).toHaveCount(0);

	const languages = page.getByRole("region", { name: "Languages" });
	await languages.getByRole("button", { name: "Add language" }).click();
	await page.getByRole("menuitem", { name: "Español" }).click();
	const preview = page.getByRole("region", { name: "Preview" });
	await expect(preview).toContainText("No Spanish audio: plays the English sound");
	const spanish = languages.getByRole("row", { name: /Español/ });
	// The first try fails. That stays on the row, with a way to send the same file again.
	await page.route(SENDING, (route) => route.fulfill({ status: 500, body: "{}" }));
	const chooser = page.waitForEvent("filechooser");
	await languages.getByRole("button", { name: "Add Spanish audio" }).click();
	await (await chooser).setFiles(SPANISH);
	await expect(spanish).toContainText("Not uploaded.");
	await page.unroute(SENDING);
	await languages.getByRole("button", { name: "Try the Spanish audio again" }).click();
	await expect(page.getByText("Spanish audio added")).toBeVisible();
	await expect(spanish).toContainText("es.m4a");
	await expect(spanish).not.toContainText("Not uploaded.");

	// The row plays it, and the video's own sound can't join in.
	const video = page.locator("video");
	const muted = () => video.evaluate((v: HTMLVideoElement) => v.muted);
	await languages.getByRole("button", { name: "Play Spanish audio" }).click();
	await expect(preview).toContainText("Plays the Spanish audio");
	await languages.getByRole("button", { name: "Pause Spanish audio" }).click();
	await preview.getByRole("button", { name: "Sound off" }).click();
	await preview.getByRole("button", { name: "Sound on" }).click();
	expect(await muted()).toBe(true);

	await languages.getByRole("button", { name: "Add Spanish captions" }).click();
	const captions = page.getByRole("region", { name: "Captions" });
	await captions.getByRole("button", { name: "Start from the English lines" }).click();
	await captions.getByRole("textbox", { name: "Caption at 0:01" }).fill("Hola a todos.");
	await captions.getByRole("button", { name: "Save captions" }).click();
	await expect(languages.getByRole("button", { name: "Edit Spanish captions" })).toBeVisible();

	// One language for the whole page, whichever switch is used.
	const details = page.getByRole("radiogroup", { name: "Title and description language" });
	await details.getByRole("radio", { name: "English" }).click();
	await expect(captions.getByRole("heading")).toHaveText("Captions in English");
	await expect.poll(muted).toBe(false);
	await details.getByRole("radio", { name: "Español" }).click();
	await expect(captions.getByRole("heading")).toHaveText("Captions in Spanish");
	await page.getByLabel("Title", { exact: true }).fill("Muestra");
	// A chapter starts where the video is.
	await preview.getByLabel("Time in the video").fill("6");
	await page.getByRole("button", { name: "Add chapter" }).click();
	await expect(page.getByLabel("Chapter 1 start")).toHaveValue("0:06");
	await expect(page.getByLabel("Chapter 1 title")).toBeFocused();
	await page.keyboard.type("Primera parte");
	await page.getByRole("button", { name: "Change picture of chapter 1" }).click();
	await page.getByRole("menuitem", { name: "Use the video at its start time" }).click();
	await expect(page.getByText("Picture of chapter 1 changed")).toBeVisible();
	await page.getByRole("button", { name: "Change cover" }).click();
	await page.getByRole("menuitem", { name: "Use the picture on screen" }).click();
	await expect(page.getByText("Cover changed")).toBeVisible();

	// Titles and chapters wait for Save changes, so leaving asks.
	await page.getByRole("link", { name: "Replace video" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Stay" }).click();
	await page.getByRole("button", { name: "Save changes" }).click();
	const row = page.getByRole("row", { name: /^Move Academy sample up/ });
	await expect(row).toContainText("Published");

	await page.getByRole("button", { name: "More for Academy sample" }).click();
	const watch = await page.getByRole("menuitem", { name: "Watch" }).getAttribute("href");
	await open(page, `/es${watch}`);
	await expect(page.getByRole("heading", { name: "Muestra", level: 1 })).toBeVisible();
	await expect(page.locator("audio")).toHaveAttribute("src", /audio\/es-\w+\.m4a/);
	await expect(page.getByText("Hola a todos.").first()).toBeAttached();

	page.on("dialog", (d) => d.accept());
	await edit();
	await languages.getByRole("button", { name: "Remove Spanish audio" }).click();
	await expect(languages.getByRole("button", { name: "Add Spanish audio" })).toBeVisible();
	await open(page, `/es${watch}`);
	await expect(page.locator("audio")).toHaveCount(0);

	await edit();
	await languages.getByRole("button", { name: "Remove Spanish", exact: true }).click();
	await expect(languages.getByRole("row", { name: /Español/ })).toHaveCount(0);
	await page.getByRole("button", { name: "Save changes" }).click();
	await expect(row).toContainText("Published");
	await open(page, `/es${watch}`);
	await expect(page.getByRole("heading", { name: "Academy sample", level: 1 })).toBeVisible();
	await admin.close();
});

test("a caption line is added, and its times are typed on the line", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await open(page, courseUrl);
	await page.getByRole("button", { name: "More for Academy sample" }).click();
	await page.getByRole("menuitem", { name: "Edit video", exact: true }).click();
	const captions = page.getByRole("region", { name: "Captions" });
	const lines = captions.getByRole("listitem");
	const start = (i: number) => lines.nth(i).getByLabel("Start time");
	const end = (i: number) => lines.nth(i).getByLabel("End time");
	await expect(lines).toHaveCount(1);
	const before = await end(0).inputValue();

	// Where a line is showing already, it makes room. The start is ready to type over.
	await captions.getByLabel("Time in the video").fill("2");
	await captions.getByRole("button", { name: "Add line" }).click();
	await expect(start(1)).toBeFocused();
	await expect(start(1)).toHaveValue("0:02.0");
	await expect(end(0)).toHaveValue("0:02.0");
	await page.keyboard.type("7");
	await page.keyboard.press("Enter");
	await expect(start(1)).toHaveValue("0:07.0");
	await expect(end(0)).toHaveValue(before);
	// Enter goes on to the words.
	await page.keyboard.type("And hello");
	await expect(lines.nth(1).getByRole("textbox", { name: "Caption at 0:07" })).toHaveValue(
		"And hello",
	);

	await end(1).fill("0:09.5");
	await end(1).press("Tab");
	await expect(end(1)).toHaveValue("0:09.5");
	await start(1).fill("nonsense");
	await start(1).press("Tab");
	await expect(start(1)).toHaveValue("0:07.0");

	await captions.getByRole("button", { name: "Remove the caption at 0:07" }).click();
	await expect(lines).toHaveCount(1);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(lines).toHaveCount(2);
	await expect(captions).toContainText("Not saved yet: English");
	await captions.getByRole("button", { name: "Save captions" }).click();
	await expect(page.getByText("Captions saved")).toBeVisible();
	await reload(page);
	await expect(start(1)).toHaveValue("0:07.0");
	await expect(end(1)).toHaveValue("0:09.5");
	await admin.close();
});

test("leaving while a video uploads asks first", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await open(page, courseUrl);
	await page.getByRole("link", { name: "Add video" }).click();
	await page.locator('input[accept="video/mp4,.mp4"]').setInputFiles(NO_SOUND);
	// It never arrives.
	await page.route(SENDING, () => {});
	await page.getByRole("button", { name: "Upload and review" }).click();
	await expect(page.getByRole("button", { name: "Upload and review" })).toBeDisabled();
	const dialog = page.getByRole("dialog", { name: "Stop the upload?" });
	await page.getByRole("link", { name: "Languages" }).click();
	await dialog.getByRole("button", { name: "Stay" }).click();
	await expect(page).toHaveURL(/\/admin\/upload/);
	await page.getByRole("link", { name: "Languages" }).click();
	await dialog.getByRole("button", { name: "Leave" }).click();
	await expect(page).toHaveURL(/\/admin\/languages/);
	await admin.close();
});

test("a video without sound asks for captions, or for a word that it needs none", async ({
	browser,
}) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	// The connection drops once: the file is sent again.
	let drops = 1;
	await page.route(SENDING, (route) => (drops-- > 0 ? route.abort() : route.continue()));
	await upload(page, NO_SOUND);
	expect(drops).toBeLessThan(0);
	await expect(page.getByText("This video has no sound.")).toBeVisible();
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await expect(page.getByText("Add the captions first")).toBeVisible();
	await page.getByRole("checkbox", { name: /Nobody speaks in this video/ }).click();
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await expect(page.getByRole("row", { name: /^Move No sound up/ })).toContainText("Published");
	await expect(page.getByText("has no original captions")).toHaveCount(0);
	await admin.close();
});

test("an old tab can't bring back a video that was replaced", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState() });
	const old = await admin.newPage();
	const page = await admin.newPage();
	const edit = async (tab: Page) => {
		await open(tab, courseUrl);
		await tab.getByRole("button", { name: "More for No sound" }).click();
	};
	await edit(old);
	await old.getByRole("menuitem", { name: "Edit video", exact: true }).click();
	await expect(old.getByRole("heading", { name: "Edit the video" })).toBeVisible();
	const oldUrl = old.url();

	await edit(page);
	await page.getByRole("menuitem", { name: /^Replace/ }).click();
	await page.locator('input[accept="video/mp4,.mp4"]').setInputFiles(NO_SOUND);
	await page.getByRole("button", { name: "Upload and review" }).click();
	await expect(page.getByText("This video has no sound.")).toBeVisible({ timeout: 30_000 });
	await page.getByRole("checkbox", { name: /Nobody speaks in this video/ }).click();
	const newUrl = page.url().replace(/\?.*/, "");
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await expect(page.getByRole("row", { name: /^Move No sound up/ })).toContainText("Published");

	await old.getByRole("button", { name: "Save changes" }).click();
	await expect(old.getByText("This video was replaced or deleted in the meantime")).toBeVisible();
	// The old address opens the video that's there now, and that one still plays.
	await open(old, oldUrl);
	await expect(old).toHaveURL(newUrl);
	const video = await old.locator("video").first().getAttribute("src");
	expect((await admin.request.get(new URL(video!, oldUrl).toString())).ok()).toBe(true);
	await admin.close();
});
