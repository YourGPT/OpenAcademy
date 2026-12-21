import {
	createExecutionContext,
	createMessageBatch,
	createScheduledController,
	getQueueResult,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { JOB_KINDS, type JobMessage, queue, scheduled } from "../server/jobs";

describe("background jobs", () => {
	it("the hourly cron queues one run per job", async () => {
		const ctx = createExecutionContext();
		await scheduled(createScheduledController({ cron: "0 * * * *" }), env, ctx);
		const rows = await env.DB.prepare("SELECT kind, status FROM job_runs ORDER BY kind").all();
		expect(rows.results.map((r) => r.kind)).toEqual([...JOB_KINDS].sort());
		expect(new Set(rows.results.map((r) => r.status))).toEqual(new Set(["queued"]));
	});

	it("the queue runs each job and records the result", async () => {
		const now = Date.now();
		await env.DB.prepare(
			"INSERT INTO login_codes (id, email, code_hash, purpose, attempts, news_opt_in, locale, created_at, expires_at) VALUES ('old', 'x@y.test', 'h', 'signin', 0, 0, 'en', ?1, ?1)",
		)
			.bind(now - 3 * 24 * 60 * 60 * 1000)
			.run();
		const messages = JOB_KINDS.map((kind, i) => ({
			id: `m${i}`,
			timestamp: new Date(),
			attempts: 1,
			body: { kind, runId: `run-${kind}`, queuedAt: now } satisfies JobMessage,
		}));
		const batch = createMessageBatch("yourgpt-academy-jobs", messages);
		const ctx = createExecutionContext();
		await queue(batch, env);
		const result = await getQueueResult(batch, ctx);
		expect(result.retryMessages).toEqual([]);
		expect(result.explicitAcks.sort()).toEqual(messages.map((m) => m.id).sort());

		const runs = await env.DB.prepare(
			"SELECT kind, status, detail FROM job_runs WHERE id LIKE 'run-%' ORDER BY kind",
		).all<{
			kind: string;
			status: string;
			detail: string;
		}>();
		expect(runs.results).toHaveLength(JOB_KINDS.length);
		for (const run of runs.results)
			expect(run.status, `${run.kind}: ${run.detail}`).toBe("done");
		const left = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM login_codes WHERE id = 'old'",
		).first<{ n: number }>();
		expect(left?.n).toBe(0);
	});
});
