import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { open, reload, signInContext } from "./helpers";

// Settings › Emails, with the admin session 4-growth.spec.ts saved.

test.describe.configure({ mode: "serial" });

const adminPage = async (browser: Browser) => {
	const state = JSON.parse(
		readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"),
	);
	return (await browser.newContext({ storageState: state })).newPage();
};
const preview = (page: Page) => page.frameLocator('iframe[title="Preview of the email"]');
const row = (page: Page, text: string) =>
	page.getByRole("table").getByRole("row").filter({ hasText: text });

test("edits an email's blocks with a live preview, then goes back to the default", async ({
	browser,
}) => {
	const page = await adminPage(browser);
	await open(page, "/admin/settings/emails");
	await page.getByRole("link", { name: "Edit Welcome" }).click();
	await expect(page).toHaveURL(/\/admin\/emails\/welcome$/);
	await expect(preview(page).getByRole("link", { name: "Start learning" })).toBeVisible();

	// The subject, with a variable put in by its button.
	const subject = page.getByLabel("Subject · English");
	await subject.fill("Good to see you at ");
	await page
		.getByRole("button", { name: /Insert .*academy/i })
		.first()
		.click();
	await expect(subject).toHaveValue("Good to see you at {academy}");
	await expect(page.getByTestId("email-subject")).toHaveText(/^Good to see you at [^{]+$/);

	// A block picked in the preview, and what's typed is text, not HTML.
	await preview(page).getByText("Your account is ready").click();
	await page
		.getByRole("textbox", { name: "Text · English" })
		.fill("Hi {name},\n\n**Welcome** <b>aboard</b>.");
	await expect(preview(page).locator("strong")).toHaveText("Welcome");
	await expect(preview(page).getByText("<b>aboard</b>")).toBeVisible();

	// A new block, moved with the keyboard.
	await page.getByRole("button", { name: "Add block" }).click();
	await page.getByRole("button", { name: /^Highlight|^Quote/ }).click();
	await page.getByRole("textbox", { name: /· English/ }).fill("Bring a question.");
	await expect(preview(page).getByText("Bring a question.")).toBeVisible();

	// A mistake is explained and can't be saved.
	await page.getByRole("button", { name: "Subject and preview line" }).click();
	await subject.fill("Hello {nmae}");
	await expect(page.getByRole("alert")).toContainText("{nmae} isn't a variable of this email.");
	await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
	await subject.fill("Good to see you at {academy}");

	// Leaving with changes asks first.
	await page.getByRole("link", { name: "Back to Emails" }).click();
	await page.getByRole("button", { name: "Stay" }).click();
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Saved. The next email uses it.")).toBeVisible();
	await reload(page);
	await expect(page.getByTestId("email-subject")).toHaveText(/^Good to see you at/);
	await expect(preview(page).getByText("Bring a question.")).toBeVisible();

	await page.getByRole("button", { name: "Send me a test" }).click();
	await expect(page.getByText(/^Test sent to|No email sender could send it/)).toBeVisible();

	await page.getByRole("button", { name: "Reset to default" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Reset" }).click();
	await expect(page.getByText("Back to the default, in every language.")).toBeVisible();
	await expect(page.getByTestId("email-subject")).toHaveText(/^Welcome to/);
	await expect(preview(page).getByText("Bring a question.")).toHaveCount(0);
	await page.context().close();
});

test("switching an email off stops it, and an event sends it when it's on", async ({ browser }) => {
	const page = await adminPage(browser);
	const stamp = Date.now();
	const signUp = async (email: string) => {
		const context = await browser.newContext();
		await signInContext(context, email);
		await context.close();
	};
	await open(page, "/admin/settings/emails");
	// Codes and team invites have no switch.
	await expect(page.getByRole("switch", { name: "Send Welcome" })).toBeChecked();
	await expect(page.getByRole("switch", { name: "Send Sign-in code" })).toHaveCount(0);
	await expect(page.getByText("Always on", { exact: true })).toHaveCount(3);

	await page.getByRole("switch", { name: "Send Welcome" }).click();
	await expect(page.getByText("“Welcome” is off.")).toBeVisible();
	await signUp(`off-${stamp}@playwright.test`);
	await reload(page);
	await expect(page.getByRole("switch", { name: "Send Welcome" })).not.toBeChecked();
	await page.getByRole("switch", { name: "Send Welcome" }).click();
	await expect(page.getByText("“Welcome” is on.")).toBeVisible();
	await signUp(`on-${stamp}@playwright.test`);

	await expect(async () => {
		await reload(page);
		await expect(row(page, `on-${stamp}@playwright.test`)).toContainText(/Sent|Not sent/, {
			timeout: 1000,
		});
	}).toPass({ timeout: 60_000 });
	await expect(row(page, `on-${stamp}@playwright.test`)).toHaveCount(1);
	await expect(row(page, `off-${stamp}@playwright.test`)).toHaveCount(0);
	await page.context().close();
});

test("an unsubscribe link that isn't valid says so", async ({ page }) => {
	await open(page, "/unsubscribe?u=someone&s=wrong");
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(page.getByRole("button", { name: /turn/i })).toHaveCount(0);
});

test("keeps what's typed while saving, and refuses text that's too long", async ({ browser }) => {
	const page = await adminPage(browser);
	await open(page, "/admin/emails/welcome");
	const subject = page.getByLabel("Subject · English");
	const save = page.getByRole("button", { name: "Save", exact: true });

	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/api/admin/emails/welcome/template", async (route) => {
		if (route.request().method() === "PUT") await held;
		await route.continue();
	});
	await subject.fill("First version");
	await save.click();
	await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
	await subject.fill("Second version");
	release();
	await expect(page.getByText("Saved. The next email uses it.")).toBeVisible();
	await expect(subject).toHaveValue("Second version");
	await expect(page.getByText("Unsaved changes")).toBeVisible();
	await save.click();
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);
	await reload(page);
	await expect(subject).toHaveValue("Second version");

	await subject.fill("x".repeat(340));
	await expect(page.getByRole("alert")).toContainText(
		"Subject in English is too long. The limit is 300 characters.",
	);
	await expect(page.getByText("340 of 300 characters")).toBeVisible();
	await expect(save).toBeDisabled();

	await page.getByRole("button", { name: "Reset to default" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Reset" }).click();
	await expect(page.getByText("Back to the default, in every language.")).toBeVisible();
	await page.context().close();
});

test("a second code block can be removed, the last one can't", async ({ browser }) => {
	const page = await adminPage(browser);
	await open(page, "/admin/emails/sign-in-code");
	const blocks = page.getByRole("button", { name: "Sign-in code", exact: true });
	const remove = page.getByRole("button", { name: "Remove", exact: true });
	await blocks.click();
	await expect(page.getByText("This email doesn't work without the code")).toBeVisible();
	await expect(remove).toHaveCount(0);
	await page.getByRole("button", { name: "Add block" }).click();
	await page.getByRole("button", { name: /^Sign-in code The 6 digits/ }).click();
	await expect(blocks).toHaveCount(2);
	await remove.click();
	await expect(blocks).toHaveCount(1);
	await page.context().close();
});

test("on a phone, the panel of what's tapped comes into view", async ({ browser }) => {
	const page = await adminPage(browser);
	await page.setViewportSize({ width: 375, height: 812 });
	await open(page, "/admin/emails/welcome");
	await page.getByRole("button", { name: "Add block" }).click();
	await expect(page.getByRole("heading", { name: "Add a block" })).toBeInViewport();
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Blocks", exact: true })).toBeInViewport();
	await page.getByRole("button", { name: "Button", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Button", exact: true })).toBeInViewport();
	await page.context().close();
});

test("an older General tab doesn't undo a switch changed under Emails", async ({ browser }) => {
	const general = await adminPage(browser);
	await open(general, "/admin/settings");
	const emails = await general.context().newPage();
	await open(emails, "/admin/settings/emails");
	const send = emails.getByRole("switch", { name: "Send Folder ready for review" });
	await expect(send).toBeChecked();
	await send.click();
	await expect(emails.getByText("“Folder ready for review” is off.")).toBeVisible();

	const name = general.locator("label", { hasText: /^Name/ }).getByRole("textbox");
	const before = await name.inputValue();
	await name.fill(`${before} 2`);
	await general.getByRole("button", { name: /^Save/ }).click();
	await expect(general.getByText("Settings saved")).toBeVisible();
	await reload(emails);
	await expect(send).not.toBeChecked();

	// The General tab took over the newer switch, so saving again keeps it too.
	await name.fill(before);
	await general.getByRole("button", { name: /^Save/ }).click();
	await expect(name).toHaveValue(before);
	await reload(general);
	await expect(name).toHaveValue(before);
	await reload(emails);
	await expect(send).not.toBeChecked();
	await send.click();
	await expect(emails.getByText("“Folder ready for review” is on.")).toBeVisible();
	await general.context().close();
});

test("turning course news back on survives a reload", async ({ browser }) => {
	const context = await browser.newContext();
	const { id } = await signInContext(context, `news-${Date.now()}@playwright.test`);
	// Signed like the link in an email, with this computer's development key.
	const vars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
	const secret = /^SESSION_SECRET=["']?([^"'\n]+)/m.exec(vars)![1];
	const sig = createHmac("sha256", secret)
		.update(`unsubscribe:${id}`)
		.digest("base64url")
		.slice(0, 32);
	const page = await context.newPage();
	await open(page, `/unsubscribe?u=${id}&s=${sig}`);
	const on = page.getByRole("button", { name: "Turn course news back on" });
	await on.click();
	await expect(page.getByText("Course news is on again.")).toBeVisible();
	await expect(page).toHaveURL(/news=on/);
	await reload(page);
	await expect(page.getByText("Course news is on again.")).toBeVisible();
	await expect(on).toHaveCount(0);
	// The link in the email still unsubscribes.
	await open(page, `/unsubscribe?u=${id}&s=${sig}`);
	await expect(on).toBeVisible();
	await context.close();
});
