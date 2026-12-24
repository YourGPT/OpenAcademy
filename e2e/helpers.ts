import { type BrowserContext, expect, type Page, test } from "@playwright/test";

/**
 * Waits until React has hydrated the page: the root layout sets data-hydrated on <html> once
 * every route's effects have run. Filling a field earlier works too (the app keeps what was
 * typed), but buttons do nothing until React is listening.
 */
export async function hydrated(page: Page): Promise<void> {
	await page.locator("html[data-hydrated]").waitFor({ state: "attached" });
}

/** Opens a page and waits for hydration. Use it, not page.goto, in every spec. */
export async function open(page: Page, path: string): Promise<void> {
	await page.goto(path);
	await hydrated(page);
}

/** Reloads a page and waits for hydration. */
export async function reload(page: Page): Promise<void> {
	await page.reload();
	await hydrated(page);
}

/** Signs in through the API and returns the user, waiting out the resend cooldown if an earlier test just sent a code. */
export async function signInContext(context: BrowserContext, email: string) {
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
	let code = "";
	await expect
		.poll(async () => {
			const res = await request.get(`/api/dev/last-code?email=${encodeURIComponent(email)}`);
			code = res.ok() ? ((await res.json()) as { code: string }).code : "";
			return code;
		})
		.toMatch(/^\d{6}$/);
	const res = await request.post("/api/auth/verify", { data: { email, code }, headers });
	expect(res.ok()).toBe(true);
	return ((await res.json()) as { user: { id: string } }).user;
}
