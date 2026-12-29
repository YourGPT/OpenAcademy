import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { readGitHubRepo, readReleaseKeys } from "./read-wrangler.mjs";
import { newKey } from "./release/new-key.mjs";
import {
	buildRelease,
	describeBindings,
	describeConsumer,
	packAssets,
	readMigrations,
} from "./release/package.mjs";
import { publicKeyText, signManifest } from "./release/sign.mjs";
import { hashCommit, hashHistory, hashSource } from "./release/source-hash.mjs";

const temps = [];
function folder(files = {}) {
	const dir = mkdtempSync(join(tmpdir(), "academy-release-test-"));
	temps.push(dir);
	write(dir, files);
	return dir;
}
function write(dir, files) {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
}
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) =>
	execFileSync(
		"git",
		[
			"-c",
			"user.name=T",
			"-c",
			"user.email=t@example.com",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, encoding: "utf8" },
	).trim();

test("a copy's fingerprint is the one of the commit it was made from", () => {
	const dir = folder({
		"scripts/release/source-hash.mjs": "// here\n",
		"app/home.tsx": "one\ntwo\n",
		"themes/README.md": "read me\n",
		"public/logo.png": Buffer.from([0, 13, 10, 1]),
		"wrangler.jsonc": "{}",
	});
	git(dir, "init", "-q", "-b", "main");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "first");
	const first = hashSource(dir);
	assert.equal(hashCommit("HEAD", dir), first);

	// None of these are the academy's code.
	write(dir, {
		"wrangler.jsonc": '{ "name": "mine" }',
		"themes/README.md": "changed\n",
		"app/.DS_Store": "x",
		"README.md": "mine\n",
	});
	assert.equal(hashSource(dir), first);
	// A clone on Windows can have other line endings.
	write(dir, { "app/home.tsx": "one\r\ntwo\r\n" });
	assert.equal(hashSource(dir), first);

	for (const [path, text] of [
		["app/home.tsx", "one\nmine\n"],
		["themes/mine/theme.json", "{}"],
		["public/logo.png", Buffer.from([0, 10, 1])],
	]) {
		const before = hashSource(dir);
		write(dir, { [path]: text });
		assert.notEqual(hashSource(dir), before, path);
	}
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "second");
	assert.deepEqual(hashHistory("HEAD", dir), [hashSource(dir), first]);
});

test("commits from before fingerprints aren't listed", () => {
	const dir = folder({ "app/home.tsx": "one\n" });
	git(dir, "init", "-q", "-b", "main");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "old");
	assert.deepEqual(hashHistory("HEAD", dir), []);
});

test("packs every static file but the ignored ones", () => {
	const dir = folder({
		".assetsignore": "wrangler.json\n.dev.vars\n",
		"wrangler.json": "{}",
		".dev.vars": "SECRET=x",
		"assets/a.js": "a()",
		"assets/b.css": "b{}",
	});
	const { list, data } = packAssets(dir);
	assert.deepEqual(
		list.map((f) => [f.path, f.type, f.size]),
		[
			["/assets/a.js", "text/javascript; charset=utf-8", 3],
			["/assets/b.css", "text/css; charset=utf-8", 3],
		],
	);
	for (const file of list) assert.match(file.hash, /^[0-9a-f]{32}$/);
	const second = data.subarray(list[1].offset, list[1].offset + list[1].length);
	assert.equal(Buffer.from(second.toString(), "base64").toString(), "b{}");

	write(dir, { "file.unknown": "?" });
	assert.throws(() => packAssets(dir), /content type of \.unknown/);
	rmSync(join(dir, "file.unknown"));
	write(dir, { _headers: "/*" });
	assert.throws(() => packAssets(dir), /_headers/);
});

const CONFIG = {
	kv_namespaces: [{ binding: "KV" }],
	d1_databases: [{ binding: "DB" }],
	queues: {
		consumers: [{ queue: "q", max_batch_size: 10, max_batch_timeout: 5, max_retries: 3 }],
	},
	triggers: { crons: ["0 * * * *"] },
};

test("the manifest names what the Worker needs, and nothing of one copy", async () => {
	const form = new FormData();
	form.set(
		"metadata",
		JSON.stringify({
			main_module: "index.js",
			compatibility_date: "2026-12-01",
			compatibility_flags: ["nodejs_compat"],
			bindings: [
				{ name: "SITE_URL", type: "plain_text", text: "https://academy.example.com" },
				{ name: "KV", type: "inherit" },
				{ name: "DB", type: "inherit" },
				{ name: "FILES", type: "r2_bucket", bucket_name: "our-bucket" },
				{ name: "JOBS", type: "queue", queue_name: "our-queue" },
			],
		}),
	);
	const js = { type: "application/javascript+module" };
	form.set("index.js", new File(["export default 1"], "index.js", js));
	form.set("index.js.map", new File(["{}"], "index.js.map", { type: "application/source-map" }));
	const release = await buildRelease({
		version: "1.4.0",
		sources: ["s"],
		bundle: Buffer.from(await new Response(form).arrayBuffer()),
		config: CONFIG,
		assetsDir: folder({ "a.js": "a()" }),
		migrations: [{ name: "0000_a.sql", statements: ["SELECT 1"] }],
	});
	const text = release.manifest.toString();
	assert.doesNotMatch(text, /our-(bucket|queue)/);
	const manifest = JSON.parse(text);
	assert.deepEqual(
		manifest.bindings.map((b) => `${b.name} ${b.type}`),
		["SITE_URL plain_text", "KV kv_namespace", "DB d1", "FILES r2_bucket", "JOBS queue"],
	);
	assert.deepEqual(manifest.consumer, { batch_size: 10, max_retries: 3, max_wait_time_ms: 5000 });
	assert.equal(manifest.worker.size, release.worker.length);
	assert.deepEqual(JSON.parse(release.worker.toString()), [
		{
			name: "index.js",
			content_type: "application/javascript+module",
			content_base64: Buffer.from("export default 1").toString("base64"),
		},
	]);
	assert.throws(() => describeConsumer({}), /one queue consumer/);
	assert.throws(
		() => describeBindings({ bindings: [{ name: "X", type: "inherit" }] }, CONFIG),
		/binding X/,
	);
});

test("splits every migration into single statements", () => {
	const migrations = readMigrations();
	assert.equal(migrations[0].name.slice(0, 5), "0000_");
	for (const { name, statements } of migrations) {
		assert.ok(statements.length, name);
		for (const sql of statements) {
			// D1 runs one statement at a time, so none may hide behind a semicolon.
			const code = sql.replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");
			assert.match(code, /^[^;]+;?\s*$/, `${name}: ${sql.slice(0, 80)}`);
			assert.ok(sql.length < 100_000, name);
		}
	}
});

test("signs only with a key that academies know", () => {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const pem = privateKey.export({ type: "pkcs8", format: "pem" });
	const manifest = Buffer.from('{"version":"1.4.0"}');
	const signature = signManifest(manifest, pem, ["other", publicKeyText(privateKey)]);
	assert.ok(verify(null, manifest, publicKey, Buffer.from(signature, "base64")));
	assert.throws(() => signManifest(manifest, pem, []), /don't know this key/);
	const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
	assert.throws(
		() => signManifest(manifest, rsa.export({ type: "pkcs8", format: "pem" }), []),
		/isn't an Ed25519 key/,
	);
});

test("a new key stays outside the repo, for its owner only, and only its public half is kept", () => {
	const repo = folder({ "server/release-keys.json": "[]\n" });
	const keys = join(repo, "server/release-keys.json");
	const outside = join(folder(), "key.pem");
	assert.throws(() => newKey(join(repo, "key.pem"), keys, repo), /outside the repo/);
	newKey(outside, keys, repo);
	assert.equal(statSync(outside).mode & 0o777, 0o600);
	const pem = readFileSync(outside, "utf8");
	const listed = JSON.parse(readFileSync(keys, "utf8"));
	assert.deepEqual(listed, [publicKeyText(pem)]);
	assert.throws(() => newKey(outside, keys, repo), /already exists/);
	assert.ok(signManifest(Buffer.from("x"), pem, listed));
});

test("the release keys are Ed25519 public keys", { skip: readGitHubRepo() === "" }, () => {
	for (const key of readReleaseKeys()) assert.equal(Buffer.from(key, "base64").length, 32);
});
