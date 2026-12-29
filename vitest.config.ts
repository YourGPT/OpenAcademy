import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// API and job tests run inside the Workers runtime (workerd) with a real local D1, R2, KV and
// queue, through Miniflare. Browser flows are in e2e/ (Playwright).
export default defineConfig(async () => {
	const migrations = await readD1Migrations("./db/migrations");
	return {
		plugins: [
			cloudflareTest({
				main: "./tests/worker.ts",
				wrangler: { configPath: "./wrangler.jsonc" },
				// Tests bring their own stand-in for Workers AI, and never call Cloudflare.
				remoteBindings: false,
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						ADMIN_EMAIL: "owner@academy.test",
						SITE_URL: "http://academy.test",
						EMAIL_FROM: "academy@academy.test",
						// Never deliver test codes through a developer's SMTP relay.
						SMTP_URL: "",
						SESSION_SECRET: "test-session-secret-0123456789abcdef",
						R2_ACCOUNT_ID: "",
					},
				},
			}),
		],
		resolve: { tsconfigPaths: true },
		define: {
			__R2_BUCKET__: JSON.stringify("academy-test-files"),
			__APP_VERSION__: JSON.stringify("0.0.0-test"),
			__MIGRATIONS__: JSON.stringify(migrations.length),
			__GITHUB_REPO__: JSON.stringify("acme/academy"),
			__WORKER_NAME__: JSON.stringify("acme-academy"),
			__MISSING_WORKFLOW__: JSON.stringify("filename=a.yml"),
		},
		test: {
			include: ["tests/**/*.test.ts"],
			setupFiles: ["./tests/setup.ts"],
		},
	};
});
