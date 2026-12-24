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
