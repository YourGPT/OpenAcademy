// Reads wrangler.jsonc (JSON with comments and trailing commas) without a dependency.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Strips // and /* *\/ comments and trailing commas, leaving strings untouched. */
export function stripJsonc(text) {
	let out = "";
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		const next = text[i + 1];
		if (inString) {
			out += ch;
			if (ch === "\\") {
				out += next;
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
		} else if (ch === "/" && next === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (ch === "/" && next === "*") {
			i += 2;
			while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
			i++;
		} else {
			out += ch;
		}
	}
	return out.replace(/,(\s*[}\]])/g, "$1");
}

/** @returns {Record<string, any>} */
export function readWranglerConfig(path = `${root}wrangler.jsonc`) {
	return JSON.parse(stripJsonc(readFileSync(path, "utf8")));
}

/** The R2 bucket name, as the Deploy button wrote it into wrangler.jsonc. */
export function readBucketName() {
	const config = readWranglerConfig();
	return config.r2_buckets?.find((b) => b.binding === "FILES")?.bucket_name ?? "";
}

export function readPackageVersion() {
	return JSON.parse(readFileSync(`${root}package.json`, "utf8")).version;
}

/** The public keys that sign releases. Empty until a maintainer makes one: one-click updates are off. */
export function readReleaseKeys() {
	return JSON.parse(readFileSync(`${root}server/release-keys.json`, "utf8"));
}

/** How many migrations ship with this version, for the System screen's health check. */
export function countMigrations() {
	return readdirSync(`${root}db/migrations`).filter((f) => f.endsWith(".sql")).length;
}

/** "owner/name" from a GitHub remote address. Drops any sign-in details in it. */
export function parseGitHubRepo(address) {
	const match =
		/^(?:https?:\/\/(?:[^/@\s]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
			address.trim(),
		);
	return match?.[1] ?? "";
}

/** The GitHub repo this is built from, for the link to its update workflow. "" if unknown. */
export function readGitHubRepo() {
	try {
		const address = execFileSync("git", ["remote", "get-url", "origin"], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		return parseGitHubRepo(address);
	} catch {
		return "";
	}
}

/**
 * The query for GitHub's new-file page with the update workflow filled in, or "" when this copy has
 * the workflow. The Deploy button's copy doesn't: Cloudflare can't write workflow files.
 */
export function readMissingWorkflow() {
	const path = ".github/workflows/update-academy.yml";
	if (existsSync(root + path)) return "";
	return newFileQuery(path, readFileSync(`${root}scripts/update-academy.yml`, "utf8"));
}

export function newFileQuery(filename, value) {
	return `${new URLSearchParams({ filename, value })}`;
}
