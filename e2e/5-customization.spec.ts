import { existsSync, readFileSync } from "node:fs";
import { type APIRequestContext, type BrowserContext, expect, test } from "@playwright/test";
import { open, reload } from "./helpers";

// M5's done-when: a non-developer rebrands the academy, builds a page in two languages and
// invites a teammate with a role. Runs after 2-learning.spec.ts ("Getting started" is published,
// and the academy has English and Español).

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

async function signInContext(context: BrowserContext, email: string) {
	const request = context.request;
	const headers = { origin: test.info().project.use.baseURL! };
	for (let tries = 0; ; tries++) {
		const sent = await request.post("/api/auth/code", {
			data: { email, newsOptIn: false },
			headers,
		});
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

test.describe.configure({ mode: "serial" });

let adminState: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;

test("a non-developer rebrands the academy in the Appearance editor", async ({ browser }) => {
	test.setTimeout(120_000);
	// The admin's session from 4-growth.spec.ts: sign-in codes are limited to 6 an hour per email.
	const saved = new URL("../.wrangler/e2e/admin-state.json", import.meta.url);
	let admin: BrowserContext;
	if (existsSync(saved)) {
		admin = await browser.newContext({ storageState: JSON.parse(readFileSync(saved, "utf8")) });
	} else {
		admin = await browser.newContext();
		await signInContext(admin, devVar("ADMIN_EMAIL"));
	}
	adminState = await admin.storageState();
	const page = await admin.newPage();
	await open(page, "/admin/settings/appearance");
	await page.locator('a[href="/admin/appearance?template=editorial"]').click();
	await expect(page).toHaveURL(/\/admin\/appearance\?template=editorial/);
	await expect(page.getByText("Unsaved changes")).toBeVisible();

	await page.getByRole("button", { name: "Site identity" }).click();
	await page.getByLabel("Site name").fill("Fernway Academy");
	await page.getByLabel("Tagline · English").fill("Learn Fernway at your own pace.");
	await page.getByRole("button", { name: "Header" }).click();
	await page.getByRole("switch", { name: "Button" }).click();
	await page.getByLabel("Button text · English").fill("Book a demo");
	await page.getByLabel("Links to", { exact: true }).fill("https://example.com/demo");

	// The preview is the real site with the unsaved changes on top.
	const preview = page.frameLocator('iframe[title="Preview of the academy"]');
	await expect(preview.getByText("Fernway Academy").first()).toBeVisible();
	await expect(preview.getByRole("link", { name: "Book a demo" }).first()).toBeVisible();

	await page.getByRole("button", { name: "Publish changes" }).click();
	await expect(page.getByText(/Published\. Learners see it/)).toBeVisible();

	// A visitor sees the new look.
	const visitor = await browser.newContext();
	const site = await visitor.newPage();
	await open(site, "/");
	await expect(site).toHaveTitle("Fernway Academy");
	await expect(site.getByRole("link", { name: "Book a demo" }).first()).toBeVisible();
	const look = await site.evaluate(() => {
		const css = getComputedStyle(document.documentElement);
		return {
			primary: css.getPropertyValue("--primary").trim().toUpperCase(),
			background: getComputedStyle(document.body).backgroundColor,
			heading: getComputedStyle(document.querySelector("main h1")!).fontFamily,
		};
	});
	expect(look.primary).toBe("#14532D");
	expect(look.background).toBe("rgb(250, 247, 242)");
	expect(look.heading).toContain("Instrument Serif");
	await expect(site.getByText("Learn Fernway at your own pace.")).toBeVisible();
	await visitor.close();
	await admin.close();
});

test("builds a page in two languages and publishes it", async ({ browser }) => {
	test.setTimeout(120_000);
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, "/admin/settings/pages");
	const newPage = page.getByRole("button", { name: "New page" });
	if (await newPage.isVisible()) await newPage.click();
	await page.getByText("Landing page", { exact: true }).click();
	await page.getByLabel("Page name").fill("Webinar: AI agents 101");
	await page.getByRole("button", { name: "Create and open the builder" }).click();
	await expect(page).toHaveURL(/\/admin\/pages\//);

	await page.getByRole("button", { name: "Hero", exact: true }).click();
	await page.getByLabel("Heading · English", { exact: true }).fill("Live webinar: AI agents 101");
	await page.getByLabel("Button text · English").fill("Save my seat");
	const preview = page.frameLocator('iframe[title="Preview of the page"]');
	await expect(
		preview.getByRole("heading", { name: "Live webinar: AI agents 101" }),
	).toBeVisible();

	await page.getByRole("radio", { name: /^Español/ }).click();
	await expect(page.getByText("No Español text yet.")).toBeVisible();
	await page
		.getByLabel("Heading · Español", { exact: true })
		.fill("Webinar en vivo: agentes de IA 101");
	await page.getByLabel("Button text · Español").fill("Reservar mi lugar");
	await expect(
		preview.getByRole("heading", { name: "Webinar en vivo: agentes de IA 101" }),
	).toBeVisible();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 10_000 });

	await page.getByRole("button", { name: "Publish", exact: true }).click();
	// The starter's sections aren't all written: publishing asks first.
	const unfinished = page.getByRole("dialog", { name: "Some sections aren't finished" });
	await expect(unfinished.getByRole("button", { name: /^Video has no video/ })).toBeVisible();
	await unfinished.getByRole("button", { name: "Publish anyway" }).click();
	await expect(page.getByText("Published. Learners see it within a minute.")).toBeVisible();
	await expect(
		page.getByText(/Español.* still shows? English text in some sections/),
	).toBeVisible();

	const visitor = await browser.newContext();
	const site = await visitor.newPage();
	await open(site, "/webinar-ai-agents-101");
	await expect(site.getByRole("heading", { level: 1 })).toHaveText("Live webinar: AI agents 101");
	await expect(site.getByRole("link", { name: "Save my seat" })).toBeVisible();
	await open(site, "/es/webinar-ai-agents-101");
	await expect(site.locator("html")).toHaveAttribute("lang", "es");
	await expect(site.getByRole("heading", { level: 1 })).toHaveText(
		"Webinar en vivo: agentes de IA 101",
	);
	await expect(site.getByRole("link", { name: "Reservar mi lugar" })).toBeVisible();
	await visitor.close();

	// The Pages list shows it published, in both languages.
	await open(page, "/admin/settings/pages");
	const row = page.getByRole("row", { name: /Webinar: AI agents 101/ });
	await expect(row).toContainText("Published");
	// Spanish has the hero; the starter's other sections still show English.
	await expect(row.getByTitle("ES: some sections show the default language")).toBeVisible();
	await admin.close();
});

test("System explains how sign-in email delivery falls back to SMTP", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, "/admin/settings/system");
	await expect(
		page.getByText(/Sign-in codes go through Cloudflare Email Sending first/),
	).toBeVisible();
	await admin.close();
});

test("a quote author stays light on a dark section", async ({ browser, baseURL }) => {
	const admin = await browser.newContext({ storageState: adminState });
	const headers = { origin: baseURL! };
	const created = await admin.request.post("/api/admin/pages", {
		headers,
		data: { name: "Quote test", slug: "quote-test", starter: "blank" },
	});
	expect(created.ok()).toBe(true);
	const { id } = await created.json();
	const quote = {
		id: "squote",
		type: "quote",
		style: { bg: "dark", width: "normal", spacing: "m", align: "left" },
		show: { desktop: true, phone: true, signedIn: false },
		data: {},
		text: { en: { quote: "Example", author: "Test author", role: "Coach" } },
	};
	const save = await admin.request.put(`/api/admin/pages/${id}`, {
		headers,
		data: { doc: { title: { en: "Test" }, description: {}, sections: [quote] } },
	});
	expect(save.ok()).toBe(true);
	const page = await admin.newPage();
	await open(page, "/quote-test?preview=1");
	const author = page.getByText("Test author", { exact: true });
	await expect(author).toBeVisible();
	expect(
		await author.evaluate(
			(el) => getComputedStyle(el).color === getComputedStyle(el.closest("figure")!).color,
		),
	).toBe(true);
	await admin.close();
});

test("an existing learner can accept an invitation while a different signed-in user sees a warning", async ({
	browser,
	baseURL,
}) => {
	const email = "existing.learner@playwright.test";
	const learner = await browser.newContext();
	await signInContext(learner, email);
	const admin = await browser.newContext({ storageState: adminState });
	const invited = await admin.request.post("/api/admin/team/invite", {
		data: { emails: email, role: "editor" },
		headers: { origin: baseURL! },
	});
	expect(invited.ok()).toBe(true);
	const owner = await admin.newPage();
	await open(owner, "/admin/settings/team");
	// The owner’s resend action addresses the exact invite used in the local simulated email.
	const [sent] = await Promise.all([
		owner.waitForResponse((res) => res.url().endsWith("/resend")),
		owner
			.getByRole("row")
			.filter({ hasText: email })
			.getByRole("button", { name: "Resend" })
			.click(),
	]);
	expect(sent.ok()).toBe(true);
	const link = `/sign-in?invite=${new URL(sent.url()).pathname.split("/").at(-2)}`;
	await open(owner, link);
	await expect(owner.getByRole("alert")).toContainText("This invite is for another email");
	await expect(owner.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
	const page = await learner.newPage();
	await open(page, link);
	expect((await (await learner.request.get("/api/me")).json()).user.role).toBeNull();
	await page.getByRole("button", { name: "Accept invitation" }).click();
	await expect(page).toHaveURL(/\/admin$/);
	await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
	await open(page, link);
	await expect(page.getByText(/expired or was already used/)).toBeVisible();
	await learner.close();
	await admin.close();
});

test("invites a teammate as an Editor of one course", async ({ browser }) => {
	test.setTimeout(120_000);
	const email = "teammate.e2e@playwright.test";
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, "/admin/settings/team");
	const inviteButton = page.getByRole("button", { name: "Invite a member" });
	if (await inviteButton.isVisible()) await inviteButton.click();
	await page.getByLabel("Emails").fill(email);
	await page.locator("label", { hasText: "Videos, chapters, languages and exams" }).click();
	await page.getByRole("radio", { name: "Only some" }).click();
	await page.getByRole("button", { name: "Getting started" }).click();
	await page.getByRole("button", { name: "Send invite" }).click();
	await expect(page.getByText("Invite sent")).toBeVisible();
	const invited = page.getByRole("row", { name: new RegExp(email.replace(/\./g, "\\.")) });
	await expect(invited).toContainText("Not joined");
	await expect(invited).toContainText("Getting started");

	// They sign in with an email code and get the role.
	const teammate = await browser.newContext();
	await signInContext(teammate, email);
	const theirs = await teammate.newPage();
	await open(theirs, "/admin/courses");
	await expect(theirs.getByRole("link", { name: "Getting started" }).first()).toBeVisible();
	await open(theirs, "/admin/settings");
	const nav = theirs.getByRole("navigation", { name: "Settings" });
	await expect(nav.getByRole("link", { name: "Pages" })).toBeVisible();
	await expect(nav.getByRole("link", { name: "Appearance" })).toHaveCount(0);
	await expect(nav.getByRole("link", { name: "Team members" })).toHaveCount(0);
	const forbidden = await teammate.request.post("/api/admin/team/invite", {
		data: { emails: "x@playwright.test", role: "viewer" },
		headers: { origin: test.info().project.use.baseURL! },
	});
	expect(forbidden.status()).toBe(403);

	await reload(page);
	const member = page.getByRole("row", { name: new RegExp(email.replace(/\./g, "\\.")) });
	await expect(member.getByRole("combobox")).toHaveValue("editor");
	await expect(member).toContainText("Getting started");
	await expect(
		page
			.getByRole("listitem")
			.filter({ hasText: email })
			.getByText("joined the team as Editor", { exact: true }),
	).toBeVisible();
	await teammate.close();
	await admin.close();
});
