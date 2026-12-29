import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// API and job tests run inside the Workers runtime (workerd) with a real local D1, R2, KV and
// queue, through Miniflare. Browser flows are in e2e/ (Playwright).
export default defineConfig(async () => {
	const migrations = await readD1Migrations("./db/migrations");
	// Signs the releases that tests/one-click.test.ts makes.
	const releaseKey = generateKeyPairSync("ed25519");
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
						CLOUDFLARE_API_TOKEN: "test-cloudflare-token",
						TEST_RELEASE_KEY: releaseKey.privateKey.export({ format: "jwk" }) as Record<
							string,
							string
						>,
					},
					// Has no tables, to run the migrations on.
					d1Databases: { EMPTY_DB: "empty" },
				},
			}),
		],
		resolve: { tsconfigPaths: true },
		define: {
			__R2_BUCKET__: JSON.stringify("academy-test-files"),
			__APP_VERSION__: JSON.stringify("0.0.0-test"),
			__MIGRATIONS__: JSON.stringify(migrations.length),
			__GITHUB_REPO__: JSON.stringify("acme/academy"),
			__MISSING_WORKFLOW__: JSON.stringify("filename=a.yml"),
			__RELEASE_KEYS__: JSON.stringify([
				Buffer.from(
					releaseKey.publicKey.export({ format: "jwk" }).x ?? "",
					"base64url",
				).toString("base64"),
			]),
			__SOURCE_HASH__: JSON.stringify("source-of-this-build"),
		},
		test: {
			include: ["tests/**/*.test.ts"],
			setupFiles: ["./tests/setup.ts"],
		},
	};
});
