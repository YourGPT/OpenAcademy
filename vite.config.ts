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
	readReleaseKeys,
} from "./scripts/read-wrangler.mjs";
import { hashSource } from "./scripts/release/source-hash.mjs";

// The files of a release run in every academy, so nothing in them is about one copy. The update
// gives the Worker these values as variables instead (server/env.ts).
const release = process.env.ACADEMY_RELEASE === "1";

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
		__R2_BUCKET__: JSON.stringify(release ? "" : readBucketName()),
		__APP_VERSION__: JSON.stringify(readPackageVersion()),
		__MIGRATIONS__: JSON.stringify(countMigrations()),
		// For the link from Settings › System to the update workflow.
		__GITHUB_REPO__: JSON.stringify(release ? "" : readGitHubRepo()),
		__MISSING_WORKFLOW__: JSON.stringify(release ? "" : readMissingWorkflow()),
		// For one-click updates: whose releases to trust, and whether this copy's code was changed.
		__RELEASE_KEYS__: JSON.stringify(readReleaseKeys()),
		__SOURCE_HASH__: JSON.stringify(hashSource()),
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
