import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { type APIRequestContext, type BrowserContext, expect, test } from "@playwright/test";
import { open, reload } from "./helpers";

// Runs after 2-learning.spec.ts, which publishes "Getting started" with one video.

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

async function signInContext(context: BrowserContext, email: string, newsOptIn = false) {
	const request = context.request;
	const headers = { origin: test.info().project.use.baseURL! };
	for (let tries = 0; ; tries++) {
		const sent = await request.post("/api/auth/code", { data: { email, newsOptIn }, headers });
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

/** A stand-in for an n8n Webhook node: it keeps every POST it gets. */
const received: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
let hookServer: Server;
const HOOK_PORT = Number(process.env.E2E_HOOK_PORT ?? 5199);

test.beforeAll(async () => {
	hookServer = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			received.push({ path: req.url ?? "", headers: req.headers, body });
			res.writeHead(200, { "content-type": "application/json" });
			res.end('{"ok":true}');
		});
	});
	// No host: listen on IPv4 and IPv6, since "localhost" may resolve to either.
	await new Promise<void>((resolve) => hookServer.listen(HOOK_PORT, resolve));
});

test.afterAll(() => new Promise<void>((resolve) => hookServer.close(() => resolve())));

test.describe.configure({ mode: "serial" });

let adminState: Awaited<ReturnType<BrowserContext["storageState"]>> | undefined;
const baseHeaders = () => ({ origin: test.info().project.use.baseURL! });

test("an audience reaches an n8n webhook through the hourly job queue", async ({ browser }) => {
	test.setTimeout(240_000);
	// A learner who opted in to course emails, and who watched the video.
	const learner = await browser.newContext();
	await signInContext(learner, "audience.e2e@playwright.test", true);
	const admin = await browser.newContext();
	await signInContext(admin, devVar("ADMIN_EMAIL"));
	adminState = await admin.storageState();
	// Later specs reuse this session: sign-in codes are limited to 6 an hour per email.
	writeFileSync(
		new URL("../.wrangler/e2e/admin-state.json", import.meta.url),
		JSON.stringify(adminState),
	);
	const overview = await (await admin.request.get("/api/admin/certification")).json();
	const courseId = overview.courses.find(
		(c: { title: string }) => c.title === "Getting started",
	).courseId;
	const detail = await (await admin.request.get(`/api/admin/courses/${courseId}/exam`)).json();
	const lessonId = detail.lessons[0].id as string;
	const watched = await learner.request.post("/api/progress", {
		data: { lessonId, positionSec: 30, watchedSec: 30, durationSec: 30 },
		headers: baseHeaders(),
	});
	expect(watched.ok()).toBe(true);

	const page = await admin.newPage();
	await open(page, "/admin/audiences");
	await page.getByRole("button", { name: "New audience" }).first().click();
	await page.getByRole("dialog").getByLabel("Name").fill("Watched a video");
	await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
	const editor = page.getByRole("region", { name: "Watched a video" });
	await expect(editor).toBeVisible();
	await editor.getByLabel("Rule", { exact: true }).selectOption("videos");
	await editor.getByLabel("Number").fill("1");
	await expect(editor.getByText("can email", { exact: true })).toBeVisible();
	await editor.getByLabel("Destination").selectOption("n8n");
	await editor.getByLabel("Webhook URL").fill(`http://localhost:${HOOK_PORT}/webhook/academy`);
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("Audience saved")).toBeVisible();
	await expect(page.getByRole("row", { name: /Watched a video/ })).toContainText("n8n");

	// The hourly cron, as Cloudflare would run it.
	const cron = await admin.request.get("/cdn-cgi/handler/scheduled");
	expect(cron.ok()).toBe(true);
	await expect
		.poll(() => received.filter((r) => r.path === "/webhook/academy").length, {
			timeout: 90_000,
			intervals: [1000],
		})
		.toBeGreaterThan(0);
	const hit = received.find((r) => r.path === "/webhook/academy")!;
	const payload = JSON.parse(hit.body);
	expect(payload).toMatchObject({
		event: "audience.sync",
		audience: { name: "Watched a video" },
	});
	expect(payload.people.map((p: { email: string }) => p.email)).toEqual([
		"audience.e2e@playwright.test",
	]);
	expect(payload.added).toEqual(["audience.e2e@playwright.test"]);
	const list = await (await admin.request.get("/api/admin/audiences")).json();
	const secret = list.audiences.find(
		(a: { name: string }) => a.name === "Watched a video",
	).signingSecret;
	expect(hit.headers["x-academy-signature"]).toBe(
		`sha256=${createHmac("sha256", secret).update(hit.body).digest("hex")}`,
	);

	await reload(page);
	await expect(
		page
			.getByRole("region", { name: "Watched a video" })
			.getByText(/Last send .*: 1 people, 1 joined, 0 left/),
	).toBeVisible();
	await learner.close();
	await admin.close();
});

test("a share link opens the “Before your call” page", async ({ browser }) => {
	const admin = await browser.newContext({ storageState: adminState });
	const page = await admin.newPage();
	await open(page, "/admin/share");
	await page.getByRole("button", { name: "Page settings" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Videos from").selectOption({ label: "Getting started (1 video)" });
	await dialog.getByLabel("Topics they can pick").fill("Customer support, Pricing");
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("Page saved")).toBeVisible();

	await page.getByRole("button", { name: "New link" }).click();
	await page.getByRole("dialog").getByLabel("Name").fill("Webinar follow-up");
	await page.getByRole("dialog").getByRole("button", { name: "Make link" }).click();
	await expect(page.getByRole("row", { name: /Webinar follow-up/ })).toContainText(
		"Before your call",
	);

	const visitor = await browser.newContext({
		locale: "es-ES",
		extraHTTPHeaders: { "accept-language": "es-ES,es;q=0.9" },
	});
	const view = await visitor.newPage();
	await open(view, "/webinar-follow-up");
	await expect(view).toHaveURL(/\/es\/before-your-call\?via=webinar-follow-up$/);
	await expect(view.getByRole("heading", { level: 1 })).toHaveText(
		"Llega a la llamada sabiendo ya lo básico.",
	);
	await expect(
		view.getByRole("heading", { name: "La introducción antes de la llamada" }),
	).toBeVisible();
	await expect(view.getByText(/Video 1 ·/)).toBeVisible();
	await visitor.close();

	await reload(page);
	await expect(page.getByRole("row", { name: /Webinar follow-up/ })).toContainText("1");
	await admin.close();
});

test("a booked call gets a personal pre-call page that tracks watching without sign-in", async ({
	browser,
}) => {
	const admin = await browser.newContext({ storageState: adminState });
	const conf = await (
		await admin.request.put("/api/admin/booking", {
			data: { calSecret: "e2e-secret" },
			headers: baseHeaders(),
		})
	).json();
	const body = JSON.stringify({
		triggerEvent: "BOOKING_CREATED",
		payload: {
			uid: "e2e-booking",
			title: "Academy walkthrough",
			startTime: new Date(Date.now() + 2 * 86_400_000).toISOString(),
			endTime: new Date(Date.now() + 2 * 86_400_000 + 1_800_000).toISOString(),
			attendees: [
				{
					email: "booked.e2e@playwright.test",
					name: "Lucía Romero",
					timeZone: "Europe/Madrid",
					language: { locale: "en" },
				},
			],
			organizer: { name: "Meera Iyer", email: "meera@example.com" },
			metadata: { videoCallUrl: "https://meet.example.com/abc" },
		},
	});
	const signature = createHmac("sha256", "e2e-secret").update(body).digest("hex");
	const hook = await admin.request.post(new URL(conf.booking.calUrl).pathname, {
		data: body,
		headers: { "content-type": "application/json", "x-cal-signature-256": signature },
	});
	expect(hook.ok()).toBe(true);
	const { slug } = await hook.json();
	expect(slug).toMatch(/^[a-z0-9]{10}$/);

	const invitee = await browser.newContext();
	const page = await invitee.newPage();
	await open(page, `/b/${slug}`);
	await expect(page.getByText("Your call is booked")).toBeVisible();
	await expect(page.getByText("Academy walkthrough")).toBeVisible();
	await expect(page.getByText("Meera Iyer reads this before the call.")).toBeVisible();
	await expect(page.getByText("0 of 1 watched")).toBeVisible();

	// The player saves progress with the guest cookie the personal link set.
	const overview = await (await admin.request.get("/api/admin/certification")).json();
	const courseId = overview.courses.find(
		(c: { title: string }) => c.title === "Getting started",
	).courseId;
	const lessonId = (await (await admin.request.get(`/api/admin/courses/${courseId}/exam`)).json())
		.lessons[0].id;
	const saved = await invitee.request.post("/api/progress", {
		data: { lessonId, positionSec: 30, watchedSec: 30, durationSec: 30 },
		headers: baseHeaders(),
	});
	expect(saved.ok()).toBe(true);
	await reload(page);
	await expect(page.getByText("1 of 1 watched")).toBeVisible();

	await page.getByRole("button", { name: "Pricing" }).click();
	await page.getByRole("radio", { name: "11–50" }).click();
	await page.getByRole("button", { name: "Send to my host" }).click();
	await expect(page.getByText("Sent. Your host will see it before the call.")).toBeVisible();

	const adminPage = await admin.newPage();
	await open(adminPage, "/admin/learners?source=call");
	const row = adminPage.getByRole("row", { name: /booked\.e2e@playwright\.test/ });
	await expect(row).toContainText("Booked a call");
	await expect(row).toContainText("100%");
	await invitee.close();
	await admin.close();
});
