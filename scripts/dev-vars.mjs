// Creates .dev.vars for local development on first run, with a fresh SESSION_SECRET.
// Values here override wrangler.jsonc vars in `npm run dev`. The file is not committed.
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = fileURLToPath(new URL("../.dev.vars", import.meta.url));

if (!existsSync(path)) {
	const adminEmail = process.env.ADMIN_EMAIL || "admin@example.com";
	const lines = [
		"# Local development values. Not committed. Delete this file to start again.",
		`ADMIN_EMAIL=${adminEmail}`,
		"SITE_URL=http://localhost:5173",
		"EMAIL_FROM=academy@example.com",
		`SESSION_SECRET=${randomBytes(32).toString("hex")}`,
		"",
		"# Uploads straight to R2 (optional locally): an R2 API token with Object Read & Write.",
		"# R2_ACCOUNT_ID=",
		"# R2_ACCESS_KEY_ID=",
		"# R2_SECRET_ACCESS_KEY=",
		"",
		"# Optional fallback if Cloudflare Email Sending is unavailable or fails:",
		"# SMTP_URL=smtps://user:password@smtp.example.com:465",
		"",
		"# Turnstile's always-pass test keys:",
		"# TURNSTILE_SITE_KEY=1x00000000000000000000AA",
		"# TURNSTILE_SECRET=1x0000000000000000000000000000000AA",
		"",
	];
	writeFileSync(path, lines.join("\n"));
	console.log(`Created .dev.vars (admin email: ${adminEmail}).`);
}
