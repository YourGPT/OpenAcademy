// Runs at the end of `npm run deploy`: makes SESSION_SECRET for you if the Worker doesn't have
// one yet. An existing secret is never replaced, so sessions survive every redeploy.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const run = (args, input) =>
	spawnSync("npx", ["wrangler", ...args], {
		input,
		encoding: "utf8",
		stdio: [input === undefined ? "inherit" : "pipe", "pipe", "pipe"],
	});

const list = run(["secret", "list", "--format", "json"]);
if (list.status !== 0) {
	console.warn(
		"Couldn't list the Worker's secrets, so SESSION_SECRET wasn't checked.\n" +
			"The academy keeps working: it makes a signing key and stores it in D1 until you set one.\n" +
			(list.stderr || list.stdout),
	);
	process.exit(0);
}

let names = [];
try {
	names = JSON.parse(list.stdout).map((s) => s.name);
} catch {
	names = [];
}

if (names.includes("SESSION_SECRET")) {
	console.log("SESSION_SECRET is set.");
	process.exit(0);
}

const put = run(["secret", "put", "SESSION_SECRET"], `${randomBytes(32).toString("hex")}\n`);
if (put.status === 0) {
	console.log("Made SESSION_SECRET and saved it as a Worker secret.");
} else {
	console.warn(`Couldn't save SESSION_SECRET:\n${put.stderr || put.stdout}`);
}
