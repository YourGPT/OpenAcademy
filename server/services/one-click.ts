/**
 * "Update now" in Settings › System: the academy replaces its own Worker with a signed release.
 * Each step is one message on the JOBS queue, and can run again without harm:
 *
 *   check      the token, the release and this Worker. Nothing has changed yet.
 *   download   the release's files to R2, with their checksums
 *   upload     static files and the new Worker version, not live yet
 *   database   missing migrations, each one completely or not at all
 *   switch     the new version gets all visitors
 *   schedule   the cron and the job queue's settings, when the release changes them
 *   confirm    waits until the new version runs this step itself
 *
 * A failure before "switch" leaves the running version as it was. Trying again starts from the
 * first step, and skips what's done.
 */
import { and, desc, eq, lt } from "drizzle-orm";
import { updates } from "../../db/schema";
import type { Db } from "../db";
import { APP_VERSION, type AppEnv, bucketName, githubRepo } from "../env";
import {
	type Access,
	type Binding,
	CloudflareError,
	checkAccess,
	createVersion,
	deployVersion,
	liveVersionId,
	setConsumer,
	setCrons,
	startAssetUpload,
	UpdateError,
	uploadAssets,
} from "../lib/cloudflare";
import {
	deleteDownloads,
	downloadFile,
	loadManifest,
	openFile,
	type ReleaseManifest,
} from "../lib/release";
import { getSetting, setSetting } from "../lib/settings";
import { audit } from "./accounts";
import { checkForUpdate, isOfficial, type OneClick } from "./updates";

export const UPDATE_STEPS = [
	"check",
	"download",
	"upload",
	"database",
	"switch",
	"schedule",
	"confirm",
] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];

type Row = typeof updates.$inferSelect;

/** Silent for this long: the run has died, and the Owner can try again. Retries wait 3 minutes. */
const STALLED_MS = 10 * 60 * 1000;
/** The queue tries a message 4 times in all. The last one is left for saving why it failed. */
const MAX_TRIES = 3;
/** The new version answers within seconds. Give up on it after about 5 minutes. */
const CONFIRM_SECONDS = 10;
const CONFIRM_CHECKS = 30;

export interface UpdateMessage {
	updateId?: string;
	runToken?: string;
	/** For the last step: how often it has looked for the new version. */
	checks?: number;
	/** Filled in by the consumer: this Worker's own job queue. */
	queue?: string;
	attempts?: number;
}

async function send(env: AppEnv, row: Pick<Row, "id" | "runToken">, checks = 0, delay = 0) {
	await env.JOBS.send(
		{
			kind: "update-step",
			runId: crypto.randomUUID(),
			queuedAt: Date.now(),
			updateId: row.id,
			runToken: row.runToken,
			checks,
		},
		delay ? { delaySeconds: delay } : undefined,
	);
}

const lastUpdate = (db: Db) =>
	db.select().from(updates).orderBy(desc(updates.startedAt)).limit(1).get();

export interface UpdateState {
	from: string;
	to: string;
	status: "running" | "stalled" | "done" | "failed";
	step: UpdateStep;
	message: string | null;
	/** The time to restore the database to, if this update changed it. */
	restoreAt: number | null;
	finishedAt: number | null;
}

/** The last update, for the System screen. */
export async function getUpdateState(db: Db): Promise<UpdateState | null> {
	const row = await lastUpdate(db);
	if (!row) return null;
	const silent = Date.now() - row.updatedAt.getTime() > STALLED_MS;
	return {
		from: row.fromVersion,
		to: row.toVersion,
		status: row.status === "running" && silent ? "stalled" : row.status,
		step: row.step as UpdateStep,
		message: row.message,
		restoreAt: row.restoreAt?.getTime() ?? null,
		finishedAt: row.finishedAt?.getTime() ?? null,
	};
}

export type StartError =
	| "no_token"
	| "already_running"
	/** The release changed since the page was opened. */
	| "not_latest"
	| Exclude<OneClick, "ready">;

/** Starts the update to `version`, or goes on with one that failed or died. */
export async function startUpdate(
	env: AppEnv,
	db: Db,
	userId: string,
	version: string,
): Promise<StartError | null> {
	if (!env.CLOUDFLARE_API_TOKEN?.trim()) return "no_token";
	const info = await checkForUpdate(env);
	if (!info.newer || info.latest !== version) return "not_latest";
	if (info.oneClick !== "ready") return info.oneClick;

	const now = new Date();
	await db
		.update(updates)
		.set({ status: "failed", message: "It stopped halfway.", finishedAt: now })
		.where(
			and(
				eq(updates.status, "running"),
				lt(updates.updatedAt, new Date(now.getTime() - STALLED_MS)),
			),
		);
	const last = await lastUpdate(db);
	if (last?.status === "running") return "already_running";

	const run = {
		status: "running" as const,
		step: "check",
		runToken: crypto.randomUUID(),
		message: null,
		startedBy: userId,
		finishedAt: null,
		updatedAt: now,
	};
	// The same update again keeps its row, and so the time before its first database change.
	const again =
		last?.status === "failed" && last.toVersion === version && last.fromVersion === APP_VERSION;
	const id = again ? last.id : crypto.randomUUID();
	try {
		if (again) await db.update(updates).set(run).where(eq(updates.id, id));
		else
			await db.insert(updates).values({
				id,
				fromVersion: APP_VERSION,
				toVersion: version,
				startedAt: now,
				...run,
			});
	} catch (error) {
		// Another click got there first: the database allows one running update.
		if ((await lastUpdate(db))?.status === "running") return "already_running";
		throw error;
	}
	await audit(db, userId, "system.update_start", version, { from: APP_VERSION, to: version });
	try {
		await send(env, { id, runToken: run.runToken });
	} catch (error) {
		await fail(db, { ...run, id, toVersion: version }, "The job queue didn't take the update.");
		throw error;
	}
	return null;
}

async function fail(
	db: Db,
	row: Pick<Row, "id" | "runToken" | "step" | "toVersion" | "startedBy">,
	message: string,
) {
	const [ended] = await db
		.update(updates)
		.set({ status: "failed", message, finishedAt: new Date() })
		.where(and(eq(updates.id, row.id), eq(updates.runToken, row.runToken)))
		.returning({ id: updates.id });
	if (ended)
		await audit(db, row.startedBy, "system.update_failed", row.toVersion, {
			step: row.step,
			message,
		});
}

/** What a step says when it's done: the next step, or to come back later. */
interface Outcome extends Partial<Row> {
	waitFor?: "new version";
}

/** Runs the update's current step, then queues the next one. */
export async function runUpdateStep(env: AppEnv, db: Db, msg: UpdateMessage): Promise<string> {
	const row = msg.updateId
		? await db.select().from(updates).where(eq(updates.id, msg.updateId)).get()
		: undefined;
	if (row?.status !== "running" || row.runToken !== msg.runToken)
		return "An earlier try. Nothing to do.";
	const mine = and(
		eq(updates.id, row.id),
		eq(updates.runToken, row.runToken),
		eq(updates.status, "running"),
	);
	const step = row.step as UpdateStep;
	await db.update(updates).set({ updatedAt: new Date() }).where(mine);

	let outcome: Outcome;
	try {
		outcome = await STEPS[step](env, db, row, msg);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		const temporary =
			!(error instanceof UpdateError) &&
			!(error instanceof CloudflareError && !error.temporary);
		if (temporary && (msg.attempts ?? 1) < MAX_TRIES) {
			await db
				.update(updates)
				// The last step keeps the note of the one before, for the Owner to read.
				.set({
					message:
						step === "confirm" ? row.message : `${reason} Trying again in a moment.`,
				})
				.where(mine);
			throw error;
		}
		await fail(db, row, reason);
		return `Failed at ${step}: ${reason}`;
	}

	const { waitFor, ...saved } = outcome;
	if (waitFor) {
		const checks = (msg.checks ?? 0) + 1;
		if (checks >= CONFIRM_CHECKS) {
			const message = `Cloudflare has version ${row.toVersion}, but it didn't start answering.`;
			await fail(db, row, message);
			return message;
		}
		await send(env, row, checks, CONFIRM_SECONDS);
		return "Waiting for the new version.";
	}

	if (step === "confirm") {
		const [ended] = await db
			.update(updates)
			.set({ status: "done", finishedAt: new Date(), ...saved })
			.where(mine)
			.returning({ id: updates.id });
		if (!ended) return "Already finished.";
		await audit(db, row.startedBy, "system.update_done", row.toVersion, {
			from: row.fromVersion,
			to: row.toVersion,
		});
		// Only takes up space from here on.
		await deleteDownloads(env).catch((error) => console.warn("Old downloads stay", error));
		return `Updated to ${row.toVersion}.`;
	}

	const next = UPDATE_STEPS[UPDATE_STEPS.indexOf(step) + 1];
	const [moved] = await db
		.update(updates)
		.set({ message: null, step: next, ...saved })
		.where(and(mine, eq(updates.step, step)))
		.returning();
	// The queue may deliver a message twice. Only one of them goes on.
	if (!moved) return "Another message did this step.";
	await send(env, moved);
	return `${step}: done.`;
}

const STEPS: Record<
	UpdateStep,
	(env: AppEnv, db: Db, row: Row, msg: UpdateMessage) => Promise<Outcome>
> = {
	async check(env, _db, row, msg) {
		const manifest = await loadManifest(env, row.toVersion, true);
		if (!isOfficial(manifest.sources))
			throw new UpdateError(
				"This academy's code was changed, so an update would overwrite the changes. Update through GitHub.",
			);
		const access = await checkAccess(env, msg.queue ?? "");
		// Says what's missing now, before anything is changed.
		planBindings(env, manifest, access.live.bindings);
		return {
			accountId: access.accountId,
			workerName: access.workerName,
			fromVersionId: access.live.id,
			toVersionId: null,
		};
	},

	async download(env, _db, row) {
		const manifest = await loadManifest(env, row.toVersion);
		await downloadFile(env, row.toVersion, manifest.worker);
		await downloadFile(env, row.toVersion, manifest.assets);
		return {};
	},

	async upload(env, _db, row, msg) {
		const manifest = await loadManifest(env, row.toVersion);
		// Again, for the settings of the version that's live right now.
		const access = await checkAccess(env, msg.queue ?? "");
		const jwt = await sendAssets(env, access, manifest);
		const version = await sendWorker(env, access, manifest, jwt);
		return { fromVersionId: access.live.id, toVersionId: version };
	},

	async database(env, db, row) {
		const manifest = await loadManifest(env, row.toVersion);
		await migrate(env, manifest, async () => {
			// Keeps the first try's time, when that try already changed something.
			if (row.restoreAt && (await migratedSince(env, row.restoreAt))) return;
			await db.update(updates).set({ restoreAt: new Date() }).where(eq(updates.id, row.id));
		});
		return {};
	},

	async switch(env, _db, row) {
		const [account, worker, version] = [row.accountId!, row.workerName!, row.toVersionId!];
		const live = await liveVersionId(env, account, worker);
		if (live === version) return {};
		// A setting, a secret or the code changed meanwhile. The new version has the old ones, so
		// it's made again.
		if (live !== row.fromVersionId) return { step: "check" };
		await deployVersion(env, account, worker, version, `Update to ${row.toVersion}`);
		return {};
	},

	/** The new version is live already, so trouble here is a note, not a failure. */
	async schedule(env, _db, row, msg) {
		const manifest = await loadManifest(env, row.toVersion);
		const [account, worker] = [row.accountId!, row.workerName!];
		const notes: string[] = [];
		const attempt = async (what: string, run: () => Promise<unknown>) => {
			try {
				await run();
			} catch (error) {
				const temporary = !(error instanceof CloudflareError) || error.temporary;
				if (temporary && (msg.attempts ?? 1) < MAX_TRIES) throw error;
				notes.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
			}
		};
		await attempt("The hourly schedule wasn't checked", () =>
			setCrons(env, account, worker, manifest.crons),
		);
		await attempt("The job queue's settings weren't checked", () =>
			setConsumer(env, account, worker, msg.queue ?? "", manifest.consumer),
		);
		return { message: notes.join(" ") || null };
	},

	async confirm(env, _db, row) {
		if (APP_VERSION !== row.toVersion) return { waitFor: "new version" };
		// The new version reached its database and files with the settings it was given.
		await env.FILES.head("__academy_probe");
		return {};
	},
};

/** Bindings that Cloudflare makes from their name alone. The others need something created first. */
const EASY_BINDINGS = ["ai", "browser", "images", "send_email", "version_metadata"];
const TEXT = ["plain_text", "secret_text"];

/**
 * The new version's bindings: every one the live version has, copied by Cloudflare, so a variable or
 * secret is never read or changed here. Plus what the release adds.
 */
export function planBindings(
	env: AppEnv,
	manifest: ReleaseManifest,
	live: Binding[],
	versionId?: string,
): Binding[] {
	const byName = new Map(live.map((b) => [b.name, b]));
	const same = (a: string, b: string) => a === b || (TEXT.includes(a) && TEXT.includes(b));
	const missing = manifest.bindings.filter((b) => {
		const found = byName.get(b.name);
		return found
			? !same(found.type, b.type)
			: ![...EASY_BINDINGS, "plain_text"].includes(b.type);
	});
	if (missing.length)
		throw new UpdateError(
			`This release needs ${missing.map((b) => `${b.name} (${b.type.replaceAll("_", " ")})`).join(", ")}, which this Worker doesn't have. Nothing was changed. Update through GitHub this time, which creates it.`,
		);
	const added = manifest.bindings.filter((b) => !byName.has(b.name));
	// What a build from the academy's own repo has built in.
	const own = { R2_BUCKET_NAME: bucketName(env), GITHUB_REPO: githubRepo(env) };
	for (const [name, text] of Object.entries(own))
		if (text && !byName.has(name)) added.push({ name, type: "plain_text", text });
	return [
		// Static files belong to a version, so there's nothing to copy.
		...live.map((b) =>
			b.type === "assets" ? b : { type: "inherit", name: b.name, version_id: versionId },
		),
		...added,
	];
}

/** Sends the static files that Cloudflare doesn't have yet. Returns the key for the new version. */
async function sendAssets(
	env: AppEnv,
	{ accountId, workerName }: Access,
	manifest: ReleaseManifest,
): Promise<string> {
	const { list } = manifest.assets;
	const session = await startAssetUpload(env, accountId, workerName, list);
	if (!session.buckets?.length) return session.jwt;
	const file = await openFile(env, manifest.version, manifest.assets);
	const data = await file.arrayBuffer();
	const byHash = new Map(list.map((asset) => [asset.hash, asset]));
	let done: string | undefined;
	for (const bucket of session.buckets) {
		const form = new FormData();
		for (const hash of bucket) {
			const asset = byHash.get(hash);
			if (!asset)
				throw new UpdateError("Cloudflare asked for a file that isn't in the release.");
			const content = data.slice(asset.offset, asset.offset + asset.length);
			form.append(hash, new File([content], hash, { type: asset.type }));
		}
		done = (await uploadAssets(env, accountId, session.jwt, form))?.jwt ?? done;
	}
	if (!done) throw new Error("Cloudflare didn't confirm the static files.");
	return done;
}

/** Uploads the Worker as a new version with the live version's settings. Returns its ID. */
async function sendWorker(
	env: AppEnv,
	{ accountId, workerId, live }: Access,
	manifest: ReleaseManifest,
	assetsJwt: string,
): Promise<string> {
	const { worker, version } = manifest;
	const modules = await openFile(env, version, worker);
	const settings = {
		main_module: worker.mainModule,
		compatibility_date: worker.compatibilityDate,
		compatibility_flags: worker.compatibilityFlags,
		bindings: planBindings(env, manifest, live.bindings, live.id),
		assets: { jwt: assetsJwt, config: manifest.assets.config },
		limits: live.limits,
		placement: live.placement,
		cache_options: live.cache_options,
		annotations: { "workers/message": `Update to ${version}`, "workers/tag": `v${version}` },
	};
	// The modules are megabytes of JSON already, so they're passed on without being read.
	const encoder = new TextEncoder();
	const head = encoder.encode(`${JSON.stringify(settings).slice(0, -1)},"modules":`);
	const tail = encoder.encode("}");
	const body = new FixedLengthStream(head.length + modules.size + tail.length);
	const write = async () => {
		const start = body.writable.getWriter();
		await start.write(head);
		start.releaseLock();
		await modules.body.pipeTo(body.writable, { preventClose: true });
		const end = body.writable.getWriter();
		await end.write(tail);
		await end.close();
	};
	const [created] = await Promise.all([
		createVersion(env, accountId, workerId, body.readable),
		// When Cloudflare refuses the upload, its answer says more than the broken connection.
		write().catch(() => {}),
	]);
	return created.id;
}

/** Whether a migration ran at or after `time`. */
async function migratedSince(env: AppEnv, time: Date): Promise<boolean> {
	const row = await env.DB.prepare(
		"SELECT COUNT(*) AS n FROM d1_migrations WHERE applied_at >= datetime(?1, 'unixepoch')",
	)
		.bind(Math.floor(time.getTime() / 1000))
		.first<{ n: number }>();
	return Boolean(row?.n);
}

/**
 * Runs the migrations this database doesn't have, the way `wrangler d1 migrations apply` does and
 * with the same table. Each one is a transaction together with its row in that table, so it's
 * either in completely or not at all.
 */
export async function migrate(
	env: Pick<AppEnv, "DB">,
	manifest: Pick<ReleaseManifest, "migrations">,
	beforeFirst?: () => Promise<void>,
): Promise<string[]> {
	await env.DB.prepare(
		`CREATE TABLE IF NOT EXISTS d1_migrations(
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
	)`,
	).run();
	const applied = async () => {
		const { results } = await env.DB.prepare("SELECT name FROM d1_migrations").all<{
			name: string;
		}>();
		return new Set(results.map((r) => r.name));
	};
	const before = await applied();
	const missing = manifest.migrations.filter((m) => !before.has(m.name));
	if (missing.length) await beforeFirst?.();
	for (const { name, statements } of missing) {
		try {
			await env.DB.batch([
				...statements.map((sql) => env.DB.prepare(sql)),
				env.DB.prepare("INSERT INTO d1_migrations (name) VALUES (?1)").bind(name),
			]);
		} catch (error) {
			// The same message, delivered twice, may have run it a moment ago.
			if ((await applied()).has(name)) continue;
			const reason = error instanceof Error ? error.message : String(error);
			if (/network|timeout|timed out|overloaded|internal error|reset/i.test(reason))
				throw new Error(`The database didn't answer: ${reason}`);
			throw new UpdateError(
				`The database change ${name} failed and was undone: ${reason}. The academy still runs the old version.`,
			);
		}
	}
	return missing.map((m) => m.name);
}

/** Checks the token on the job queue, the only place that knows which Worker this is. */
export async function queueTokenCheck(env: AppEnv, db: Db, userId: string): Promise<void> {
	await setSetting(
		db,
		"update.token",
		{ checking: Date.now(), checkedAt: null, error: null, worker: null },
		userId,
	);
	await env.JOBS.send({
		kind: "update-check",
		runId: crypto.randomUUID(),
		queuedAt: Date.now(),
	});
}

export async function runTokenCheck(env: AppEnv, db: Db, msg: UpdateMessage): Promise<string> {
	let error: string | null = null;
	let worker: string | null = null;
	try {
		worker = (await checkAccess(env, msg.queue ?? "")).workerName;
	} catch (e) {
		error = e instanceof Error ? e.message : String(e);
	}
	await setSetting(db, "update.token", { checking: null, checkedAt: Date.now(), error, worker });
	return error ?? `The token can update ${worker}.`;
}

export interface TokenStatus {
	set: boolean;
	checking: boolean;
	checkedAt: number | null;
	error: string | null;
	worker: string | null;
}

export async function getTokenStatus(env: AppEnv, db: Db): Promise<TokenStatus> {
	const saved = await getSetting(db, "update.token");
	const set = Boolean(env.CLOUDFLARE_API_TOKEN?.trim());
	return {
		set,
		// A check takes seconds. One that never came back doesn't keep the button waiting.
		checking: set && saved.checking !== null && Date.now() - saved.checking < 60_000,
		checkedAt: set ? saved.checkedAt : null,
		error: set ? saved.error : null,
		worker: set ? saved.worker : null,
	};
}
