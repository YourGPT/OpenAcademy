import type { Page } from "@playwright/test";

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
