import { readFileSync } from "node:fs";
import { type APIRequestContext, type BrowserContext, expect, test } from "@playwright/test";
import { open } from "./helpers";

// Runs after 2-learning.spec.ts, which publishes the "Getting started" course with one video.

function devVar(name: string): string {
	const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
	const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
	if (!line) throw new Error(`${name} is missing from .dev.vars`);
	return line.slice(name.length + 1).trim();
}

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

/** Signs in through the API, waiting out the resend cooldown if an earlier test just sent a code. */
async function signInContext(context: BrowserContext, email: string) {
	const request = context.request;
	const headers = { origin: test.info().project.use.baseURL! };
	for (let tries = 0; ; tries++) {
		const sent = await request.post("/api/auth/code", { data: { email }, headers });
		if (sent.ok()) break;
		const body = (await sent.json().catch(() => ({}))) as { retryAfter?: number };
		if (sent.status() !== 429 || tries > 2)
			throw new Error(`code request for ${email}: ${sent.status()}`);
		await new Promise((r) => setTimeout(r, ((body.retryAfter ?? 60) + 1) * 1000));
	}
	const code = await lastCode(request, email);
	const res = await request.post("/api/auth/verify", { data: { email, code }, headers });
	expect(res.ok()).toBe(true);
}

/** 24 questions. The right answer always starts with "Right", so the test can find it. */
function bankCsv() {
	const rows = ["id,question,answer_a,answer_b,answer_c,answer_d,correct,why,lesson,chapter"];
	for (let i = 1; i <= 24; i++) {
		rows.push(
			`,Question ${i}: which one is right?,Right answer ${i},Wrong ${i}a,Wrong ${i}b,Wrong ${i}c,A,Because ${i},1,1`,
		);
	}
	return rows.join("\n");
}

function pngSize(bytes: Buffer) {
	return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test.describe.configure({ mode: "serial" });

let adminState: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;
let courseId = "";
let certId = "";

test("an admin builds an exam from a CSV and puts it live", async ({ browser }) => {
	test.setTimeout(180_000);
	const context = await browser.newContext();
	await signInContext(context, devVar("ADMIN_EMAIL"));
	adminState = await context.storageState();
	const page = await context.newPage();

	await open(page, "/admin/certification");
	await expect(page.getByRole("heading", { name: "Certification", level: 1 })).toBeVisible();
	const row = page.getByRole("row", { name: /Getting started/ });
	await expect(row).toContainText("No exam");
	await row.getByRole("link", { name: /Add exam/ }).click();
	await expect(page).toHaveURL(/\/admin\/certification\/[\w-]+$/);
	courseId = page.url().split("/").pop()!;

	await page.getByRole("button", { name: "Import CSV" }).click();
	await page.getByPlaceholder("…or paste the CSV here").fill(bankCsv());
	await page.getByRole("button", { name: "Import", exact: true }).click();
	await expect(page.getByText("Added 24, updated 0.")).toBeVisible();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(page.getByText("24 questions. Each attempt draws 15.")).toBeVisible();

	await page.getByRole("switch", { name: "Exam live" }).click();
	await expect(page.getByText("Exam live")).toBeVisible();
	await context.close();
});

test("a learner passes, downloads the PDF, shares the image, and the verify page confirms it", async ({
	browser,
}) => {
	test.setTimeout(180_000);
	const admin = await browser.newContext({ storageState: adminState });
	const detail = await (await admin.request.get(`/api/admin/courses/${courseId}/exam`)).json();
	const lessonId = detail.lessons[0].id as string;
	await admin.close();

	const context = await browser.newContext({ acceptDownloads: true });
	// Share buttons open other sites; answer them here so the test stays offline.
	await context.route(/^https:\/\/(x\.com|www\.linkedin\.com|www\.facebook\.com)\//, (route) =>
		route.fulfill({ status: 200, contentType: "text/html", body: "<title>Share</title>ok" }),
	);
	await signInContext(context, "certified.e2e@playwright.test");
	const page = await context.newPage();

	await open(page, "/courses/getting-started");
	const card = page.getByRole("region", { name: "Get certified" });
	await expect(card).toContainText("Unlocks after 1 more lesson");

	// Watching is covered by 2-learning.spec.ts; here the player's progress call marks it watched.
	const watched = await context.request.post("/api/progress", {
		data: { lessonId, positionSec: 30, watchedSec: 30, durationSec: 30 },
		headers: { origin: test.info().project.use.baseURL! },
	});
	expect(watched.ok()).toBe(true);
	await open(page, "/my-learning");
	await expect(
		page.getByText("You have no courses in progress.", { exact: false }),
	).toBeVisible();
	await expect(page.getByText(/haven't started a course/)).toHaveCount(0);

	await open(page, "/courses/getting-started");
	await card.getByRole("link", { name: "Take the exam" }).click();
	await expect(page.getByText("15 questions drawn from a bank of 24")).toBeVisible();
	await page.getByLabel("Name on your certificate").fill("Ada Lovelace");
	await page.getByRole("button", { name: "Start the exam" }).click();
	await expect(page.getByText("Question 1 of 15")).toBeVisible();

	for (let i = 0; i < 15; i++) {
		await expect(page.getByText(`Question ${i + 1} of 15`)).toBeVisible();
		const options = page.getByRole("radiogroup").getByRole("radio");
		const texts = await options.allInnerTexts();
		const right = texts.findIndex((t) => t.includes("Right answer"));
		// Miss the last two on purpose: 13 of 15 passes.
		const pick = i >= 13 ? (right + 1) % 4 : right;
		if (i === 0) await page.keyboard.press("abcd"[pick]);
		else await options.nth(pick).click();
		await expect(options.nth(pick)).toHaveAttribute("aria-checked", "true");
		if (i < 14) await page.getByRole("button", { name: "Next" }).click();
	}
	await expect(page.getByText("15 of 15 answered. You need 12 right to pass.")).toBeVisible();
	await page.getByRole("button", { name: "Submit exam" }).first().click();
	await page.getByRole("dialog").getByRole("button", { name: "Submit exam" }).click();

	await expect(
		page.getByRole("heading", { name: "You passed. Your certificate is ready." }),
	).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("13 of 15 correct · 87%")).toBeVisible();
	await expect(page.getByRole("heading", { name: "The 2 you missed" })).toBeVisible();
	certId = page.url().split("/").pop()!;
	expect(certId).toMatch(/^YGA-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

	const pdfDownload = page.waitForEvent("download");
	await page.getByRole("link", { name: "PDF", exact: true }).click();
	const pdf = await pdfDownload;
	expect(pdf.suggestedFilename()).toBe(`${certId}.pdf`);
	expect(
		readFileSync(await pdf.path())
			.subarray(0, 5)
			.toString(),
	).toBe("%PDF-");

	const imageDownload = page.waitForEvent("download");
	await page.getByRole("link", { name: "Image for posts" }).click();
	const image = await imageDownload;
	expect(pngSize(readFileSync(await image.path()))).toEqual({ width: 3508, height: 2480 });

	const popup = page.waitForEvent("popup");
	await page.getByRole("link", { name: "X", exact: true }).click();
	const share = await popup;
	expect(decodeURIComponent(share.url())).toContain(`/verify/${certId}`);
	await share.close();
	await expect(page.getByRole("link", { name: "Add to LinkedIn profile" })).toHaveAttribute(
		"href",
		new RegExp(`certId=${certId}`),
	);

	await page.getByRole("link", { name: "See the public page" }).click();
	await expect(
		page.getByRole("heading", { name: "This certificate is real and valid" }),
	).toBeVisible();
	await expect(page.getByRole("definition").filter({ hasText: "Ada Lovelace" })).toBeVisible();
	await expect(page.getByRole("definition").filter({ hasText: certId })).toBeVisible();
	const preview = page.getByRole("img", { name: /Certificate for Ada Lovelace/ });
	await expect(preview).toBeVisible();
	await expect
		.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
		.toBe(1600);
	await context.close();
});

test("a revoked ID shows as revoked, and an unknown one as unknown", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, `/admin/certification/${courseId}?tab=issued`);
	const row = page.getByRole("row", { name: /Ada Lovelace/ });
	await expect(row).toContainText("Valid");
	await row.getByRole("button", { name: /Actions for/ }).click();
	await page.getByRole("menuitem", { name: "Revoke…" }).click();
	await page.getByRole("dialog").getByLabel("Reason").fill("E2E check");
	await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
	await expect(row).toContainText("Revoked");
	await admin.close();

	const visitor = await browser.newContext();
	const view = await visitor.newPage();
	await open(view, `/verify/${certId.toLowerCase()}`);
	await expect(view.getByRole("heading", { name: "This certificate was revoked" })).toBeVisible();
	await view.getByPlaceholder("YGA-XXXX-XXXX").fill("YGA-0000-0000");
	await view.getByRole("button", { name: "Check" }).click();
	await expect(
		view.getByRole("heading", { name: "We can't find this certificate" }),
	).toBeVisible();
	await visitor.close();
});
