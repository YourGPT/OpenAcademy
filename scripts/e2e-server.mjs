// Starts the dev server for the Playwright tests on a fresh, separate local database, so the
// setup wizard runs from the start every time. Your own `npm run dev` data is left alone.
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const stateDir = ".wrangler/e2e";
const port = process.env.E2E_PORT ?? "5174";

rmSync(`${root}${stateDir}`, { recursive: true, force: true });
spawnSync("node", ["scripts/dev-vars.mjs"], { cwd: root, stdio: "inherit" });
const migrate = spawnSync(
	"npx",
	["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", stateDir],
	{ cwd: root, stdio: "inherit" },
);
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

const server = spawn("npx", ["react-router", "dev", "--port", port, "--strictPort"], {
	cwd: root,
	stdio: "inherit",
	env: { ...process.env, ACADEMY_STATE_DIR: stateDir, ACADEMY_AI: "test" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
