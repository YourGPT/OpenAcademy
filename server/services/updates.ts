import {
	APP_VERSION,
	type AppEnv,
	githubRepo,
	MISSING_WORKFLOW,
	RELEASE_KEYS,
	SOURCE_HASH,
} from "../env";
import { checkRelease, UPSTREAM_REPO } from "../lib/release";

/** The "Update academy" workflow in the deployer's own repo, or null when it isn't known. */
export function updateWorkflowUrl(repo: string): string | null {
	if (!repo || repo.toLowerCase() === UPSTREAM_REPO.toLowerCase()) return null;
	return `https://github.com/${repo}/actions/workflows/update-academy.yml`;
}

/**
 * Where to add the workflow when the deployer's repo doesn't have it: GitHub's new-file page with it
 * filled in, or the README when the repo isn't known. Null when it's there.
 */
export function addWorkflowUrl(repo: string, query = MISSING_WORKFLOW): string | null {
	if (!query) return null;
	return updateWorkflowUrl(repo)
		? `https://github.com/${repo}/new/main?${query}`
		: `https://github.com/${UPSTREAM_REPO}#through-github`;
}

/** Whether "Update now" can install the latest release, and if not, why. */
export type OneClick =
	| "ready"
	/** This build knows no key that signs releases. */
	| "off"
	/** This academy's code isn't an official version's, so an update would overwrite the changes. */
	| "customized"
	| "no-files"
	| "unsigned"
	| "unsupported"
	/** GitHub didn't answer. */
	| "unknown";

export interface UpdateInfo {
	current: string;
	latest: string | null;
	newer: boolean;
	url: string | null;
	checkedAt: number;
	oneClick: OneClick;
}

export function compareVersions(a: string, b: string): number {
	const pa = a
		.replace(/^v/, "")
		.split(/[.-]/)
		.map((n) => Number.parseInt(n, 10) || 0);
	const pb = b
		.replace(/^v/, "")
		.split(/[.-]/)
		.map((n) => Number.parseInt(n, 10) || 0);
	for (let i = 0; i < 3; i++) {
		if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
	}
	return 0;
}

const isVersion = (text: string) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(text);

async function readOneClick(version: string): Promise<OneClick> {
	if (!RELEASE_KEYS.length) return "off";
	try {
		const release = await checkRelease(version);
		if (release.state !== "ready") return release.state;
		return isOfficial(release.manifest.sources) ? "ready" : "customized";
	} catch {
		return "unknown";
	}
}

/** Whether this academy's code is the same as an official version's. */
export const isOfficial = (sources: string[]) => sources.includes(SOURCE_HASH);

const CACHE_KEY = "updates:latest";

/**
 * Checks GitHub for the latest release, at most every 6 hours (cached in KV). An answer that will
 * soon be different, such as a release whose files aren't there yet, is kept for 10 minutes.
 */
export async function checkForUpdate(env: AppEnv, fresh = false): Promise<UpdateInfo> {
	const wanted = env.UPDATE_RELEASE?.trim();
	const cacheKey = wanted ? `${CACHE_KEY}:${wanted}` : CACHE_KEY;
	const cached = fresh ? null : await env.KV.get<UpdateInfo>(cacheKey, "json").catch(() => null);
	if (cached && cached.current === APP_VERSION && cached.oneClick) return cached;

	let latest: string | null = null;
	let url: string | null = null;
	try {
		const res = await fetch(
			`https://api.github.com/repos/${UPSTREAM_REPO}/releases/${wanted ? `tags/${encodeURIComponent(wanted)}` : "latest"}`,
			{
				headers: { accept: "application/vnd.github+json", "user-agent": "yourgpt-academy" },
				signal: AbortSignal.timeout(4000),
			},
		);
		if (res.ok) {
			const data = (await res.json()) as { tag_name?: string; html_url?: string };
			const version = data.tag_name?.replace(/^v/, "") ?? "";
			latest = isVersion(version) ? version : null;
			url = data.html_url ?? null;
		}
	} catch {
		// Offline or rate-limited: show no update notice.
	}
	const order = latest ? compareVersions(latest, APP_VERSION) : 0;
	// A test release, such as 1.4.0-rc.2, also replaces 1.4.0-rc.1.
	const newer = order > 0 || (Boolean(wanted) && order === 0 && latest !== APP_VERSION);
	const oneClick = latest && newer ? await readOneClick(latest) : "unknown";
	const info: UpdateInfo = {
		current: APP_VERSION,
		latest,
		newer,
		url,
		checkedAt: Date.now(),
		oneClick,
	};
	const settled = latest && (!newer || !["unknown", "no-files", "unsigned"].includes(oneClick));
	await env.KV.put(cacheKey, JSON.stringify(info), {
		expirationTtl: settled ? 6 * 60 * 60 : 10 * 60,
	}).catch(() => {});
	return info;
}

/** The GitHub way to update, for the System screen. */
export function githubUpdate(env: AppEnv) {
	const repo = githubRepo(env);
	return { repo, workflow: updateWorkflowUrl(repo), addWorkflow: addWorkflowUrl(repo) };
}
