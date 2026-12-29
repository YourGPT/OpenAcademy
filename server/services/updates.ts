import { APP_VERSION, type AppEnv, GITHUB_REPO, MISSING_WORKFLOW } from "../env";

/** Where releases are published. Forks check this repo for newer versions. */
export const UPSTREAM_REPO = "YourGPT/OpenAcademy";

/** The deployer's own repo, or null when it isn't known. Never ours. */
export function ownRepo(repo = GITHUB_REPO): string | null {
	return repo && repo.toLowerCase() !== UPSTREAM_REPO.toLowerCase() ? repo : null;
}

/** The "Update academy" workflow in the deployer's own repo, or null when it isn't known. */
export function updateWorkflowUrl(repo = GITHUB_REPO): string | null {
	const own = ownRepo(repo);
	return own && `https://github.com/${own}/actions/workflows/update-academy.yml`;
}

/**
 * Where to add the workflow when the deployer's repo doesn't have it: GitHub's new-file page with it
 * filled in, or the README when the repo isn't known. Null when it's there.
 */
export function addWorkflowUrl(repo = GITHUB_REPO, query = MISSING_WORKFLOW): string | null {
	if (!query) return null;
	return updateWorkflowUrl(repo)
		? `https://github.com/${repo}/new/main?${query}`
		: `https://github.com/${UPSTREAM_REPO}#updating`;
}

export interface UpdateInfo {
	current: string;
	latest: string | null;
	newer: boolean;
	url: string | null;
	checkedAt: number;
}

function compare(a: string, b: string): number {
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

/** Checks GitHub for the latest release, at most every 6 hours (cached in KV). */
export async function checkForUpdate(env: AppEnv): Promise<UpdateInfo> {
	const cacheKey = "updates:latest";
	const cached = await env.KV.get<UpdateInfo>(cacheKey, "json").catch(() => null);
	if (cached && cached.current === APP_VERSION) return cached;

	let latest: string | null = null;
	let url: string | null = null;
	try {
		const res = await fetch(`https://api.github.com/repos/${UPSTREAM_REPO}/releases/latest`, {
			headers: { accept: "application/vnd.github+json", "user-agent": "yourgpt-academy" },
			signal: AbortSignal.timeout(4000),
		});
		if (res.ok) {
			const data = (await res.json()) as { tag_name?: string; html_url?: string };
			latest = data.tag_name?.replace(/^v/, "") ?? null;
			url = data.html_url ?? null;
		}
	} catch {
		// Offline or rate-limited: show no update notice.
	}
	const info: UpdateInfo = {
		current: APP_VERSION,
		latest,
		newer: latest ? compare(latest, APP_VERSION) > 0 : false,
		url,
		checkedAt: Date.now(),
	};
	await env.KV.put(cacheKey, JSON.stringify(info), { expirationTtl: 6 * 60 * 60 }).catch(
		() => {},
	);
	return info;
}
