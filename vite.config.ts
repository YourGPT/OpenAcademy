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
} from "./scripts/read-wrangler.mjs";

export default defineConfig({
	plugins: [
		cloudflare({
			viteEnvironment: { name: "ssr" },
			// End-to-end tests use their own local database (scripts/e2e-server.mjs).
			persistState: process.env.ACADEMY_STATE_DIR
				? { path: process.env.ACADEMY_STATE_DIR }
				: true,
		}),
		tailwindcss(),
		reactRouter(),
	],
	resolve: {
		tsconfigPaths: true,
	},
	define: {
		// The R2 binding doesn't expose its bucket's name, and presigned URLs and CORS need it.
		__R2_BUCKET__: JSON.stringify(readBucketName()),
		__APP_VERSION__: JSON.stringify(readPackageVersion()),
		__MIGRATIONS__: JSON.stringify(countMigrations()),
		// For the link from Settings › System to the update workflow.
		__GITHUB_REPO__: JSON.stringify(readGitHubRepo()),
		__MISSING_WORKFLOW__: JSON.stringify(readMissingWorkflow()),
	},
	// Finds every package at the start. Found later, one makes the page reload, which loses what was
	// typed, such as in the setup wizard on a fresh copy.
	optimizeDeps: {
		entries: ["app/**/*.{ts,tsx}"],
	},
	server: {
		port: 5173,
	},
});
