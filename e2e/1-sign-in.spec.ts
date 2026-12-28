import { readFileSync } from "node:fs";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { hydrated, open } from "./helpers";

/** The local admin address, from .dev.vars (made by scripts/dev-vars.mjs). */
function devVar(name: string): string {
	const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
	const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
	if (!line) throw new Error(`${name} is missing from .dev.vars`);
	return line.slice(name.length + 1).trim();
}

/** In local development the API keeps the last code sent to each address. */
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

test.describe.configure({ mode: "serial" });

test("the admin finishes setup with an emailed code", async ({ page, request }) => {
	await open(page, "/");
	await expect(page).toHaveURL(/\/setup$/);
	await expect(
		page.getByRole("heading", { name: "Your academy is running on Cloudflare" }),
	).toBeVisible();
	// Each variable is named, with where to get it.
	const uploads = page.getByRole("region", { name: "For uploading videos" });
	await uploads.getByText("R2_ACCOUNT_ID", { exact: true }).click();
	await expect(uploads.getByText("under Account Details").first()).toBeVisible();
	// The home page preview is only for the Owner: everyone else is sent to setup.
	await open(page, "/?preview=1");
	await expect(page).toHaveURL(/\/setup$/);
	await page.getByRole("button", { name: "Continue" }).click();

	await expect(page.getByRole("heading", { name: "Confirm you're the admin" })).toBeVisible();
	await expect(page.getByText("We sent a code to the ADMIN_EMAIL")).toBeVisible();
	// Another code can't be asked for yet, and the page says when.
	await expect(page.getByRole("button", { name: /^Send a new code in 0:\d\d$/ })).toBeDisabled();
	const code = await lastCode(request, devVar("ADMIN_EMAIL"));
	await page.getByRole("textbox", { name: "6-digit code" }).pressSequentially(code);

	await expect(page.getByRole("heading", { name: "Name your academy" })).toBeVisible();
	await page.getByLabel("Academy name").fill("Playwright Academy");
	// Picking a template shows the academy's own home page in it.
	const preview = page.frameLocator('iframe[title^="Preview of"]');
	await expect(
		preview.getByRole("heading", { name: "Welcome to Playwright Academy" }),
	).toBeVisible();
	await page.getByRole("radio", { name: "Studio" }).click();
	await expect(
		preview.getByRole("heading", { name: "Watch it. Ask it. Learn it." }),
	).toBeVisible();
	await expect(preview.getByText("Getting started").first()).toBeVisible();
	await page.getByRole("radio", { name: "Classic" }).click();
	await page.getByRole("button", { name: "Continue" }).click();

	await expect(page.getByRole("heading", { name: "Add your YourGPT chatbot" })).toBeVisible();
	await expect(page.getByLabel("Widget ID")).toBeVisible();
	await page.getByRole("button", { name: "Skip for now" }).click();
	await expect(page.getByRole("heading", { name: "Your academy is ready" })).toBeVisible();

	await page.getByRole("button", { name: "Open the admin" }).click();
	await expect(page).toHaveURL(/\/admin$/);
	await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
	await expect(page.getByText("Owner", { exact: true })).toBeVisible();

	// The setup page is closed now.
	await open(page, "/setup");
	await expect(page).toHaveURL(/\/admin$/);
});

test("a learner signs in with the popup, and can't open the admin", async ({ page, request }) => {
	const email = "learner@playwright.test";
	await open(page, "/");
	await expect(
		page.getByRole("heading", { name: "Welcome to Playwright Academy" }),
	).toBeVisible();
	await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click();

	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("heading", { name: "Sign in or sign up" })).toBeVisible();
	await expect(dialog.getByRole("checkbox")).not.toBeChecked();
	await dialog.getByRole("textbox", { name: "Email", exact: true }).fill(email);
	await dialog.getByRole("button", { name: "Send code" }).click();

	await expect(dialog.getByRole("heading", { name: "Check your email" })).toBeVisible();
	const code = await lastCode(request, email);
	const wrong = code === "000000" ? "111111" : "000000";
	await dialog.getByRole("textbox", { name: "6-digit code" }).pressSequentially(wrong);
	await expect(dialog.getByRole("alert")).toHaveText("That code doesn't match. 2 tries left.");

	await dialog.getByRole("textbox", { name: "6-digit code" }).pressSequentially(code);
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();

	await page.getByRole("button", { name: "Account" }).click();
	const menu = page.getByRole("dialog");
	await expect(menu.getByText(email)).toBeVisible();
	await expect(menu.getByRole("link", { name: "My learning" })).toBeVisible();
	await expect(menu.getByRole("switch")).not.toBeChecked();
	await expect(menu.getByRole("link", { name: "Open the admin" })).toHaveCount(0);
	await page.keyboard.press("Escape");

	await open(page, "/admin");
	await expect(
		page.getByRole("heading", { name: "You don't have access to this page" }),
	).toBeVisible();

	await open(page, "/");
	await page.getByRole("button", { name: "Account" }).click();
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByRole("banner").getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("the /sign-in page works in Spanish and returns to the next page", async ({
	page,
	request,
}) => {
	const email = "lector@playwright.test";
	await open(page, "/es/sign-in?next=/es/my-learning");
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
	await expect(page.getByRole("heading", { name: "Inicia sesión o regístrate" })).toBeVisible();
	await page.getByRole("textbox", { name: "Correo electrónico", exact: true }).fill(email);
	await page.getByRole("button", { name: "Enviar código" }).click();
	await expect(page.getByRole("heading", { name: "Revisa tu correo" })).toBeVisible();
	await page
		.getByRole("textbox", { name: "Código de 6 dígitos" })
		.pressSequentially(await lastCode(request, email));
	await expect(page.getByRole("heading", { name: "Has iniciado sesión" })).toBeVisible();
	await expect(page).toHaveURL(/\/es\/my-learning$/);
	await expect(page.getByRole("heading", { name: "Mi aprendizaje" })).toBeVisible();
});

test("phones get a bottom sheet, and Hebrew reads right to left", async ({ page, request }) => {
	const email = "phone@playwright.test";
	await page.setViewportSize({ width: 375, height: 812 });
	await open(page, "/he");
	await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
	await page.getByRole("banner").getByRole("button", { name: "כניסה" }).click();

	const sheet = page.getByRole("dialog");
	await expect(sheet.getByRole("heading", { name: "כניסה או הרשמה" })).toBeVisible();
	const box = await sheet.boundingBox();
	expect(box && box.y + box.height).toBeGreaterThan(800); // docked to the bottom edge
	await sheet.getByRole("textbox", { name: "אימייל", exact: true }).fill(email);
	await sheet.getByRole("button", { name: "שליחת קוד" }).click();
	await expect(sheet.getByRole("heading", { name: "בדיקת האימייל" })).toBeVisible();
	await sheet
		.getByRole("textbox", { name: "קוד בן 6 ספרות" })
		.pressSequentially(await lastCode(request, email));
	await expect(page.getByRole("button", { name: "חשבון" })).toBeVisible();
});

test("an email typed before the page hydrates is kept", async ({ page }) => {
	// Hold the page's scripts, type into the server-drawn form, then let React hydrate.
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/*", async (route) => {
		if (route.request().resourceType() === "script") await held;
		await route.continue();
	});
	await page.goto("/sign-in", { waitUntil: "commit" });
	const email = page.getByRole("textbox", { name: "Email", exact: true });
	await email.fill("early@playwright.test");
	release();
	await hydrated(page);
	// A re-render after hydration used to empty the field.
	await page.getByRole("checkbox").click();
	await expect(page.getByRole("checkbox")).toBeChecked();
	await expect(email).toHaveValue("early@playwright.test");
	await page.unroute("**/*");
});

test("switching language from the account menu keeps the page", async ({ page, request }) => {
	const email = "switcher@playwright.test";
	await open(page, "/");
	await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("textbox", { name: "Email", exact: true }).fill(email);
	await dialog.getByRole("button", { name: "Send code" }).click();
	await dialog
		.getByRole("textbox", { name: "6-digit code" })
		.pressSequentially(await lastCode(request, email));
	await expect(page.getByRole("dialog")).toBeHidden();
	// Signing in revalidated the home page (a request for /_.data); the switch still goes to /es.
	await page.getByRole("button", { name: "Account" }).click();
	await page.getByRole("dialog").getByRole("radio", { name: "Español" }).click();
	await expect(page).toHaveURL(/\/es$/);
	await expect(page.getByRole("heading", { level: 1 })).toContainText("Playwright Academy");
	await expect(page.locator("html")).toHaveAttribute("lang", "es");
});
