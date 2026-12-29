// A fingerprint of the academy's own code. Every build carries its own, and each release lists the
// ones of the official commits before it, so an academy whose code was changed is never overwritten
// by a one-click update.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The code that a build is made from. Changing this list changes every fingerprint, so academies on
 * older versions would look customized: they'd need one update through GitHub.
 */
export const SOURCE_PATHS = [
	"app",
	"certificates",
	"components",
	"db",
	"locales",
	"public",
	"react-router.config.ts",
	"server",
	"themes",
	"vite.config.ts",
];

const counts = (path) =>
	!path.endsWith(".md") && !path.split("/").some((part) => part.startsWith("."));

/** The ID Git gives a file's content. Windows line endings count as the ones in the repo. */
function blobId(bytes) {
	const content = bytes.includes(0)
		? bytes
		: Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
	return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/** @param {Map<string, string>} files path to blob ID */
function fingerprint(files) {
	const hash = createHash("sha256");
	for (const path of [...files.keys()].filter(counts).sort()) {
		hash.update(`${path}\0${files.get(path)}\n`);
	}
	return hash.digest("hex").slice(0, 32);
}

/** The fingerprint of the files on disk. */
export function hashSource(cwd = root) {
	const files = new Map();
	const add = (path) => {
		if (!counts(path)) return;
		const stat = statSync(join(cwd, path), { throwIfNoEntry: false });
		if (stat?.isDirectory()) {
			for (const name of readdirSync(join(cwd, path))) add(`${path}/${name}`);
		} else if (stat) {
			files.set(path, blobId(readFileSync(join(cwd, path))));
		}
	};
	for (const path of SOURCE_PATHS) add(path);
	return fingerprint(files);
}

/** The fingerprint of a commit, or null for one from before fingerprints. */
export function hashCommit(commit, cwd = root) {
	const git = (args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 2 ** 26 });
	if (!git(["ls-tree", "--name-only", commit, "--", "scripts/release/source-hash.mjs"]))
		return null;
	const files = new Map();
	for (const line of git(["ls-tree", "-r", "-z", commit, "--", ...SOURCE_PATHS]).split("\0")) {
		const match = /^\d+ blob (\w+)\t(.+)$/s.exec(line);
		if (match) files.set(match[2], match[1]);
	}
	return fingerprint(files);
}

/** The fingerprints of the last commits of the branch that leads to `commit`, newest first. */
export function hashHistory(commit = "HEAD", cwd = root, limit = 300) {
	const commits = execFileSync(
		"git",
		["log", "--first-parent", `--max-count=${limit}`, "--format=%H", commit],
		{ cwd, encoding: "utf8" },
	).split("\n");
	const hashes = commits.filter(Boolean).map((c) => hashCommit(c, cwd));
	return [...new Set(hashes.filter(Boolean))];
}
