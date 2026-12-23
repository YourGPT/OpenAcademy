import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { open } from "./helpers";

// Settings › System › Video delivery. Without STREAM_API_TOKEN (as here) R2 is the only choice,
// and lessons keep playing the MP4 from R2. Stream playback itself needs a real token.

const saved = new URL("../.wrangler/e2e/admin-state.json", import.meta.url);

test("video delivery starts on R2, and Stream waits for a token", async ({ browser }) => {
	// The Owner's session saved by 4-growth.spec.ts.
	test.skip(!existsSync(saved), "Run after 4-growth.spec.ts, which signs the Owner in.");
	const owner = await browser.newContext({
		storageState: JSON.parse(readFileSync(saved, "utf8")),
	});
	const page = await owner.newPage();
	await open(page, "/admin/settings/system");
	const card = page.getByRole("region", { name: "Video delivery" });
	await expect(card.getByRole("radio", { name: /^R2/ })).toHaveAttribute("aria-checked", "true");
	await expect(card.getByRole("radio", { name: /Cloudflare Stream/ })).toBeDisabled();
	await expect(card).toContainText("STREAM_API_TOKEN");
	await expect(card.getByRole("button", { name: "Check Stream" })).toHaveCount(0);

	// Lessons still play the MP4 from R2.
	await open(page, "/courses/getting-started");
	await page.getByRole("link", { name: "Start the course" }).click();
	const video = page.locator("video");
	await expect(video).toHaveAttribute("src", /^\/media\/uploads\/.+\.mp4\?e=\d+&s=/);
	await owner.close();
});
