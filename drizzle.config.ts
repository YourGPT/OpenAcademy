import { defineConfig } from "drizzle-kit";

// `npm run db:generate` writes SQL migrations to db/migrations. Wrangler applies them:
// locally before `npm run dev`, and to the remote database on every `npm run deploy`.
export default defineConfig({
	dialect: "sqlite",
	schema: "./db/schema.ts",
	out: "./db/migrations",
});
