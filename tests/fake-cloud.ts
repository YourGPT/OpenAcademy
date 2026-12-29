import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { AppEnv } from "../server/env";
import { toBase64, toHex } from "../server/lib/crypto";
import type { ReleaseManifest } from "../server/lib/release";

/** Stands in for GitHub's releases and the parts of Cloudflare's API that an update uses. */

export const TOKEN = "test-cloudflare-token";
export const QUEUE = "yourgpt-academy-jobs";
export const VERSION = "9.9.9";
export const LIVE = "11111111-1111-4111-8111-111111111111";
export const UPLOADED = "22222222-2222-4222-8222-222222222222";

const encoder = new TextEncoder();
const sha256 = async (data: BufferSource) => toHex(await crypto.subtle.digest("SHA-256", data));

export interface Release {
	manifest: Uint8Array<ArrayBuffer>;
	signature: string;
	worker: Uint8Array<ArrayBuffer>;
	assets: Uint8Array<ArrayBuffer>;
}

/** Makes a release and signs it with the tests' key. */
export async function makeRelease(changes: Partial<ReleaseManifest> = {}): Promise<Release> {
	const worker = encoder.encode(
		JSON.stringify([
			{
				name: "index.js",
				content_type: "application/javascript+module",
				content_base64: btoa("export default {}"),
			},
		]),
	);
	const files = [
		{ path: "/assets/a.js", type: "text/javascript; charset=utf-8", text: "a()" },
		{ path: "/assets/b.css", type: "text/css; charset=utf-8", text: "b{}" },
	];
	let data = "";
	const list: ReleaseManifest["assets"]["list"] = [];
	for (const [i, file] of files.entries()) {
		const encoded = btoa(file.text);
		list.push({
			path: file.path,
			hash: String(i + 1).repeat(32),
			size: file.text.length,
			type: file.type,
			offset: data.length,
			length: encoded.length,
		});
		data += encoded;
	}
	const assets = encoder.encode(data);
	const manifest: ReleaseManifest = {
		format: 1,
		repo: "YourGPT/OpenAcademy",
		version: VERSION,
		permissions: ["workers_scripts:edit"],
		worker: {
			file: "worker.json",
			size: worker.length,
			sha256: await sha256(worker),
			mainModule: "index.js",
			compatibilityDate: "2026-12-01",
			compatibilityFlags: ["nodejs_compat"],
		},
		assets: {
			file: "assets.bin",
			size: assets.length,
			sha256: await sha256(assets),
			config: {},
			list,
		},
		bindings: [
			{ name: "SITE_URL", type: "plain_text", text: "https://academy.example.com" },
			{ name: "DB", type: "d1" },
			{ name: "FILES", type: "r2_bucket" },
			{ name: "JOBS", type: "queue" },
			{ name: "AI", type: "ai" },
		],
		crons: ["0 * * * *"],
		consumer: { batch_size: 10, max_retries: 3, max_wait_time_ms: 5000 },
		migrations: [],
		sources: ["an-older-commit", "source-of-this-build"],
		...changes,
	};
	return { ...(await signed(encoder.encode(JSON.stringify(manifest)))), worker, assets };
}

/** Signs a manifest with the tests' key, or with `key`. */
export async function signed(manifest: Uint8Array<ArrayBuffer>, key?: CryptoKey) {
	const own = await crypto.subtle.importKey("jwk", env.TEST_RELEASE_KEY, "Ed25519", false, [
		"sign",
	]);
	const signature = await crypto.subtle.sign("Ed25519", key ?? own, manifest);
	return { manifest, signature: toBase64(signature) };
}

export interface Call {
	method: string;
	path: string;
	token: string | null;
	body: any;
}

export class FakeCloud {
	calls: Call[] = [];
	/** What GitHub has. Null: the release has no files. */
	release: Release | null = null;
	latest = VERSION;
	/** Answers these paths in another way: a status, or "down" for no answer. */
	broken = new Map<RegExp, number | "down">();
	/** The token's state in Cloudflare. */
	tokenStatus: "active" | "expired" | "disabled" | null = "active";
	accounts = [{ id: "acc1" }];
	live = {
		id: LIVE,
		bindings: [
			{ name: "SITE_URL", type: "plain_text", text: "https://changed-in-the-dashboard.test" },
			{ name: "CLOUDFLARE_API_TOKEN", type: "secret_text" },
			{ name: "SESSION_SECRET", type: "secret_text" },
			{ name: "DB", type: "d1", id: "d" },
			{ name: "FILES", type: "r2_bucket", bucket_name: "my-files" },
			{ name: "JOBS", type: "queue", queue_name: QUEUE },
		] as any[],
		placement: { mode: "smart" },
		limits: { cpu_ms: 30_000 },
	};
	deployed: { version_id: string; percentage: number }[] = [
		{ version_id: LIVE, percentage: 100 },
	];
	/** Static files that Cloudflare already has, by hash. */
	stored = new Set<string>();
	crons = ["0 * * * *"];
	consumer: Record<string, unknown> = { batch_size: 10, max_retries: 3, max_wait_time_ms: 5000 };
	queueName = QUEUE;

	install() {
		return vi
			.spyOn(globalThis, "fetch")
			.mockImplementation((input, init) => this.answer(new Request(input as string, init)));
	}

	to(method: string, path: RegExp): Call[] {
		return this.calls.filter((c) => c.method === method && path.test(c.path));
	}

	private async answer(req: Request): Promise<Response> {
		const url = new URL(req.url);
		const path = url.pathname + url.search;
		const type = req.headers.get("content-type") ?? "";
		const body = type.startsWith("multipart/")
			? await req.formData()
			: type.includes("json")
				? await req.json()
				: null;
		const token = req.headers.get("authorization");
		this.calls.push({ method: req.method, path: url.host + path, token, body });
		for (const [pattern, how] of this.broken)
			if (pattern.test(`${req.method} ${url.host}${path}`)) {
				if (how === "down") throw new TypeError("Network connection lost.");
				return this.error(how, "It broke");
			}
		if (url.host === "api.github.com")
			return Response.json({
				tag_name: `v${this.latest}`,
				html_url: `https://github.com/YourGPT/OpenAcademy/releases/tag/v${this.latest}`,
			});
		if (url.host === "github.com") return this.github(url.pathname);
		if (url.host === "api.cloudflare.com")
			return this.cloudflare(req.method, path.replace("/client/v4", ""), body, token);
		return new Response("Not here", { status: 599 });
	}

	private github(path: string): Response {
		const file = path.split("/").pop();
		const base = `/YourGPT/OpenAcademy/releases/download/v${this.latest}/`;
		if (!this.release || path !== base + file)
			return new Response("Not Found", { status: 404 });
		const content = {
			"manifest.json": this.release.manifest,
			"manifest.json.sig": this.release.signature,
			"worker.json": this.release.worker,
			"assets.bin": this.release.assets,
		}[file!];
		if (!content) return new Response("Not Found", { status: 404 });
		return new Response(content, { headers: { "content-length": `${content.length}` } });
	}

	private error(status: number, message: string) {
		// A careless answer that repeats the token, which must not reach anyone.
		const errors = [{ code: 1, message: `${message} (${TOKEN})` }];
		return Response.json({ success: false, errors, result: null }, { status });
	}

	private cloudflare(method: string, path: string, body: any, auth: string | null): Response {
		const ok = (result: unknown) => Response.json({ success: true, errors: [], result });
		if (path.endsWith("/tokens/verify")) {
			if (!this.tokenStatus || path.startsWith("/accounts/"))
				return this.error(401, "Invalid API Token");
			return ok({ id: "t", status: this.tokenStatus });
		}
		if (path.startsWith("/accounts/acc1/workers/assets/upload")) {
			if (auth !== "Bearer upload-jwt") return this.error(401, "Wrong key");
			for (const hash of (body as FormData).keys()) this.stored.add(hash);
			return Response.json({ success: true, result: { jwt: "done-jwt" } }, { status: 201 });
		}
		if (auth !== `Bearer ${TOKEN}` || this.tokenStatus !== "active")
			return this.error(401, "Authentication error");
		const own = "/accounts/acc1/workers";
		if (path.startsWith("/accounts?")) return ok(this.accounts);
		if (path.startsWith(`${own}/workers?`))
			return ok([
				{ id: "w0", name: "another", references: { queues: [{ queue_name: "x" }] } },
				{
					id: "w1",
					name: "my-academy",
					references: { queues: [{ queue_name: this.queueName }] },
				},
			]);
		if (path === `${own}/scripts/my-academy/deployments`) {
			if (method === "POST") this.deployed = body.versions;
			return ok(method === "POST" ? {} : { deployments: [{ versions: this.deployed }] });
		}
		if (path === `${own}/workers/w1/versions` && method === "POST") return ok({ id: UPLOADED });
		if (path.startsWith(`${own}/workers/w1/versions/`))
			return ok({ ...this.live, id: path.split("/").pop() });
		if (path === `${own}/scripts/my-academy/assets-upload-session`) {
			const wanted = Object.values(body.manifest as Record<string, { hash: string }>)
				.map((f) => f.hash)
				.filter((hash) => !this.stored.has(hash));
			return ok({
				jwt: wanted.length ? "upload-jwt" : "done-jwt",
				buckets: wanted.length ? [wanted] : [],
			});
		}
		if (path === `${own}/scripts/my-academy/schedules`) {
			if (method === "PUT") this.crons = body.map((c: { cron: string }) => c.cron);
			return ok({ schedules: this.crons.map((cron) => ({ cron })) });
		}
		if (path.startsWith("/accounts/acc1/queues?"))
			return ok([
				{
					queue_id: "q1",
					queue_name: QUEUE,
					consumers: [
						{
							consumer_id: "c1",
							script: "my-academy",
							dead_letter_queue: "my-dlq",
							settings: this.consumer,
						},
					],
				},
			]);
		if (path === "/accounts/acc1/queues/q1/consumers/c1" && method === "PUT") {
			this.consumer = body.settings;
			return ok({});
		}
		return this.error(404, `No route for ${method} ${path}`);
	}
}

/** The academy's settings, with a queue that keeps its messages for the test to deliver. */
export function envWithQueue(changes: Partial<AppEnv> = {}) {
	const sent: { body: any; delay: number }[] = [];
	const JOBS = {
		async send(body: unknown, options?: { delaySeconds?: number }) {
			sent.push({ body: structuredClone(body), delay: options?.delaySeconds ?? 0 });
		},
		async sendBatch() {},
	};
	return { sent, env: { ...env, JOBS, ...changes } as unknown as AppEnv };
}
