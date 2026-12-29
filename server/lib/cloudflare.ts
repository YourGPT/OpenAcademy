/**
 * The Cloudflare API calls behind one-click updates, with CLOUDFLARE_API_TOKEN. The token stays in
 * this file: it's sent to Cloudflare only, and taken out of every error message.
 *
 * https://developers.cloudflare.com/api/resources/workers/
 */
import type { AppEnv } from "../env";

const API = "https://api.cloudflare.com/client/v4";

export class CloudflareError extends Error {
	constructor(
		message: string,
		/** The HTTP status, or 0 when Cloudflare didn't answer. */
		readonly status: number,
	) {
		super(message);
	}
	/** Worth another try later: no answer, too many requests, or trouble at Cloudflare. */
	get temporary(): boolean {
		return (
			this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500
		);
	}
	/** The token isn't valid, or isn't allowed to do this. */
	get refused(): boolean {
		return this.status === 401 || this.status === 403;
	}
}

/** Something the Owner has to fix. Trying again on its own wouldn't help. */
export class UpdateError extends Error {}

interface Options {
	method?: string;
	/** Sent as JSON. */
	json?: unknown;
	/** Sent as it is. */
	body?: BodyInit;
	contentType?: string;
	/** Instead of the token: the static file upload has its own short-lived key. */
	bearer?: string;
	timeoutMs?: number;
}

async function call<T>(env: AppEnv, path: string, options: Options = {}): Promise<T> {
	const token = env.CLOUDFLARE_API_TOKEN?.trim();
	if (!token) throw new UpdateError("CLOUDFLARE_API_TOKEN isn't set.");
	const hide = (text: string) => text.replaceAll(token, "…").slice(0, 300);
	const headers = new Headers({ authorization: `Bearer ${options.bearer ?? token}` });
	const type = options.json === undefined ? options.contentType : "application/json";
	if (type) headers.set("content-type", type);

	let res: Response;
	let text: string;
	try {
		res = await fetch(`${API}${path}`, {
			method: options.method ?? "GET",
			headers,
			body: options.json === undefined ? options.body : JSON.stringify(options.json),
			// The API doesn't redirect. Following one could hand the token to another host.
			redirect: "manual",
			signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
		});
		text = await res.text();
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new CloudflareError(hide(`Cloudflare didn't answer: ${reason}`), 0);
	}
	let body: { success?: boolean; errors?: { message?: string }[]; result?: T } | null = null;
	try {
		body = JSON.parse(text);
	} catch {
		// Not JSON: an error page, or an empty answer.
	}
	if (!res.ok || !body?.success) {
		const reason = body?.errors?.map((e) => e.message).filter(Boolean)[0];
		throw new CloudflareError(
			hide(reason ? `Cloudflare said: ${reason}` : `Cloudflare answered ${res.status}.`),
			// A 200 that isn't an answer from the API is trouble on the way there.
			res.ok ? 0 : res.status,
		);
	}
	return body.result as T;
}

export interface Binding {
	name: string;
	type: string;
	text?: string;
	bucket_name?: string;
	queue_name?: string;
	[key: string]: unknown;
}

/** The Worker version that serves the academy now. */
export interface LiveVersion {
	id: string;
	bindings: Binding[];
	limits?: unknown;
	placement?: unknown;
	cache_options?: unknown;
}

export interface Access {
	accountId: string;
	workerId: string;
	workerName: string;
	live: LiveVersion;
}

const TOKEN_PERMISSION = "Workers Scripts: Edit";

/** Why Cloudflare refused the token: it's gone, it has expired, or a permission is missing. */
async function whyRefused(env: AppEnv, accountId: string | null, what: string): Promise<string> {
	const paths = ["/user/tokens/verify"];
	// Tokens that belong to an account are only known there.
	if (accountId) paths.unshift(`/accounts/${accountId}/tokens/verify`);
	let status: string | undefined;
	for (const path of paths) {
		try {
			status = (await call<{ status?: string }>(env, path)).status;
			break;
		} catch (error) {
			if (!(error instanceof CloudflareError) || error.temporary) throw error;
		}
	}
	if (status === "expired") return "The token has expired. Make a new one in Cloudflare.";
	if (status && status !== "active") return `The token is ${status} in Cloudflare.`;
	if (status)
		return `The token can't ${what}. It's missing the permission ${TOKEN_PERMISSION}, or it isn't for this account.`;
	return "Cloudflare doesn't accept this token. It may have been deleted, or copied incompletely.";
}

/** Runs a call, and turns a refusal into words the Owner can act on. */
async function allowed<T>(
	env: AppEnv,
	accountId: string | null,
	what: string,
	run: () => Promise<T>,
): Promise<T> {
	try {
		return await run();
	} catch (error) {
		// 400 is Cloudflare's answer to text that can't be a token at all.
		if (error instanceof CloudflareError && (error.refused || error.status === 400))
			throw new UpdateError(await whyRefused(env, accountId, what));
		throw error;
	}
}

async function findAccount(env: AppEnv): Promise<string> {
	const set = env.R2_ACCOUNT_ID?.trim();
	if (set) return set;
	const accounts = await allowed(env, null, "list its account", () =>
		call<{ id: string }[]>(env, "/accounts?per_page=5"),
	);
	if (accounts.length === 1) return accounts[0].id;
	throw new UpdateError(
		accounts.length
			? "The token reaches more than one account. Set R2_ACCOUNT_ID to this academy's account ID."
			: "The token can't tell which account it's for. Set R2_ACCOUNT_ID to this academy's account ID.",
	);
}

interface WorkerInfo {
	id: string;
	name: string;
	references?: { queues?: { queue_name: string }[] };
}

/** This academy's own Worker: the one its job queue sends messages to. A queue has only one. */
async function findWorker(env: AppEnv, accountId: string, queue: string): Promise<WorkerInfo> {
	for (let page = 1; page <= 20; page++) {
		const workers = await allowed(env, accountId, "see this account's Workers", () =>
			call<WorkerInfo[]>(
				env,
				`/accounts/${accountId}/workers/workers?per_page=100&page=${page}&order_by=name&order=asc`,
			),
		);
		const own = workers.find((w) => w.references?.queues?.some((q) => q.queue_name === queue));
		if (own) return own;
		if (workers.length < 100) break;
	}
	throw new UpdateError(
		"The token can't see this academy's Worker. Make the token in the Cloudflare account the academy runs in.",
	);
}

/** The version that gets all visitors. During a gradual deployment there are two. */
export async function liveVersionId(
	env: AppEnv,
	accountId: string,
	workerName: string,
): Promise<string> {
	const { deployments } = await call<{
		deployments: { versions: { version_id: string; percentage: number }[] }[];
	}>(env, `/accounts/${accountId}/workers/scripts/${workerName}/deployments`);
	const versions = deployments[0]?.versions ?? [];
	if (versions.length !== 1)
		throw new UpdateError(
			versions.length
				? "Cloudflare is sharing visitors between two versions of this Worker. Finish or undo that gradual deployment first."
				: "Cloudflare doesn't say which version of this Worker is live.",
		);
	return versions[0].version_id;
}

/** Whether the token works and can replace this Worker. Changes nothing. */
export async function checkAccess(env: AppEnv, queue: string): Promise<Access> {
	if (!env.CLOUDFLARE_API_TOKEN?.trim()) throw new UpdateError("CLOUDFLARE_API_TOKEN isn't set.");
	const accountId = await findAccount(env);
	const worker = await findWorker(env, accountId, queue);
	const live = await allowed(env, accountId, "read this Worker's versions", async () => {
		const id = await liveVersionId(env, accountId, worker.name);
		return call<LiveVersion>(
			env,
			`/accounts/${accountId}/workers/workers/${worker.id}/versions/${id}`,
		);
	});
	// Asks to upload a file, and never sends it. Only a token that can edit the Worker may ask.
	await allowed(env, accountId, "change this Worker", () =>
		startAssetUpload(env, accountId, worker.name, [
			{ path: "/token-check.txt", hash: "0".repeat(32), size: 1 },
		]),
	);
	return { accountId, workerId: worker.id, workerName: worker.name, live };
}

export interface AssetEntry {
	path: string;
	hash: string;
	size: number;
}

/** Which static files Cloudflare still needs, in groups, and the key to send them with. */
export function startAssetUpload(
	env: AppEnv,
	accountId: string,
	workerName: string,
	assets: AssetEntry[],
): Promise<{ jwt: string; buckets?: string[][] }> {
	return call(env, `/accounts/${accountId}/workers/scripts/${workerName}/assets-upload-session`, {
		method: "POST",
		json: {
			manifest: Object.fromEntries(
				assets.map(({ path, hash, size }) => [path, { hash, size }]),
			),
		},
	});
}

/** Sends one group of files. The last group's answer has the key that a version needs. */
export function uploadAssets(
	env: AppEnv,
	accountId: string,
	jwt: string,
	files: FormData,
): Promise<{ jwt?: string } | null> {
	return call(env, `/accounts/${accountId}/workers/assets/upload?base64=true`, {
		method: "POST",
		body: files,
		bearer: jwt,
		timeoutMs: 300_000,
	});
}

/** Uploads a new version of the Worker. It isn't live until `deployVersion`. */
export function createVersion(
	env: AppEnv,
	accountId: string,
	workerId: string,
	body: ReadableStream,
): Promise<{ id: string }> {
	return call(env, `/accounts/${accountId}/workers/workers/${workerId}/versions`, {
		method: "POST",
		body,
		contentType: "application/json",
		timeoutMs: 300_000,
	});
}

/** Sends every visitor to a version. */
export function deployVersion(
	env: AppEnv,
	accountId: string,
	workerName: string,
	versionId: string,
	message: string,
): Promise<unknown> {
	return call(env, `/accounts/${accountId}/workers/scripts/${workerName}/deployments`, {
		method: "POST",
		json: {
			strategy: "percentage",
			versions: [{ version_id: versionId, percentage: 100 }],
			annotations: { "workers/message": message },
		},
	});
}

/** Sets the hourly schedule, if it isn't what the release needs. */
export async function setCrons(
	env: AppEnv,
	accountId: string,
	workerName: string,
	crons: string[],
): Promise<void> {
	const path = `/accounts/${accountId}/workers/scripts/${workerName}/schedules`;
	const { schedules } = await call<{ schedules: { cron: string }[] }>(env, path);
	const now = schedules.map((s) => s.cron).sort();
	if (JSON.stringify(now) === JSON.stringify([...crons].sort())) return;
	await call(env, path, { method: "PUT", json: crons.map((cron) => ({ cron })) });
}

interface Queue {
	queue_id: string;
	queue_name: string;
	consumers?: {
		consumer_id: string;
		type?: string;
		script?: string;
		script_name?: string;
		dead_letter_queue?: string;
		settings?: Record<string, unknown>;
	}[];
}

/** Sets how the job queue calls the Worker, if a setting isn't what the release needs. */
export async function setConsumer(
	env: AppEnv,
	accountId: string,
	workerName: string,
	queue: string,
	settings: Record<string, number>,
): Promise<void> {
	const queues = await call<Queue[]>(
		env,
		`/accounts/${accountId}/queues?name=${encodeURIComponent(queue)}`,
	);
	const found = queues.find((q) => q.queue_name === queue);
	const consumer = found?.consumers?.find(
		(c) => (c.script_name ?? c.script) === workerName || found.consumers?.length === 1,
	);
	if (!found || !consumer) throw new CloudflareError("The job queue wasn't found.", 404);
	if (Object.entries(settings).every(([key, value]) => consumer.settings?.[key] === value))
		return;
	await call(
		env,
		`/accounts/${accountId}/queues/${found.queue_id}/consumers/${consumer.consumer_id}`,
		{
			method: "PUT",
			json: {
				type: "worker",
				script_name: workerName,
				dead_letter_queue: consumer.dead_letter_queue,
				settings: { ...consumer.settings, ...settings },
			},
		},
	);
}
