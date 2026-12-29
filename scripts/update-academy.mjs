// Brings the latest YourGPT Academy release into your own copy of the repo.
//
//   node scripts/update-academy.mjs          makes a local branch to look over and push yourself
//   node scripts/update-academy.mjs --pr     pushes it and opens a pull request (the Action)
//   node scripts/update-academy.mjs --check  fails while an update's conflicts aren't fixed
//
// A copy made by the Deploy button may share no Git history with ours. So this fetches two
// releases, the installed one and the latest, and merges the difference between them.
// It uses only Node and Git, so nothing has to be installed first.
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { mergePackageJson, mergeWrangler, parseJsonc } from "./merge-config.mjs";

const UPSTREAM = "YourGPT/OpenAcademy";
const WORKFLOWS = ".github/workflows";
/** Committed with an update that has conflicts. Builds and deploys stop while it exists. */
export const CONFLICT_FILE = "UPDATE-CONFLICTS.md";
/** Files with their own merge, left out of Git's. */
const OWN_MERGE = ["wrangler.jsonc", "package.json", "package-lock.json"];
/** Git labels conflicts with these ref names. */
const THEIRS = "academy-update/yours";
const RELEASE = "academy-update/release";
const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies", "overrides"];

/** A problem to explain to the person, without a stack trace. */
export class UpdateError extends Error {}

/** Child processes get no GitHub token unless they need it. */
function plainEnv(extra = {}) {
	const { GH_TOKEN, GITHUB_TOKEN, ...env } = process.env;
	return { ...env, GIT_TERMINAL_PROMPT: "0", ...extra };
}

function gitIn(cwd) {
	return (args, { input, env, codes = [0] } = {}) => {
		try {
			return execFileSync("git", args, {
				cwd,
				input,
				env: plainEnv(env),
				encoding: "utf8",
				maxBuffer: 512 * 1024 * 1024,
				stdio: ["pipe", "pipe", "pipe"],
			});
		} catch (error) {
			if (codes.includes(error.status)) return error.stdout;
			throw new Error(`git ${args[0]} failed:\n${error.stderr || error.message}`);
		}
	};
}

/** The Action's checkout is shallow. A full clone stays full: --depth would cut its history. */
const depth = (git, n) =>
	git(["rev-parse", "--is-shallow-repository"]).trim() === "true" ? [`--depth=${n}`] : [];

/** "v1.4.0" or "1.4.0" to [1, 4, 0]. Anything else is refused, so a tag is safe to use. */
export function parseVersion(text) {
	const match = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text ?? "");
	return match ? match.slice(1).map(Number) : null;
}

export function compareVersions(a, b) {
	const x = parseVersion(a);
	const y = parseVersion(b);
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
	return 0;
}

/**
 * The commit the copy came from. The Deploy button copies our main branch, which can be behind or
 * ahead of the release with the same version, so this looks at every commit with that version.
 * It picks the one with the fewest differences, but never one with a change that the copy doesn't
 * have, because the update would then skip it. With equal numbers, the oldest is safest.
 */
function findBase(git, tag, target, head, installed) {
	// Without the files that have their own merge, and the workflows, which the button leaves out.
	const files = (commit) => {
		const tree = new Map();
		for (const line of git(["ls-tree", "-r", "-z", commit]).split("\0")) {
			const at = line.indexOf("\t");
			const path = line.slice(at + 1);
			if (line && !OWN_MERGE.includes(path) && !path.startsWith(`${WORKFLOWS}/`)) {
				tree.set(path, line.slice(0, at));
			}
		}
		return tree;
	};
	const hasVersion = (commit) => {
		try {
			const text = git(["cat-file", "blob", `${commit}:package.json`]);
			return JSON.parse(text).version === installed;
		} catch {
			return false;
		}
	};
	const commits = (...range) =>
		git(["rev-list", "--first-parent", ...range])
			.split("\n")
			.filter(Boolean);
	const mine = files(head);
	const read = (commit) => {
		const tree = files(commit);
		const paths = new Set([...tree.keys(), ...mine.keys()]);
		const differences = [...paths].filter((path) => tree.get(path) !== mine.get(path));
		return { commit, tree, differences };
	};

	const [, ...earlier] = commits(tag);
	const first = earlier.findIndex((commit) => !hasVersion(commit));
	const before = first === -1 ? earlier : earlier.slice(0, first);
	const after = commits(`${tag}..${target}`).filter(hasVersion);
	const candidates = [...before.reverse(), tag, ...after.reverse()].map(read);
	const safe = candidates.filter(
		({ tree, differences }, i) =>
			!candidates
				.slice(0, i)
				.some((older) =>
					differences.some(
						(path) =>
							older.tree.get(path) === mine.get(path) &&
							older.tree.get(path) !== tree.get(path),
					),
				),
	);
	const best = safe.reduce((a, b) => (b.differences.length < a.differences.length ? b : a));
	// Closer to a commit from before this version: the version in package.json isn't theirs.
	if (first !== -1 && read(earlier[first]).differences.length < best.differences.length) {
		throw new UpdateError(
			`Your copy looks older than ${installed}, the version in its package.json, so an update could leave out parts of the release without saying so. Nothing was changed. Set "version" in package.json to the release your copy came from, then run this again.`,
		);
	}
	return best.commit;
}

/** Which way a file is merged when Git can't: guides at the root stay as they are. */
const isGuide = (path) => /^[^/]+\.md$/i.test(path) || path === "LICENSE";

/** Reads `git merge-tree -z`: the merged tree, then each conflicted path's stages. */
function parseMergeTree(output) {
	const parts = output.split("\0");
	const files = new Map();
	let i = 1;
	for (; parts[i]; i++) {
		const [, stage, path] = /^\d+ [0-9a-f]+ (\d)\t([\s\S]+)$/.exec(parts[i]);
		files.set(path, (files.get(path) ?? new Set()).add(Number(stage)));
	}
	return { tree: parts[0], files };
}

/** Rebuilds the lockfile for a copy that has its own packages. No install scripts run. */
function rebuildLock(files) {
	const dir = mkdtempSync(join(tmpdir(), "academy-lock-"));
	try {
		for (const [name, text] of Object.entries(files)) {
			if (text !== null) writeFileSync(join(dir, name), text);
		}
		execFileSync(
			"npm",
			["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
			{ cwd: dir, env: plainEnv(), stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 },
		);
		return readFileSync(join(dir, "package-lock.json"), "utf8");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Merges a release into the commit at HEAD, as one new commit on its own branch. The files in
 * the folder aren't touched. `upstream` is any address Git can fetch from.
 */
export function prepareUpdate({ cwd, upstream, latest, lock = rebuildLock }) {
	const git = gitIn(cwd);
	if (!parseVersion(latest)) throw new UpdateError("The latest release has no version number.");
	const release = latest.replace(/^v/, "");

	const read = (commit, path) => {
		if (!git(["ls-tree", commit, "--", path])) return null;
		return git(["cat-file", "blob", `${commit}:${path}`]);
	};
	const theirPackage = read("HEAD", "package.json");
	const installed = theirPackage && JSON.parse(theirPackage).version;
	if (!parseVersion(installed)) {
		throw new UpdateError(
			"The version in package.json isn't one of ours, such as 1.3.0. Set it to the release your copy came from, then run this again.",
		);
	}
	// First, because a merged update has the new version even while its conflicts stop the build.
	if (read("HEAD", CONFLICT_FILE) !== null) {
		throw new UpdateError(
			`The last update still has conflicts, so it isn't live. Fix them and delete ${CONFLICT_FILE}, then run this again.`,
		);
	}
	if (compareVersions(latest, installed) <= 0) return { upToDate: true, installed, release };

	// With their history, which findBase needs.
	const fetchTag = (tag, ref) =>
		git(["fetch", "--quiet", "--no-tags", upstream, `+refs/tags/${tag}:${ref}`]);
	try {
		fetchTag(latest, "refs/academy-update/latest");
	} catch (error) {
		throw new UpdateError(`Couldn't get release ${release}. ${error.message}`);
	}
	try {
		try {
			fetchTag(`v${installed}`, "refs/academy-update/base");
		} catch {
			fetchTag(installed, "refs/academy-update/base");
		}
	} catch (error) {
		throw new UpdateError(
			`Couldn't get release ${installed}, the version in your package.json. Without it, your own changes can't be told apart from ours. ${error.message}`,
		);
	}
	const commitOf = (ref) => git(["rev-parse", "--verify", `${ref}^{commit}`]).trim();
	const target = commitOf("refs/academy-update/latest");
	const head = commitOf("HEAD");
	const base = findBase(git, commitOf("refs/academy-update/base"), target, head, installed);

	const work = mkdtempSync(join(tmpdir(), "academy-update-"));
	let indexes = 0;
	/** Changes a tree without touching the folder or its index. A null text removes the path. */
	const editTree = (tree, edit) => {
		const env = { GIT_INDEX_FILE: join(work, `index-${indexes++}`) };
		git(["read-tree", tree], { env });
		edit({
			copyFrom(commit, path) {
				const paths = git(["ls-files", "-z", "--", `:(literal)${path}`], { env });
				if (paths) {
					git(["update-index", "--force-remove", "-z", "--stdin"], { env, input: paths });
				}
				const entries = git(["ls-tree", "-r", "-z", commit, "--", path]);
				git(["update-index", "-z", "--index-info"], { env, input: entries });
			},
			write(path, text) {
				if (text === null) {
					git(["update-index", "--force-remove", "--", path], { env });
					return;
				}
				const blob = git(["hash-object", "-w", "--stdin"], { input: text }).trim();
				git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
			},
		});
		return git(["write-tree"], { env }).trim();
	};
	const identity = {
		GIT_AUTHOR_NAME: "github-actions[bot]",
		GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
		GIT_COMMITTER_NAME: "github-actions[bot]",
		GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
	};
	const commitTree = (tree, parent, message) =>
		git(["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", parent], {
			input: message,
			env: identity,
		}).trim();

	try {
		// The release, except workflows and the files merged below: with those as they were in the
		// installed version, Git sees no change to them and leaves the copy's own alone.
		const targetTree = editTree(target, (files) => {
			for (const path of [WORKFLOWS, ...OWN_MERGE]) files.copyFrom(base, path);
		});
		git(["update-ref", `refs/${RELEASE}`, commitTree(targetTree, base, `Release ${release}`)]);
		git(["update-ref", `refs/${THEIRS}`, head]);
		const merged = parseMergeTree(
			git(
				[
					"-c",
					"merge.directoryRenames=false",
					"-c",
					"merge.conflictStyle=merge",
					"merge-tree",
					"--write-tree",
					"--no-messages",
					"-z",
					"--allow-unrelated-histories",
					`--merge-base=${base}`,
					THEIRS,
					RELEASE,
				],
				{ codes: [0, 1] },
			),
		);

		const result = {
			upToDate: false,
			installed,
			release,
			head,
			branch: `academy-update/${release}`,
			conflicts: [],
			keptGuides: [],
			keptDeleted: [],
			movedBack: [],
			notes: [],
			wrangler: null,
			noAccountId: false,
			packageConflicts: [],
			workflows: [],
			migrations: [],
		};
		const writes = new Map();
		const isMarked = (path) => (read(merged.tree, path) ?? "").includes(`<<<<<<< ${THEIRS}`);
		for (const [path, stages] of merged.files) {
			if (isGuide(path) && stages.has(2)) {
				writes.set(path, read(head, path) ?? read(merged.tree, path));
				result.keptGuides.push(path);
			} else if (!stages.has(2) && stages.has(1)) {
				// Git adds the side's name when a folder now has the file's name.
				const name = path.replace(/~academy-update_release(_\d+)?$/, "");
				if (git(["ls-tree", base, "--", name])) {
					writes.set(path, null);
					result.keptDeleted.push(name);
				} else {
					// The release moved a file they had deleted. Its other files may need it.
					result.movedBack.push(path);
				}
			} else {
				const why = isMarked(path)
					? "both versions are in the file, between `<<<<<<<` and `>>>>>>>`"
					: stages.has(3)
						? "both sides changed it. Compare it with the release's file"
						: "the release removed it, but you had changed it. Yours is still there";
				result.conflicts.push({ path, why });
			}
		}

		// wrangler.jsonc: their IDs, names and values stay. Only new settings are added.
		const config = [base, head, target].map((commit) => read(commit, "wrangler.jsonc"));
		if (config[1] === null) {
			if (config[0] !== config[2]) {
				result.conflicts.push({
					path: "wrangler.jsonc",
					why: "your copy doesn't have this file, and the release changed it. Add the new settings to the config you use",
				});
			}
		} else if (config[0] !== null && config[2] !== null) {
			try {
				result.wrangler = mergeWrangler(...config);
				const { vars, env } = parseJsonc(result.wrangler.text).value;
				result.noAccountId = ![{ vars }, ...Object.values(env ?? {})].some((section) =>
					section?.vars?.R2_ACCOUNT_ID?.trim?.(),
				);
				if (result.wrangler.text !== config[1]) {
					writes.set("wrangler.jsonc", result.wrangler.text);
				}
			} catch (error) {
				result.conflicts.push({
					path: "wrangler.jsonc",
					why: `it couldn't be read (${error.message}), so nothing was added. Compare it with the release's file`,
				});
			}
		}

		const pack = mergePackageJson(
			read(base, "package.json"),
			theirPackage,
			read(target, "package.json"),
		);
		result.packageConflicts = pack.conflicts;
		writes.set("package.json", pack.text);
		mergeLock(pack.value);

		function mergeLock(manifest) {
			const path = "package-lock.json";
			const [before, own, after] = [base, head, target].map((commit) => read(commit, path));
			if (own === null || after === null) {
				if (after !== null) {
					result.notes.push(
						"Your copy has no `package-lock.json`. Update the lockfile you use before you merge.",
					);
				}
				return;
			}
			const named = (text) => {
				const value = JSON.parse(text);
				value.name = manifest.name;
				if (value.packages?.[""]) value.packages[""].name = manifest.name;
				return value;
			};
			const print = (value) =>
				`${JSON.stringify(value, null, /\n([\t ]+)/.exec(after)[1])}\n`;
			const wanted = JSON.parse(read(target, "package.json"));
			const unchanged =
				isDeepStrictEqual(
					{ ...named(own), version: 0 },
					{ ...named(before), version: 0 },
				) && DEPENDENCIES.every((key) => isDeepStrictEqual(manifest[key], wanted[key]));
			if (unchanged) {
				writes.set(path, print(named(after)));
				return;
			}
			try {
				const text = lock({
					"package.json": pack.text,
					"package-lock.json": print(named(after)),
					".npmrc": read(head, ".npmrc"),
				});
				// npm can succeed and still leave packages out, such as those in workspace folders.
				const root = JSON.parse(text).packages?.[""] ?? {};
				const complete = ["dependencies", "devDependencies", "optionalDependencies"].every(
					(key) => isDeepStrictEqual(root[key] ?? {}, manifest[key] ?? {}),
				);
				if (!complete || manifest.workspaces) {
					throw new Error("the result doesn't have all your packages");
				}
				writes.set(path, text);
				result.notes.push(
					"You have your own packages, so `package-lock.json` was rebuilt from the release's. If you had updated a package inside it, check that version.",
				);
			} catch (error) {
				const detail = String(error.stderr || error.message)
					.trim()
					.split("\n")[0];
				console.warn(`npm couldn't rebuild package-lock.json: ${detail}`);
				result.conflicts.push({
					path,
					why: "npm couldn't rebuild it. Run `npm install` on this branch and commit the result",
				});
			}
		}

		const changed = (args) => {
			const parts = git([
				"diff-tree",
				"-r",
				"-z",
				"--no-renames",
				"--name-status",
				base,
				target,
				"--",
				...args,
			]).split("\0");
			const list = [];
			for (let i = 0; i + 1 < parts.length; i += 2) {
				list.push({ status: parts[i], path: parts[i + 1] });
			}
			return list;
		};
		// Copies don't publish releases, so they have no use for that one.
		result.workflows = changed([WORKFLOWS]).filter(
			(f) => f.path !== `${WORKFLOWS}/release.yml`,
		);
		result.migrations = changed(["db/migrations"])
			.filter((f) => f.status === "A" && f.path.endsWith(".sql"))
			.map((f) => f.path);

		result.needsFixes = Boolean(
			result.conflicts.length ||
				result.packageConflicts.length ||
				result.wrangler?.conflicts.length,
		);
		if (result.needsFixes) {
			writes.set(
				CONFLICT_FILE,
				`# Finish the update\n\n${describeConflicts(result, Infinity)}`,
			);
		}
		const tree = editTree(merged.tree, (files) => {
			for (const [path, text] of writes) files.write(path, text);
			// GitHub refuses a push from an Action that changes a workflow, so make sure.
			files.copyFrom(head, WORKFLOWS);
		});
		result.commit = commitTree(tree, head, `Update YourGPT Academy to ${release}\n`);
		return result;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** Names and values from repos go into Markdown as code, on one line, so they stay plain text. */
export function code(text) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the target
	const line = String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, "?");
	const ticks = Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(ticks + 1);
	return ticks ? `${fence} ${line} ${fence}` : `${fence}${line}${fence}`;
}

/** For the pull request, whose text GitHub limits. The conflict file lists everything. */
const LIST_LIMIT = 50;
function bullets(items, limit = LIST_LIMIT) {
	const lines = items.slice(0, limit).map((item) => `- ${item}`);
	if (items.length > limit) lines.push(`- and ${items.length - limit} more`);
	return lines.join("\n");
}
const setting = (s) => `${code(s.setting)}: yours ${code(s.theirs)}, release ${code(s.release)}`;

function describeConflicts(result, limit = LIST_LIMIT) {
	const parts = [
		`You changed the same things as release ${result.release}. Builds and deploys stop until this is done, so your live academy stays as it is.`,
	];
	if (result.conflicts.length) {
		parts.push(
			"**Files to fix**",
			bullets(
				result.conflicts.map((c) => `${code(c.path)}: ${c.why}.`),
				limit,
			),
		);
	}
	const settings = [
		["package.json", result.packageConflicts],
		["wrangler.jsonc", result.wrangler?.conflicts ?? []],
	];
	for (const [file, list] of settings) {
		if (!list.length) continue;
		parts.push(
			`**${code(file)}**: yours was kept. Change it if the release needs its value.`,
			bullets(list.map(setting), limit),
		);
	}
	parts.push(
		`When you've fixed everything on this branch, delete ${code(CONFLICT_FILE)} and merge.`,
	);
	return `${parts.join("\n\n")}\n`;
}

/** The pull request's text. */
export function describeUpdate(result) {
	const { installed, release, wrangler } = result;
	const files = `https://github.com/${UPSTREAM}`;
	const parts = [
		`Updates this academy from ${installed} to ${release}. [What's new](${files}/releases) · [All changes](${files}/compare/v${installed}...v${release})`,
	];
	const section = (title, ...text) => parts.push(`### ${title}`, ...text);

	if (result.noAccountId) {
		parts.push(
			"> [!WARNING]\n> **Merging this can turn uploads off.** `R2_ACCOUNT_ID` is empty in your `wrangler.jsonc`, and each deploy replaces the value in the Cloudflare dashboard with the one in that file. If you set it in the dashboard, copy it to `vars` in `wrangler.jsonc` on this branch before you merge.",
		);
	}

	if (result.needsFixes) section("Fix these conflicts first", describeConflicts(result).trim());

	const before = [
		"Changed a variable in the Cloudflare dashboard, such as `SITE_URL`? Put the same value under `vars` in `wrangler.jsonc`. Each deploy replaces dashboard variables with the ones in that file. Secrets are safe.",
	];
	if (result.migrations.length) {
		before.push(
			"This update changes the database. Note the time before you merge, so you can go back to it (see **Updating** in the README).",
		);
	}
	section("Before you merge", bullets(before));

	if (wrangler?.added.length || wrangler?.changed.length || wrangler?.kept.length) {
		section(
			"Your settings in `wrangler.jsonc`",
			"Your own IDs, names and values are unchanged.",
		);
		if (wrangler.added.length) {
			parts.push(
				"Added. Check these names: a new bucket, queue or database must exist in your Cloudflare account, or be created by the deploy.",
				bullets(wrangler.added.map(code)),
			);
			if (wrangler.environments.length) {
				parts.push(
					`**Your file has its own environments:** ${list(wrangler.environments)}. They don't inherit bindings or variables, so copy the added ones into each environment you deploy.`,
				);
			}
		}
		if (wrangler.changed.length) {
			parts.push(
				"Updated, because you still had our earlier default:",
				bullets(wrangler.changed.map(setting)),
			);
		}
		if (wrangler.kept.length) {
			parts.push(
				"Different in the release. Yours was kept:",
				bullets(wrangler.kept.map(setting)),
			);
		}
	}
	if (result.migrations.length) {
		section(
			"Database changes",
			"These run before the new version goes live. Going back to older code doesn't undo them.",
			bullets(result.migrations.map(code)),
		);
	}
	if (result.workflows.length) {
		const words = { A: "new", D: "removed", M: "changed" };
		section(
			"Workflow files to update yourself",
			`GitHub doesn't let an Action change workflow files, so these were left out. The academy runs without them. To update them, copy them from [the release](${files}/tree/v${release}/${WORKFLOWS}).`,
			bullets(
				result.workflows.map((f) => `${code(f.path)} (${words[f.status] ?? "changed"})`),
			),
		);
	}
	const notes = [...result.notes];
	if (result.keptGuides.length) {
		notes.push(`You changed these guides too, so yours were kept: ${list(result.keptGuides)}`);
	}
	if (result.keptDeleted.length) {
		notes.push(
			`You deleted these files and the release changed them. They stay deleted: ${list(result.keptDeleted)}`,
		);
	}
	if (result.movedBack.length) {
		notes.push(
			`The release moved files that you had deleted. They're back under their new names, because other files may need them: ${list(result.movedBack)}`,
		);
	}
	if (notes.length) section("Also", bullets(notes));

	section(
		"After you merge",
		"Cloudflare builds and deploys it on its own. If the build fails, your live academy stays on the version it has.",
	);
	return `${parts.join("\n\n")}\n`;
}
const list = (paths) =>
	paths.slice(0, LIST_LIMIT).map(code).join(", ") +
	(paths.length > LIST_LIMIT ? " and more" : "");

/** The GitHub CLI, the only child process that gets the token. */
function runGh(args, input) {
	return execFileSync("gh", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
}

/** Pushes the update's branch and opens the pull request. Never replaces a branch. */
export function openPullRequest({ cwd, result, repo, base, remote = "origin", gh = runGh }) {
	const { branch, commit, head, release } = result;
	// Git asks the GitHub CLI for the token, so it's never in an argument or saved to a file.
	const withToken = (args) => {
		try {
			return execFileSync(
				"git",
				[
					"-c",
					"credential.helper=",
					"-c",
					"credential.helper=!gh auth git-credential",
					...args,
				],
				{ cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
			);
		} catch (error) {
			throw new Error(`git ${args[0]} failed:\n${error.stderr || error.message}`);
		}
	};
	// Anyone can open a pull request from a fork with this branch name, so those don't count.
	const open = JSON.parse(
		gh([
			"pr",
			"list",
			"--repo",
			repo,
			"--head",
			branch,
			"--state",
			"open",
			"--json",
			"url,isCrossRepository",
		]),
	).filter((pr) => pr.isCrossRepository === false);
	if (open.length) return { url: open[0].url, existing: true };

	if (withToken(["ls-remote", "--heads", remote, `refs/heads/${branch}`]).trim()) {
		const git = gitIn(cwd);
		withToken(["fetch", "--quiet", ...depth(git, 2), remote, `refs/heads/${branch}`]);
		const show = (rev) => git(["rev-parse", rev]).trim();
		// Left by a run that could push but not open the pull request. Anything else may be
		// someone's work.
		const ours =
			show("FETCH_HEAD^{tree}") === show(`${commit}^{tree}`) && show("FETCH_HEAD^") === head;
		if (!ours) {
			throw new UpdateError(
				`The branch ${branch} is already in your repo and has no open pull request. Delete it, then run this again.`,
			);
		}
	} else {
		withToken(["push", "--quiet", remote, `${commit}:refs/heads/${branch}`]);
	}

	const title = `Update academy to ${release}${result.needsFixes ? " (conflicts to fix)" : ""}`;
	const create = (...extra) =>
		gh(
			[
				"pr",
				"create",
				"--repo",
				repo,
				"--base",
				base,
				"--head",
				branch,
				"--title",
				title,
				"--body-file",
				"-",
				...extra,
			],
			describeUpdate(result),
		).trim();
	try {
		if (result.needsFixes) {
			try {
				return { url: create("--draft"), existing: false };
			} catch {
				// Some plans have no draft pull requests in private repos.
			}
		}
		return { url: create(), existing: false };
	} catch (error) {
		const compare = `https://github.com/${repo}/compare/${base}...${branch}?expand=1`;
		throw new UpdateError(
			`The update is ready on the branch ${branch}, but GitHub didn't let this Action open a pull request. ` +
				"In your repo, open Settings › Actions › General › Workflow permissions, turn on " +
				'"Allow GitHub Actions to create and approve pull requests", save, and run this again. ' +
				`Or open it yourself: ${compare}\n\n${error.stderr || error.message}`,
		);
	}
}

/** What's left to fix from the last update, if anything. */
export function unfinishedUpdate(cwd) {
	if (existsSync(join(cwd, CONFLICT_FILE))) {
		return `An update isn't finished. Follow ${CONFLICT_FILE}, then delete it.`;
	}
	let marked = "";
	try {
		marked = gitIn(cwd)(["grep", "-l", "-I", "-e", `^<<<<<<< ${THEIRS}`], { codes: [0, 1] });
	} catch {
		// Not a Git folder: the file above is the only sign.
	}
	return marked ? `These files still have conflicts from an update:\n${marked.trim()}` : null;
}

async function latestRelease() {
	const token = process.env.GH_TOKEN;
	const res = await fetch(`https://api.github.com/repos/${UPSTREAM}/releases/latest`, {
		headers: {
			accept: "application/vnd.github+json",
			"user-agent": "yourgpt-academy",
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		signal: AbortSignal.timeout(20_000),
	});
	if (res.status === 404) return null;
	if (!res.ok) throw new UpdateError(`GitHub didn't answer (${res.status}). Try again later.`);
	return (await res.json()).tag_name;
}

function report(text) {
	console.log(text);
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
	}
}

async function main(args) {
	const cwd = fileURLToPath(new URL("..", import.meta.url));
	if (args.includes("--check")) {
		const problem = unfinishedUpdate(cwd);
		if (problem) throw new UpdateError(problem);
		return;
	}
	const latest = await latestRelease();
	if (!latest) {
		report("There's no release of YourGPT Academy yet, so there's nothing to update.");
		return;
	}
	const result = prepareUpdate({ cwd, upstream: `https://github.com/${UPSTREAM}.git`, latest });
	if (result.upToDate) {
		report(
			`Your academy is up to date. You have ${result.installed}, and the latest release is ${result.release}.`,
		);
		return;
	}
	if (args.includes("--pr")) {
		const { url, existing } = openPullRequest({
			cwd,
			result,
			repo: process.env.GITHUB_REPOSITORY,
			base: process.env.BASE_BRANCH,
		});
		report(
			existing
				? `The pull request for ${result.release} is already open: ${url}`
				: `Opened a pull request to update to ${result.release}: ${url}`,
		);
		return;
	}
	gitIn(cwd)(["branch", result.branch, result.commit]);
	report(
		`${describeUpdate(result)}\nThe update is on the local branch ${result.branch}. Look it over, push it and merge it.`,
	);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
	main(process.argv.slice(2)).catch((error) => {
		const text = error instanceof UpdateError ? error.message : error.stack;
		console.error(text);
		if (process.env.GITHUB_STEP_SUMMARY) {
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**The update stopped.** ${text}\n`);
		}
		process.exitCode = 1;
	});
}
