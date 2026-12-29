import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import {
	countMigrations,
	readBucketName,
	readGitHubRepo,
	readMissingWorkflow,
	readPackageVersion,
	readWorkerName,
} from "./scripts/read-wrangler.mjs";

export default defineConfig({
	plugins: [
		cloudflare({
			viteEnvironment: { name: "ssr" },
			// End-to-end tests use their own local database (scripts/e2e-server.mjs).
			persistState: process.env.ACADEMY_STATE_DIR
				? { path: process.env.ACADEMY_STATE_DIR }
				: true,
			// Workers AI only runs on Cloudflare, so using it locally needs a signed-in Wrangler and
			// counts toward your account's usage. Off unless asked for, so `npm run dev` works
			// without an account.
			remoteBindings: process.env.ACADEMY_AI === "1",
			// The browser tests get a small local Worker in its place.
			...(process.env.ACADEMY_AI === "test"
				? {
						config: (worker) => {
							delete worker.ai;
							worker.services = [
								{ binding: "AI", service: "fake-ai", entrypoint: "FakeAI" },
							];
						},
						auxiliaryWorkers: [{ configPath: "./e2e/fake-ai/wrangler.jsonc" }],
					}
				: {}),
		}),
		tailwindcss(),
		reactRouter(),
	],
	resolve: {
		tsconfigPaths: true,
	},
	// The browser tests' server keeps its own copy of the prepared packages: sharing one breaks the
	// pages of an `npm run dev` that's running at the same time.
	cacheDir: process.env.ACADEMY_STATE_DIR ? "node_modules/.vite-e2e" : undefined,
	define: {
		// The R2 binding doesn't expose its bucket's name, and presigned URLs and CORS need it.
		__R2_BUCKET__: JSON.stringify(readBucketName()),
		__APP_VERSION__: JSON.stringify(readPackageVersion()),
		__MIGRATIONS__: JSON.stringify(countMigrations()),
		// For updating, in Settings › System: the prompt, and the link to the update workflow.
		__WORKER_NAME__: JSON.stringify(readWorkerName()),
		__GITHUB_REPO__: JSON.stringify(readGitHubRepo()),
		__MISSING_WORKFLOW__: JSON.stringify(readMissingWorkflow()),
	},
	// Finds every package at the start. Found later, one makes the page reload, which loses what was
	// typed, such as in the setup wizard on a fresh copy.
	optimizeDeps: {
		entries: ["app/**/*.{ts,tsx}"],
		// Loaded only when a video is uploaded. Found that late, it would reload the page mid-upload.
		include: ["mediabunny"],
	},
	server: {
		port: 5173,
	},
});
