import { readFileSync } from "node:fs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { open } from "./helpers";

// Issues reported on GitHub, with the admin session 4-growth.spec.ts saved.

async function admin(browser: Browser, viewport = { width: 1280, height: 800 }) {
	const storageState = JSON.parse(
		readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"),
	);
	return (await browser.newContext({ storageState, viewport })).newPage();
}

/** Holds a page's data back until the returned function is called, like a slow database. */
async function hold(page: Page, path: string): Promise<() => void> {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(
		(url) => url.pathname === `${path}.data`,
		async (route) => {
			await held;
			// The page may have been left meanwhile.
			await route.continue().catch(() => {});
		},
	);
	return release;
}

test("an admin tab shows it's opening before its data arrives", async ({ browser }) => {
	const page = await admin(browser);
	const nav = page.getByRole("navigation", { name: "Admin" });
	await open(page, "/admin/courses");
	const release = await hold(page, "/admin/certification");
	await nav.getByRole("link", { name: "Certification" }).click();

	await expect(page.getByRole("status")).toHaveText("Loading Certification");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Certification");
	await expect(nav.getByRole("link", { name: "Certification" })).toHaveClass(/font-medium/);
	await expect(nav.getByRole("link", { name: "Courses" })).not.toHaveClass(/font-medium/);
	await expect(page.getByRole("heading", { name: "Courses" })).toBeHidden();

	release();
	await expect(page).toHaveURL(/\/admin\/certification$/);
	await expect(page.getByText("Loading Certification")).toHaveCount(0);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Certification");
});

test("Settings keeps its menu while a tab opens, and what was typed if you go back", async ({
	browser,
}) => {
	const page = await admin(browser);
	await open(page, "/admin/settings");
	const tabs = page.getByRole("navigation", { name: "Settings" });
	const field = page.getByRole("main").getByRole("textbox").first();
	await field.fill("Typed, not saved");

	const release = await hold(page, "/admin/settings/team");
	await tabs.getByRole("link", { name: "Team members" }).click();
	await expect(page.getByRole("status")).toHaveText("Loading Team members");
	await expect(tabs.getByRole("link", { name: "Team members" })).toHaveClass(/font-medium/);
	await expect(field).toBeHidden();

	await tabs.getByRole("link", { name: "General" }).click();
	await expect(page.getByText("Loading Team members")).toHaveCount(0);
	await expect(field).toHaveValue("Typed, not saved");
	release();
});

test("an API key with a long name can be renamed and revoked", async ({ browser }) => {
	const page = await admin(browser);
	const long = "W".repeat(60);
	await open(page, "/admin/settings/api");
	await page.getByRole("button", { name: "New key" }).click();
	await page.getByLabel("Name").fill(long);
	await page.getByRole("button", { name: "Create key" }).click();
	const made = page.getByRole("dialog", { name: "Copy your key now" });
	await expectNoOverflow(made);
	await made.getByRole("button", { name: "I've copied it" }).click();

	const revoke = page.getByRole("button", { name: `Revoke ${long}` });
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 800 });
		await revoke.scrollIntoViewIfNeeded();
		const box = (await revoke.boundingBox())!;
		expect(box.x, `${width}px wide`).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width, `${width}px wide`).toBeLessThanOrEqual(width);
		// On top, not covered by the name.
		await revoke.click();
		const dialog = page.getByRole("dialog", { name: `Revoke “${long}”?` });
		await expectNoOverflow(dialog);
		await dialog.getByRole("button", { name: "Cancel" }).click();
	}

	await page.setViewportSize({ width: 1280, height: 800 });
	await page.getByRole("button", { name: `Rename ${long}` }).click();
	const rename = page.getByRole("dialog", { name: "Rename key" });
	await expect(rename.getByLabel("Name")).toHaveValue(long);
	await rename.getByLabel("Name").fill("Newsletter script");
	await rename.getByRole("button", { name: "Save" }).click();
	await expect(rename).toBeHidden();
	const row = page.getByRole("row").filter({ hasText: "Newsletter script" });
	await expect(row).toBeVisible();

	await row.getByRole("button", { name: "Revoke Newsletter script" }).click();
	await page.getByRole("button", { name: "Revoke key" }).click();
	await expect(row).toContainText("Revoked");
	await expect(row.getByRole("button")).toHaveCount(0);

	// Team activity keeps what happened.
	await open(page, "/admin/settings/team");
	await expect(
		page.getByText(`renamed the API key “${long}” to “Newsletter script”`),
	).toBeVisible();
});

async function expectNoOverflow(dialog: ReturnType<Page["getByRole"]>) {
	await expect(dialog).toBeVisible();
	expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
}

test("sign-in says how long to wait, and when no email went out", async ({ page }) => {
	let answer: { status: number; json: Record<string, unknown> } = {
		status: 429,
		json: { ok: false, error: "rate_limited", retryAfter: 2851 },
	};
	await page.route("**/api/auth/code", (route) => route.fulfill(answer));

	await open(page, "/es/sign-in");
	await page.getByRole("textbox").fill("ana@example.test");
	await page.locator("form button[type=submit]").click();
	await expect(page.getByRole("alert")).toContainText("Inténtalo de nuevo dentro de 48 minutos.");

	answer = { status: 200, json: { ok: true, sent: false, resendAfter: 1, expiresIn: 600 } };
	await open(page, "/sign-in");
	await page.getByRole("textbox").fill("ana@example.test");
	await page.locator("form button[type=submit]").click();
	await expect(page.getByRole("heading", { name: "The email wasn't sent" })).toBeVisible();
	await expect(page.getByText("We couldn't email a code to ana@example.test.")).toBeVisible();
	await expect(page.getByText("find the code in the Worker's logs")).toBeVisible();
	await expect(page.getByRole("textbox", { name: "6-digit code" })).toBeVisible();

	// Asking again too often: the button waits as long as the limit does.
	answer = { status: 429, json: { ok: false, error: "rate_limited", retryAfter: 2851 } };
	await page.getByRole("button", { name: "Send a new code" }).click();
	await expect(page.getByRole("alert")).toContainText("Try again in 48 minutes.");
	await expect(page.getByText(/47:[23]\d/)).toBeVisible();
	await expect(page.getByRole("button", { name: "Send a new code" })).toHaveCount(0);
});
