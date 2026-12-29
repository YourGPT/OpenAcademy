// Tests the update on throwaway Git repos: one for our releases, and a copy of the installed
// release with its own first commit, like a copy that shares no history. Nothing goes online.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeWrangler, parseJsonc } from "./merge-config.mjs";
import { newFileQuery, parseGitHubRepo, readGitHubRepo } from "./read-wrangler.mjs";
import {
	CONFLICT_FILE,
	code,
	compareVersions,
	describeUpdate,
	openPullRequest,
	parseVersion,
	prepareUpdate,
	unfinishedUpdate,
} from "./update-academy.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
let dir;
let count = 0;
before(() => {
	dir = mkdtempSync(join(tmpdir(), "academy-update-test-"));
	// Never read the developer's own Git settings, such as signing or hooks.
	process.env.GIT_CONFIG_GLOBAL = "/dev/null";
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	for (const who of ["AUTHOR", "COMMITTER"]) {
		process.env[`GIT_${who}_NAME`] = "Test";
		process.env[`GIT_${who}_EMAIL`] = "test@example.com";
	}
});
after(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const json = (value) => `${JSON.stringify(value, null, "\t")}\n`;

function write(cwd, files) {
	for (const [path, text] of Object.entries(files)) {
		const file = join(cwd, path);
		if (text === null) rmSync(file, { force: true });
		else {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		}
	}
}
function commit(cwd, files, message = "Change") {
	write(cwd, files);
	git(cwd, "add", "-A");
	git(cwd, "commit", "-q", "--allow-empty", "-m", message);
}
function repo(files) {
	const cwd = join(dir, `repo-${count++}`);
	mkdirSync(cwd);
	git(cwd, "init", "-q", "-b", "main");
	commit(cwd, files, "Start");
	return cwd;
}

const pack = (version, extra = {}) =>
	json({
		name: "yourgpt-academy",
		version,
		scripts: { build: "react-router build" },
		dependencies: { hono: "^5.0.0", react: "^19.0.0" },
		...extra,
	});
const lockfile = (version, extra = {}) =>
	json({
		name: "yourgpt-academy",
		version,
		lockfileVersion: 3,
		packages: { "": { name: "yourgpt-academy", version }, ...extra },
	});
const wrangler = `{
	"name": "yourgpt-academy",
	"main": "./server/worker.ts",
	"compatibility_date": "2026-12-01",
	/** The database. */
	"d1_databases": [
		{ "binding": "DB", "database_name": "yourgpt-academy", "migrations_dir": "db/migrations" }
	]
}
`;
const lines = (...changed) => {
	const all = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
	for (const [n, text] of changed) all[n - 1] = text;
	return `${all.join("\n")}\n`;
};
const BASE = {
	"package.json": pack("1.3.0"),
	"package-lock.json": lockfile("1.3.0"),
	"wrangler.jsonc": wrangler,
	"README.md": lines(),
	"app/home.tsx": lines(),
	"app/old.tsx": lines(),
	"app/gone.tsx": lines(),
	"db/migrations/0001_a.sql": "create table a (id);\n",
	".github/workflows/ci.yml": "name: CI\n",
};

/** Our repo with releases 1.3.0 and 1.4.0. */
function releases(changes = {}, base = BASE) {
	const cwd = repo(base);
	git(cwd, "tag", "v1.3.0");
	commit(cwd, {
		"package.json": pack("1.4.0"),
		"package-lock.json": lockfile("1.4.0"),
		"app/home.tsx": lines([2, "release line 2"]),
		"app/new.tsx": "new\n",
		...changes,
	});
	git(cwd, "tag", "v1.4.0");
	return cwd;
}
const update = (cwd, upstream, extra = {}) =>
	prepareUpdate({ cwd, upstream, latest: "v1.4.0", ...extra });
const file = (cwd, result, path) => git(cwd, "show", `${result.commit}:${path}`);
const names = (cwd, result) =>
	git(cwd, "ls-tree", "-r", "--name-only", result.commit).trim().split("\n");

describe("versions", () => {
	test("compares numbers, not text", () => {
		assert.ok(compareVersions("v1.10.0", "1.9.9") > 0);
		assert.equal(compareVersions("v1.3.0", "1.3.0"), 0);
	});
	test("refuses anything that isn't a plain version", () => {
		for (const bad of ["v1.4.0; rm -rf /", "--upload-pack=x", "1.4", "1.4.0\n", "", null]) {
			assert.equal(parseVersion(bad), null);
		}
		assert.throws(
			() => prepareUpdate({ cwd: repo(BASE), upstream: "none", latest: "$(id)" }),
			/no version number/,
		);
	});
});

describe("the update", () => {
	test("brings in the release and keeps their edits, with no shared history", () => {
		const cwd = repo({
			...BASE,
			"app/home.tsx": lines([11, "my line 11"]),
			"app/mine.tsx": "mine\n",
		});
		const result = update(cwd, releases({ "app/old.tsx": null }));
		assert.equal(result.needsFixes, false);
		assert.equal(
			file(cwd, result, "app/home.tsx"),
			lines([2, "release line 2"], [11, "my line 11"]),
		);
		const files = names(cwd, result);
		assert.ok(files.includes("app/mine.tsx") && files.includes("app/new.tsx"));
		assert.ok(!files.includes("app/old.tsx") && !files.includes(CONFLICT_FILE));
		assert.equal(JSON.parse(file(cwd, result, "package.json")).version, "1.4.0");
		// One commit on top of theirs, and nothing in the folder moved.
		assert.equal(git(cwd, "rev-parse", `${result.commit}^`), git(cwd, "rev-parse", "HEAD"));
		assert.equal(git(cwd, "status", "--porcelain"), "");
	});

	test("works in a shallow clone, like the Action's, and in a fork", () => {
		const upstream = releases();
		const fork = join(dir, `fork-${count++}`);
		git(
			dir,
			"-c",
			"advice.detachedHead=false",
			"clone",
			"-q",
			"--depth=1",
			"--branch=v1.3.0",
			`file://${upstream}`,
			fork,
		);
		const result = update(fork, `file://${upstream}`);
		assert.equal(result.needsFixes, false);
		assert.ok(names(fork, result).includes("app/new.tsx"));
	});

	test("doesn't cut the history of a full clone", () => {
		const cwd = repo(BASE);
		update(cwd, `file://${releases()}`);
		assert.equal(git(cwd, "rev-parse", "--is-shallow-repository").trim(), "false");
	});

	test("changes that came early, before their release, aren't conflicts", () => {
		const cwd = repo({ ...BASE, "app/home.tsx": lines([2, "release line 2"]) });
		assert.equal(update(cwd, releases()).needsFixes, false);
	});

	describe("a copy of our main branch, made between two releases", () => {
		/** Releases with two commits between them that change the same line and add a file. */
		function between() {
			const cwd = repo(BASE);
			git(cwd, "tag", "v1.3.0");
			const first = { "app/home.tsx": lines([2, "early"]), "app/early.tsx": "early\n" };
			commit(cwd, first);
			commit(cwd, {
				"package.json": pack("1.4.0"),
				"package-lock.json": lockfile("1.4.0"),
				"app/home.tsx": lines([2, "final"]),
				"app/early.tsx": "final\n",
			});
			git(cwd, "tag", "v1.4.0");
			return { upstream: cwd, first };
		}

		test("has no conflicts in files they never touched", () => {
			const { upstream, first } = between();
			const cwd = repo({ ...BASE, ...first, "app/old.tsx": lines([1, "mine"]) });
			const result = update(cwd, upstream);
			assert.equal(result.needsFixes, false);
			assert.equal(file(cwd, result, "app/home.tsx"), lines([2, "final"]));
			assert.equal(file(cwd, result, "app/old.tsx"), lines([1, "mine"]));
		});

		test("doesn't skip a change they never got", () => {
			const { upstream, first } = between();
			// They took one of the two early files by hand.
			const cwd = repo({ ...BASE, "app/early.tsx": first["app/early.tsx"] });
			const result = update(cwd, upstream);
			assert.equal(file(cwd, result, "app/home.tsx"), lines([2, "final"]));
			assert.deepEqual(
				result.conflicts.map((c) => c.path),
				["app/early.tsx"],
			);
		});
	});

	describe("a copy of our main branch, made before its version was tagged", () => {
		const start = { ...BASE, "package.json": pack("1.2.0") };
		/** 1.3.0 in three commits, of which only the last is tagged, then 1.4.0. */
		function untagged() {
			const cwd = repo(start);
			const early = { "package.json": pack("1.3.0"), "app/home.tsx": lines([4, "early"]) };
			commit(cwd, early);
			const late = { "app/late.tsx": "late\n", "db/migrations/0002_b.sql": "b\n" };
			commit(cwd, late);
			commit(cwd, { "app/old.tsx": lines([6, "last"]) });
			git(cwd, "tag", "v1.3.0");
			commit(cwd, { "package.json": pack("1.4.0"), "app/new.tsx": "new\n" });
			git(cwd, "tag", "v1.4.0");
			return { upstream: cwd, early, late };
		}
		const same = (cwd, result) =>
			git(cwd, "diff", "--name-only", result.commit, "refs/academy-update/latest").trim();

		test("gets everything it missed, without the workflows", () => {
			const { upstream, early } = untagged();
			const cwd = repo({ ...start, ...early, ".github/workflows/ci.yml": null });
			const result = update(cwd, upstream);
			assert.equal(result.needsFixes, false);
			assert.equal(same(cwd, result), ".github/workflows/ci.yml");
			assert.deepEqual(result.migrations, ["db/migrations/0002_b.sql"]);
		});

		test("keeps their edits, also in a file that changed before the tag", () => {
			const { upstream, early } = untagged();
			const cwd = repo({ ...start, ...early, "app/old.tsx": lines([11, "mine"]) });
			const result = update(cwd, upstream);
			assert.equal(result.needsFixes, false);
			assert.equal(file(cwd, result, "app/old.tsx"), lines([6, "last"], [11, "mine"]));
			assert.equal(same(cwd, result), "app/old.tsx");
		});

		test("a copy of the tag itself still works", () => {
			const { upstream, early, late } = untagged();
			const all = { ...start, ...early, ...late, "app/old.tsx": lines([6, "last"]) };
			const cwd = repo({ ...all, "app/gone.tsx": null });
			const result = update(cwd, upstream);
			assert.equal(result.needsFixes, false);
			assert.equal(same(cwd, result), "app/gone.tsx");
			assert.deepEqual(result.migrations, []);
		});

		test("stops when the copy is older than its version says", () => {
			const { upstream } = untagged();
			const cwd = repo({ ...start, "package.json": pack("1.3.0") });
			assert.throws(() => update(cwd, upstream), /looks older than 1\.3\.0/);
		});
	});

	test("skipping releases brings in all of them", () => {
		const upstream = releases({ "db/migrations/0002_b.sql": "b\n" });
		commit(upstream, { "package.json": pack("1.5.0"), "db/migrations/0003_c.sql": "c\n" });
		git(upstream, "tag", "v1.5.0");
		const result = update(repo(BASE), upstream, { latest: "v1.5.0" });
		assert.deepEqual(result.migrations, [
			"db/migrations/0002_b.sql",
			"db/migrations/0003_c.sql",
		]);
	});

	test("says when it's up to date, without fetching", () => {
		const cwd = repo({ ...BASE, "package.json": pack("1.4.0") });
		assert.equal(update(cwd, "/nowhere").upToDate, true);
		const ahead = repo({ ...BASE, "package.json": pack("1.5.0") });
		assert.equal(update(ahead, "/nowhere").upToDate, true);
	});

	test("explains a version that was never released", () => {
		const cwd = repo({ ...BASE, "package.json": pack("1.2.7") });
		assert.throws(() => update(cwd, releases()), /Couldn't get release 1\.2\.7/);
	});

	test("leaves workflow files alone and lists them", () => {
		const cwd = repo({ ...BASE, ".github/workflows/mine.yml": "name: Mine\n" });
		const result = update(
			cwd,
			releases({
				".github/workflows/ci.yml": "name: CI 2\n",
				".github/workflows/extra.yml": "name: Extra\n",
			}),
		);
		assert.equal(
			git(cwd, "rev-parse", `${result.commit}:.github/workflows`),
			git(cwd, "rev-parse", "HEAD:.github/workflows"),
		);
		const text = describeUpdate(result);
		assert.match(text, /`\.github\/workflows\/ci\.yml` \(changed\)/);
		assert.match(text, /`\.github\/workflows\/extra\.yml` \(new\)/);
	});

	test("puts odd file names in the pull request as plain text", () => {
		const odd = ".github/workflows/`@team`\n# Hi <img>.yml";
		const result = update(repo(BASE), releases({ [odd]: "x\n" }));
		assert.ok(
			describeUpdate(result).includes("`` .github/workflows/`@team`?# Hi <img>.yml ``"),
		);
		assert.equal(code("a``b"), "``` a``b ```");
	});
});

describe("conflicts", () => {
	test("shows both versions and stops builds until it's fixed", () => {
		const cwd = repo({
			...BASE,
			"app/home.tsx": lines([2, "my line 2"]),
			"app/gone.tsx": lines([1, "my line 1"]),
		});
		const upstream = releases({ "app/gone.tsx": null });
		const result = update(cwd, upstream);
		assert.equal(result.needsFixes, true);
		const home = file(cwd, result, "app/home.tsx");
		assert.match(
			home,
			/<<<<<<< academy-update\/yours\nmy line 2\n=======\nrelease line 2\n>>>>>>>/,
		);
		assert.equal(file(cwd, result, "app/gone.tsx"), lines([1, "my line 1"]));
		const guide = file(cwd, result, CONFLICT_FILE);
		assert.match(guide, /`app\/home\.tsx`: both versions/);
		assert.match(guide, /`app\/gone\.tsx`: the release removed it/);

		git(cwd, "merge", "-q", "--ff-only", result.commit);
		assert.match(unfinishedUpdate(cwd), /isn't finished/);
		assert.throws(() => update(cwd, upstream, { latest: "v1.5.0" }), /still has conflicts/);
		// Not "up to date", although package.json already has the new version.
		assert.throws(() => update(cwd, upstream), /still has conflicts, so it isn't live/);
		commit(cwd, { [CONFLICT_FILE]: null });
		assert.match(unfinishedUpdate(cwd), /app\/home\.tsx/);
		commit(cwd, { "app/home.tsx": lines([2, "both"]) });
		assert.equal(unfinishedUpdate(cwd), null);
	});

	test("keeps their guides and the files they deleted, and says so", () => {
		const cwd = repo({ ...BASE, "README.md": lines([1, "My academy"]), "app/old.tsx": null });
		const result = update(
			cwd,
			releases({ "README.md": lines([1, "New"]), "app/old.tsx": lines([1, "New"]) }),
		);
		assert.equal(result.needsFixes, false);
		assert.equal(file(cwd, result, "README.md"), lines([1, "My academy"]));
		assert.ok(!names(cwd, result).includes("app/old.tsx"));
		assert.match(describeUpdate(result), /yours were kept: `README\.md`/);
		assert.match(describeUpdate(result), /stay deleted: `app\/old\.tsx`/);
	});

	test("brings back a file they deleted when the release moved it", () => {
		const cwd = repo({ ...BASE, "app/old.tsx": null });
		const result = update(
			cwd,
			releases(
				{
					"app/old.tsx": null,
					"app/gone.tsx": null,
					"app/moved.tsx": lines([5, "moved"]),
				},
				{ ...BASE, "app/gone.tsx": "short\n" },
			),
		);
		assert.ok(names(cwd, result).includes("app/moved.tsx"));
		assert.deepEqual(result.keptDeleted, []);
		assert.match(describeUpdate(result), /under their new names.*`app\/moved\.tsx`/);
	});

	test("lists every conflict in the file, even when the pull request can't", () => {
		const many = (text) =>
			Object.fromEntries(
				Array.from({ length: 60 }, (_, i) => [`app/many/${i}.txt`, `${text} ${i}\n`]),
			);
		const cwd = repo({ ...BASE, ...many("mine") });
		const result = update(cwd, releases(many("release"), { ...BASE, ...many("base") }));
		assert.equal(file(cwd, result, CONFLICT_FILE).match(/`app\/many\//g).length, 60);
		assert.match(describeUpdate(result), /and 10 more/);
	});

	test("keeps their binary file and lists it", () => {
		const cwd = repo({ ...BASE, "logo.png": Buffer.from([0, 1, 9]) });
		const base = { ...BASE, "logo.png": Buffer.from([0, 1, 2]) };
		const result = update(cwd, releases({ "logo.png": Buffer.from([0, 1, 3]) }, base));
		assert.deepEqual(
			execFileSync("git", ["show", `${result.commit}:logo.png`], { cwd }),
			Buffer.from([0, 1, 9]),
		);
		assert.match(file(cwd, result, CONFLICT_FILE), /`logo\.png`: both sides changed it/);
	});
});

describe("package.json", () => {
	test("a renamed copy keeps its name, without a conflict", () => {
		const cwd = repo({
			...BASE,
			"package.json": pack("1.3.0", { name: "my-academy" }),
			"package-lock.json": lockfile("1.3.0").replaceAll("yourgpt-academy", "my-academy"),
		});
		const release = lockfile("1.4.0", { "node_modules/hono": { version: "5.1.0" } });
		const lock = () => assert.fail("npm isn't needed");
		const result = update(cwd, releases({ "package-lock.json": release }), { lock });
		const own = JSON.parse(file(cwd, result, "package.json"));
		assert.deepEqual([own.name, own.version], ["my-academy", "1.4.0"]);
		assert.equal(
			file(cwd, result, "package-lock.json"),
			release.replaceAll("yourgpt-academy", "my-academy"),
		);
		assert.equal(result.needsFixes, false);
	});

	test("keeps their packages, rebuilds the lockfile and shows clashes", () => {
		const cwd = repo({
			...BASE,
			"package.json": pack("1.3.0", {
				dependencies: { hono: "^4.0.0", react: "^19.0.0", mine: "1.0.0" },
			}),
		});
		let given;
		const lock = (files) => {
			given = JSON.parse(files["package.json"]);
			return json({ packages: { "": { dependencies: given.dependencies } } });
		};
		const upstream = releases({
			"package.json": pack("1.4.0", { dependencies: { hono: "^6.0.0", react: "^19.1.0" } }),
		});
		const result = update(cwd, upstream, { lock });
		assert.deepEqual(given.dependencies, { hono: "^4.0.0", react: "^19.1.0", mine: "1.0.0" });
		const rebuilt = JSON.parse(file(cwd, result, "package-lock.json"));
		assert.deepEqual(rebuilt.packages[""].dependencies, given.dependencies);
		assert.match(
			file(cwd, result, CONFLICT_FILE),
			/`dependencies › hono`: yours `"\^4\.0\.0"`, release `"\^6\.0\.0"`/,
		);
	});

	test("lists the lockfile when npm can't rebuild it", () => {
		const cwd = repo({
			...BASE,
			"package.json": pack("1.3.0", { dependencies: { hono: "^5.0.0", mine: "1.0.0" } }),
		});
		const offline = () => {
			throw new Error("offline");
		};
		// npm finished, but left their package out.
		const partial = () => lockfile("1.4.0");
		for (const lock of [offline, partial]) {
			assert.match(
				file(cwd, update(cwd, releases(), { lock }), CONFLICT_FILE),
				/`package-lock\.json`: npm couldn't rebuild it/,
			);
		}
	});
});

describe("wrangler.jsonc", () => {
	// A fixed copy of the file we ship. The real one has other names in a deployer's repo, where
	// these tests run too.
	const shipped = readFileSync(join(root, "scripts/fixtures/wrangler.jsonc"), "utf8");
	const change = (text, ...pairs) =>
		pairs.reduce((out, [from, to]) => {
			assert.ok(out.includes(from), `"${from}" isn't in the file`);
			return out.replaceAll(from, to);
		}, text);
	/** A copy with its own names, IDs and variables. */
	const own = change(
		shipped,
		['"name": "yourgpt-academy"', '"name": "acme-learn"'],
		[
			'"database_name": "yourgpt-academy"',
			'"database_id": "d1-id", "database_name": "acme-db"',
		],
		["yourgpt-academy-files", "acme-videos"],
		['"binding": "KV"', '"binding": "KV", "id": "kv-id"'],
		["yourgpt-academy-jobs", "acme-queue"],
		["you@example.com", "owner@acme.test"],
		["https://academy.example.com", "https://learn.acme.test"],
		['"R2_ACCOUNT_ID": ""', '"R2_ACCOUNT_ID": "account-id"'],
	);
	const read = (text) => parseJsonc(text).value;

	test("gets the setting that keeps dashboard variables, and only new variables", () => {
		const release = change(
			shipped,
			['"upload_source_maps": true,', '"upload_source_maps": true, "keep_vars": true,'],
			['"R2_ACCOUNT_ID": ""', '"R2_ACCOUNT_ID": "", "NEW_ONE": "x"'],
		);
		const merged = read(mergeWrangler(shipped, own, release).text);
		assert.equal(merged.keep_vars, true);
		assert.deepEqual(merged.vars, { ...read(own).vars, NEW_ONE: "x" });
	});

	test("reads the shipped file, and leaves it alone when the release changed nothing", () => {
		assert.equal(read(shipped).name, "yourgpt-academy");
		assert.equal(mergeWrangler(shipped, own, shipped).text, own);
	});

	test("adds new settings and keeps every ID, name, value and comment", () => {
		const release = change(
			shipped,
			['"TURNSTILE_SITE_KEY": ""', '"TURNSTILE_SITE_KEY": "",\n\t\t"NEW_VAR": "on"'],
			['"binding": "KV"\n\t\t}', '"binding": "KV"\n\t\t},\n\t\t{ "binding": "CACHE" }'],
			[
				'{ "binding": "JOBS_DLQ", "queue": "yourgpt-academy-jobs-dlq" }',
				'{ "binding": "JOBS_DLQ", "queue": "yourgpt-academy-jobs-dlq" },\n{ "binding": "MAIL", "queue": "yourgpt-academy-mail" }',
			],
			['"crons"', '"extra": true, "crons"'],
			[
				'"upload_source_maps": true,',
				'"upload_source_maps": true,\n"ai": { "binding": "AI" },',
			],
			['"max_retries": 3', '"max_retries": 5, "max_concurrency": 2'],
		);
		const merged = mergeWrangler(shipped, own, release);
		const before = read(own);
		const expected = structuredClone(before);
		expected.vars.NEW_VAR = "on";
		expected.kv_namespaces.push({ binding: "CACHE" });
		// A new resource starts with their Worker's name, so two academies never share one.
		expected.queues.producers.push({ binding: "MAIL", queue: "acme-learn-mail" });
		expected.queues.consumers[0].max_retries = 5;
		expected.queues.consumers[0].max_concurrency = 2;
		expected.triggers.extra = true;
		expected.ai = { binding: "AI" };
		assert.deepEqual(read(merged.text), expected);
		assert.deepEqual([merged.kept, merged.conflicts], [[], []]);
		assert.ok(merged.text.includes('\n\t"ai": {\n\t\t"binding": "AI"\n\t}\n}'));
		for (const comment of own.match(/\/\*[\s\S]*?\*\//g)) {
			assert.ok(merged.text.includes(comment));
		}
	});

	test("never takes a renamed resource, even when they still have our default", () => {
		const release = change(
			shipped,
			['"database_name": "yourgpt-academy"', '"database_name": "academy-v2"'],
			["yourgpt-academy-files", "academy-v2-files"],
			["yourgpt-academy-jobs", "academy-v2-jobs"],
			['"name": "yourgpt-academy"', '"name": "academy-v2"'],
			["you@example.com", "someone@example.com"],
		);
		for (const copy of [shipped, own]) {
			const merged = mergeWrangler(shipped, copy, release);
			const [now, then] = [read(merged.text), read(copy)];
			for (const key of ["name", "vars", "d1_databases", "r2_buckets", "kv_namespaces"]) {
				assert.deepEqual(now[key], then[key], key);
			}
			assert.deepEqual(now.queues.producers, then.queues.producers);
			assert.deepEqual(now.queues.consumers, then.queues.consumers);
			assert.deepEqual(merged.added, []);
			assert.ok(merged.kept.some((k) => k.setting === "d1_databases › DB › database_name"));
		}
	});

	test("never adds our IDs", () => {
		const release = change(
			shipped,
			[
				'"binding": "KV"\n\t\t}',
				'"binding": "KV", "id": "our-kv"\n\t\t}, { "binding": "CACHE", "id": "our-cache" }',
			],
			[
				'"database_name"',
				'"database_id": "our-d1", "migrations_table": "m", "database_name"',
			],
			['"name": "yourgpt-academy"', '"account_id": "our-account", "name": "yourgpt-academy"'],
		);
		const merged = mergeWrangler(shipped, shipped, release);
		const expected = read(shipped);
		expected.d1_databases[0].migrations_table = "m";
		expected.kv_namespaces.push({ binding: "CACHE" });
		assert.deepEqual(read(merged.text), expected);
		assert.deepEqual(
			merged.kept.map((k) => k.setting),
			["account_id", "d1_databases › DB › database_id", "kv_namespaces › KV › id"],
		);
	});

	test("points a new binding to itself at their Worker", () => {
		const release = change(shipped, [
			'"triggers"',
			'"services": [{ "binding": "SELF", "service": "yourgpt-academy" }],\n"triggers"',
		]);
		assert.deepEqual(read(mergeWrangler(shipped, own, release).text).services, [
			{ binding: "SELF", service: "acme-learn" },
		]);
	});

	test("keeps their schedule instead of running both", () => {
		const release = change(shipped, ["0 * * * *", "*/15 * * * *"]);
		const crons = (text) => read(text).triggers.crons;
		const mine = change(own, ["0 * * * *", "30 * * * *"]);
		const merged = mergeWrangler(shipped, mine, release);
		assert.deepEqual(crons(merged.text), ["30 * * * *"]);
		assert.deepEqual(
			merged.kept.map((k) => k.setting),
			["triggers › crons"],
		);
		assert.deepEqual(crons(mergeWrangler(shipped, own, release).text), ["*/15 * * * *"]);
	});

	test("updates code settings they never changed, and shows the ones they did", () => {
		const release = change(
			shipped,
			["2026-12-01", "2027-02-01"],
			["./server/worker.ts", "./server/index.ts"],
			['["nodejs_compat"]', '["nodejs_compat", "new_flag"]'],
		);
		const clean = mergeWrangler(shipped, own, release);
		assert.equal(read(clean.text).compatibility_date, "2027-02-01");
		assert.equal(read(clean.text).main, "./server/index.ts");
		assert.equal(clean.changed.length, 3);

		const edited = change(
			own,
			["2026-12-01", "2027-05-01"],
			["./server/worker.ts", "./mine.ts"],
			['["nodejs_compat"]', '["nodejs_compat", "my_flag"]'],
		);
		const merged = mergeWrangler(shipped, edited, release);
		assert.equal(read(merged.text).compatibility_date, "2027-05-01");
		assert.equal(read(merged.text).main, "./mine.ts");
		assert.deepEqual(read(merged.text).compatibility_flags, [
			"nodejs_compat",
			"my_flag",
			"new_flag",
		]);
		assert.deepEqual(
			merged.conflicts.map((c) => c.setting),
			["main"],
		);
	});

	test("works on plain JSON, trailing commas, CRLF and one-line files", () => {
		const release = change(shipped, [
			'"binding": "KV"\n\t\t}',
			'"binding": "KV"\n\t\t}, { "binding": "CACHE" }',
		]);
		const value = read(own);
		const copies = [
			JSON.stringify(value),
			JSON.stringify(value, null, 2),
			own.replaceAll("\n", "\r\n"),
			own.replace(/\n(\t*)([}\]])/g, ",\n$1$2").replace(/,(\s*),/g, "$1,"),
			own.replace('"id": "kv-id"', '"id": "kv-id" // mine'),
		];
		for (const copy of copies) {
			const merged = mergeWrangler(shipped, copy, release);
			assert.deepEqual(read(merged.text).kv_namespaces, [
				{ binding: "KV", id: "kv-id" },
				{ binding: "CACHE" },
			]);
			assert.equal(read(merged.text).d1_databases[0].database_id, "d1-id");
		}
		assert.ok(!/[^\r]\n/.test(mergeWrangler(shipped, copies[2], release).text));
		assert.deepEqual(
			read(mergeWrangler('{"vars":{}}', '{ "vars": {} }', '{"vars":{"A":"1"}}').text),
			{ vars: { A: "1" } },
		);
	});

	test("goes through the whole update, and isn't touched when it can't be read", () => {
		const release = wrangler.replace(
			'"d1_databases"',
			'"ai": { "binding": "AI" },\n\t"d1_databases"',
		);
		const mine = wrangler.replace(
			'"database_name": "yourgpt-academy"',
			'"database_id": "x", "database_name": "acme"',
		);
		const cwd = repo({ ...BASE, "wrangler.jsonc": mine });
		const result = update(cwd, releases({ "wrangler.jsonc": release }));
		const text = file(cwd, result, "wrangler.jsonc");
		assert.match(text, /"database_id": "x", "database_name": "acme"/);
		assert.match(text, /"ai": \{/);
		assert.match(describeUpdate(result), /`ai: \{"binding":"AI"\}`/);
		assert.doesNotMatch(describeUpdate(result), /its own environments/);
		const split = repo({
			...BASE,
			"wrangler.jsonc": mine.replace('"main"', '"env": { "production": {} },\n\t"main"'),
		});
		assert.match(
			describeUpdate(update(split, releases({ "wrangler.jsonc": release }))),
			/its own environments:\*\* `production`\. They don't inherit/,
		);

		const broken = repo({ ...BASE, "wrangler.jsonc": "{ oops" });
		const stopped = update(broken, releases({ "wrangler.jsonc": release }));
		assert.equal(file(broken, stopped, "wrangler.jsonc"), "{ oops");
		assert.match(
			file(broken, stopped, CONFLICT_FILE),
			/`wrangler\.jsonc`: it couldn't be read/,
		);
	});
});

test("warns at the top when R2_ACCOUNT_ID is empty in wrangler.jsonc", () => {
	const text = (vars, rest = "") => {
		const config = wrangler.replace(
			'"main"',
			`"vars": ${JSON.stringify(vars)},${rest}\n\t"main"`,
		);
		return describeUpdate(update(repo({ ...BASE, "wrangler.jsonc": config }), releases()));
	};
	assert.match(text({ R2_ACCOUNT_ID: "" }).split("###")[0], /can turn uploads off/);
	assert.match(text({}), /can turn uploads off/);
	assert.doesNotMatch(text({ R2_ACCOUNT_ID: "abc" }), /can turn uploads off/);
	const own = ' "env": { "live": { "vars": { "R2_ACCOUNT_ID": "abc" } } },';
	assert.doesNotMatch(text({ R2_ACCOUNT_ID: "" }, own), /can turn uploads off/);
});

describe("the pull request", () => {
	/** A copy with a bare "GitHub" remote, and a stand-in for the GitHub CLI. */
	function setup(files = BASE, replies = {}) {
		const cwd = repo(files);
		const remote = join(dir, `remote-${count++}.git`);
		git(dir, "clone", "-q", "--bare", cwd, remote);
		git(cwd, "remote", "add", "origin", remote);
		const calls = [];
		const gh = (args, input) => {
			calls.push({ args, input });
			if (args[1] === "list") return replies.list ?? "[]";
			return (replies.create ?? (() => "https://github.com/me/academy/pull/1\n"))(args);
		};
		const result = update(cwd, releases());
		const open = () => openPullRequest({ cwd, result, repo: "me/academy", base: "main", gh });
		return { cwd, remote, calls, result, open };
	}

	test("pushes one branch and opens it", () => {
		const { remote, calls, result, open } = setup();
		assert.equal(open().url, "https://github.com/me/academy/pull/1");
		assert.equal(git(remote, "rev-parse", "academy-update/1.4.0").trim(), result.commit);
		assert.equal(git(remote, "rev-parse", "main").trim(), result.head);
		assert.match(calls.at(-1).input, /from 1\.3\.0 to 1\.4\.0/);
		assert.ok(!calls.at(-1).args.includes("--draft"));
	});

	test("points to the open one instead of making another", () => {
		const { remote, open } = setup(BASE, {
			list: '[{"url":"https://x/1","isCrossRepository":false}]',
		});
		assert.deepEqual(open(), { url: "https://x/1", existing: true });
		assert.equal(git(remote, "branch", "--list", "academy-update/*"), "");
	});

	test("never points to a stranger's pull request from a fork", () => {
		const { remote, open } = setup(BASE, {
			list: '[{"url":"https://x/evil","isCrossRepository":true}]',
		});
		assert.deepEqual(open(), {
			url: "https://github.com/me/academy/pull/1",
			existing: false,
		});
		assert.match(git(remote, "branch", "--list", "academy-update/*"), /1\.4\.0/);
	});

	test("explains the setting when GitHub refuses, then works on the next run", () => {
		let allowed = false;
		const { open } = setup(BASE, {
			create: () => {
				if (!allowed) throw new Error("not permitted");
				return "https://x/2";
			},
		});
		assert.throws(open, /Allow GitHub Actions to create and approve pull requests/);
		allowed = true;
		assert.equal(open().url, "https://x/2");
	});

	test("never replaces a branch someone changed", () => {
		const { cwd, remote, open } = setup();
		git(cwd, "push", "-q", remote, "HEAD:refs/heads/academy-update/1.4.0");
		assert.throws(open, /already in your repo/);
		assert.equal(
			git(remote, "rev-parse", "academy-update/1.4.0"),
			git(cwd, "rev-parse", "HEAD"),
		);
	});

	test("is a draft with conflicts, or a normal one where drafts aren't allowed", () => {
		const files = { ...BASE, "app/home.tsx": lines([2, "mine"]) };
		const draft = setup(files);
		draft.open();
		assert.ok(draft.calls.at(-1).args.includes("--draft"));
		assert.ok(draft.calls.at(-1).args.includes("Update academy to 1.4.0 (conflicts to fix)"));
		const { open } = setup(files, {
			create: (args) => {
				if (args.includes("--draft")) throw new Error("no drafts");
				return "https://x/3";
			},
		});
		assert.equal(open().url, "https://x/3");
	});
});

test("--check stops a build while an update isn't finished", () => {
	const cwd = repo({ "a.txt": "a\n" });
	for (const name of ["update-academy.mjs", "merge-config.mjs"]) {
		cpSync(join(root, "scripts", name), join(cwd, "scripts", name));
	}
	const check = () =>
		spawnSync(process.execPath, ["scripts/update-academy.mjs", "--check"], {
			cwd,
			encoding: "utf8",
		});
	assert.equal(check().status, 0);
	write(cwd, { [CONFLICT_FILE]: "x" });
	assert.equal(check().status, 1);
	assert.match(check().stderr, /isn't finished/);
});

test("finds the GitHub repo in a remote address, without its sign-in details", () => {
	for (const address of [
		"https://github.com/me/my.academy.git",
		"https://x-access-token:secret@github.com/me/my.academy\n",
		"git@github.com:me/my.academy.git",
	]) {
		assert.equal(parseGitHubRepo(address), "me/my.academy");
	}
	for (const address of [
		"https://gitlab.com/me/a",
		"https://github.com.evil.test/me/a",
		"/tmp/a",
	]) {
		assert.equal(parseGitHubRepo(address), "");
	}
});

// Only here: in a copy, the workflow can be missing and the README can be their own.
test("the workflow, its copy in scripts and the README's link are the same", {
	skip: readGitHubRepo() !== "YourGPT/OpenAcademy",
}, () => {
	const path = ".github/workflows/update-academy.yml";
	const text = readFileSync(join(root, path), "utf8");
	assert.equal(readFileSync(join(root, "scripts/update-academy.yml"), "utf8"), text);
	const link = /\]\(\.\.\/\.\.\/new\/main\?([^)]+)\)/.exec(
		readFileSync(join(root, "README.md"), "utf8"),
	);
	assert.equal(link?.[1], newFileQuery(path, text));
});
