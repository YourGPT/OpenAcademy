import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 5174);

// Browser tests for the flows in GOALS.md: sign-in (with setup), upload and playback, the tutor,
// the exam, certificates and verify. Set PLAYWRIGHT_CHANNEL=chrome to use installed Chrome.
export default defineConfig({
	testDir: "e2e",
	fullyParallel: false,
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? "github" : "list",
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
			},
		},
	],
	webServer: {
		command: "node scripts/e2e-server.mjs",
		url: `http://localhost:${PORT}/setup`,
		reuseExistingServer: false,
		timeout: 180_000,
		env: { E2E_PORT: String(PORT) },
	},
});
