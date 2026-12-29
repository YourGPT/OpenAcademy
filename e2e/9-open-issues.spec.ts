import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { open } from "./helpers";

// GitHub issues #32 and #33.

const TALK = fileURLToPath(
	new URL("../samples/academy-sample/academy-sample.mp4", import.meta.url),
);
const adminState = () =>
	JSON.parse(readFileSync(new URL("../.wrangler/e2e/admin-state.json", import.meta.url), "utf8"));

async function lastCode(request: APIRequestContext, email: string, not = ""): Promise<string> {
	let code = "";
	await expect
		.poll(async () => {
			const res = await request.get(
				`/api/dev/last-code?email=${encodeURIComponent(email.toLowerCase())}`,
			);
			code = res.ok() ? ((await res.json()) as { code: string }).code : "";
			return /^\d{6}$/.test(code) && code !== not;
		})
		.toBe(true);
	return code;
}

test("on a phone, the sign-in sheet can send another code", async ({ browser }) => {
	const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
	const page = await phone.newPage();
	const email = "phone@playwright.test";
	await page.clock.install();
	const askForCode = async () => {
		await open(page, "/");
		await page.getByRole("banner").getByRole("button", { name: "Sign in" }).click();
		const sheet = page.getByRole("dialog");
		await sheet.getByRole("textbox", { name: "Email", exact: true }).fill(email);
		await sheet.getByRole("button", { name: "Send code" }).click();
		await expect(sheet.getByRole("heading", { name: "Check your email" })).toBeVisible();
		return sheet;
	};
	const sheet = await askForCode();
	await expect(sheet.getByText(/^Resend in [01]:\d\d$/)).toBeVisible();
	const resend = sheet.getByRole("button", { name: "Send a new code" });
	await expect(resend).toHaveCount(0);
	const first = await lastCode(phone.request, email);
	await page.clock.runFor(61_000);
	await expect(resend).toBeVisible();
	await expect(sheet.getByText(/^Resend in/)).toHaveCount(0);
	await sheet.getByRole("textbox", { name: "6-digit code" }).pressSequentially(first);
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();

	// Signed out, the next code comes at once: the last one was used.
	await phone.clearCookies();
	const again = await askForCode();
	const second = await lastCode(phone.request, email, first);
	await again.getByRole("textbox", { name: "6-digit code" }).pressSequentially(second);
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
	await phone.close();
});

test("a course gets a new address, and an unpublished video waits on its page", async ({
	browser,
}) => {
	test.setTimeout(90_000);
	const admin = await browser.newContext({ storageState: adminState() });
	const page = await admin.newPage();
	await open(page, "/admin/courses");
	await page.getByRole("button", { name: "New course" }).click();
	await page.getByLabel("Title").fill("हिंदी में ऑटोमेशन");
	await page.getByRole("button", { name: "Create course" }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(/हिंदी में ऑटोमेशन/);
	const courseUrl = page.url();

	await page.getByRole("tab", { name: "Details" }).click();
	const address = page.getByLabel("Address");
	await expect(address).toHaveValue("course");
	await address.fill("शिक्षा");
	await page.getByRole("button", { name: "Save address" }).click();
	await expect(page.getByText("Use letters a to z or numbers.")).toBeVisible();
	await address.fill("Hindi Automation");
	await page.getByRole("button", { name: "Save address" }).click();
	await expect(address).toHaveValue("hindi-automation");
	await expect(page.getByText("The course is at /courses/hindi-automation")).toBeVisible();
	const shown = await admin.request.patch(courseUrl.replace("/admin/", "/api/admin/"), {
		data: { visibility: "public" },
		headers: { origin: new URL(courseUrl).origin },
	});
	expect(shown.ok()).toBe(true);
	await open(page, "/courses/course?from=mail");
	await expect(page).toHaveURL(/\/courses\/hindi-automation\?from=mail$/);

	await open(page, courseUrl);
	await page.getByRole("link", { name: "Add video" }).click();
	await page.locator('input[accept="video/mp4,.mp4"]').setInputFiles(TALK);
	await page.getByRole("button", { name: "Upload and review" }).click();
	await expect(page.getByRole("heading", { name: "Review the video" })).toBeVisible({
		timeout: 30_000,
	});
	// Nothing was typed, but it isn't published either.
	await page.getByRole("link", { name: "Courses", exact: true }).first().click();
	const leave = page.getByRole("dialog", { name: "Leave without saving?" });
	await expect(leave).toContainText("isn't published or saved for review yet");
	await leave.getByRole("button", { name: "Leave" }).click();
	await expect(page).toHaveURL(/\/admin\/courses$/);

	await open(page, courseUrl);
	const waiting = page.getByRole("region", { name: "Not published yet" });
	await expect(waiting.getByRole("listitem")).toHaveCount(1);
	await waiting.getByRole("link", { name: /^Continue/ }).click();
	await expect(page.getByRole("heading", { name: "Review the video" })).toBeVisible();
	await page.getByRole("link", { name: "Courses", exact: true }).first().click();
	await leave.getByRole("button", { name: "Leave" }).click();

	await open(page, courseUrl);
	page.once("dialog", (d) => d.accept());
	await waiting.getByRole("button", { name: /^Delete/ }).click();
	await expect(page.getByText("Upload deleted")).toBeVisible();
	await expect(waiting).toHaveCount(0);
	await admin.close();
});
