/**
 * Audiences: rule-based lists of learners, sent every hour to a webhook, n8n, Zapier or Make, or
 * exported as CSV. Everyone who matches is in the audience; only learners who opted in to course
 * emails are sent to tools ("Can email").
 *
 * The hourly cron queues one message per audience, and each message makes one signed POST. A send
 * that fails throws, so the queue retries it (3 times, then the dead-letter queue).
 */
import { and, eq, inArray } from "drizzle-orm";
import { audienceMembers, audienceSends, audiences } from "../../db/schema";
import type { Db } from "../db";
import { APP_VERSION, type AppEnv, siteOrigin } from "../env";
import { hmacHex, randomToken } from "../lib/crypto";
import { getSetting } from "../lib/settings";
import { type LearnerFacts, learnerFacts } from "./learners";

export type Audience = typeof audiences.$inferSelect;

export const DESTINATIONS = ["webhook", "n8n", "zapier", "make", "csv"] as const;
export type Destination = (typeof DESTINATIONS)[number];

export type Rule =
	| { type: "progress"; courseId: string | null; min: number; max: number }
	| { type: "lastWatched"; op: "more" | "less"; days: number }
	| { type: "finished"; courseId: string | null; op: "any" | "more" | "less"; days: number }
	| { type: "exam"; courseId: string | null; passed: boolean }
	| { type: "certificate"; courseId: string | null }
	| { type: "source"; value: "website" | "call" | "invite" | "link" }
	| { type: "videos"; op: "atLeast" | "atMost"; n: number }
	| { type: "minutes"; op: "atLeast" | "atMost"; n: number }
	| { type: "signedUp"; op: "more" | "less"; days: number }
	| { type: "language"; value: string }
	| { type: "canEmail" };

export const RULE_TYPES = [
	"progress",
	"lastWatched",
	"finished",
	"exam",
	"certificate",
	"source",
	"videos",
	"minutes",
	"signedUp",
	"language",
	"canEmail",
] as const;

const num = (v: unknown, min: number, max: number, d: number) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
};
const course = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 64) : null);

/** Keeps only well-formed rules (at most 12). */
export function normalizeRules(input: unknown): Rule[] {
	const list = Array.isArray(input) ? input : [];
	const out: Rule[] = [];
	for (const raw of list.slice(0, 12)) {
		const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
		switch (r.type) {
			case "progress": {
				const min = num(r.min, 0, 100, 0);
				out.push({
					type: "progress",
					courseId: course(r.courseId),
					min,
					max: Math.max(min, num(r.max, 0, 100, 100)),
				});
				break;
			}
			case "lastWatched":
			case "signedUp":
				out.push({
					type: r.type,
					op: r.op === "less" ? "less" : "more",
					days: num(r.days, 0, 3650, 7),
				});
				break;
			case "finished":
				out.push({
					type: "finished",
					courseId: course(r.courseId),
					op: r.op === "more" || r.op === "less" ? r.op : "any",
					days: num(r.days, 0, 3650, 2),
				});
				break;
			case "exam":
				out.push({
					type: "exam",
					courseId: course(r.courseId),
					passed: r.passed !== false,
				});
				break;
			case "certificate":
				out.push({ type: "certificate", courseId: course(r.courseId) });
				break;
			case "source":
				out.push({
					type: "source",
					value:
						r.value === "call" || r.value === "invite" || r.value === "link"
							? r.value
							: "website",
				});
				break;
			case "videos":
			case "minutes":
				out.push({
					type: r.type,
					op: r.op === "atMost" ? "atMost" : "atLeast",
					n: num(r.n, 0, 100_000, 1),
				});
				break;
			case "language":
				if (typeof r.value === "string" && /^[a-z]{2,3}$/.test(r.value))
					out.push({ type: "language", value: r.value });
				break;
			case "canEmail":
				out.push({ type: "canEmail" });
				break;
		}
	}
	return out;
}

export function rulesOf(a: Pick<Audience, "rules">): Rule[] {
	const r = a.rules as { rules?: unknown } | null;
	return normalizeRules(r?.rules);
}

const DAY = 86_400_000;

function matchRule(f: LearnerFacts, r: Rule, now: number): boolean {
	const courses = (id: string | null) =>
		id ? (f.courses[id] ? [f.courses[id]] : []) : Object.values(f.courses);
	switch (r.type) {
		case "progress":
			return courses(r.courseId).some(
				(c) => c.pct >= r.min && c.pct <= r.max && (c.done > 0 || c.watchedSec > 0),
			);
		case "lastWatched":
			if (!f.lastWatchedAt) return false;
			return r.op === "more"
				? f.lastWatchedAt < now - r.days * DAY
				: f.lastWatchedAt >= now - r.days * DAY;
		case "finished":
			return courses(r.courseId).some((c) => {
				if (!c.finishedAt) return false;
				if (r.op === "more") return c.finishedAt < now - r.days * DAY;
				if (r.op === "less") return c.finishedAt >= now - r.days * DAY;
				return true;
			});
		case "exam": {
			const passed = r.courseId ? f.passed.includes(r.courseId) : f.passed.length > 0;
			return r.passed ? passed : !passed;
		}
		case "certificate":
			return r.courseId
				? f.certificates.some((c) => c.courseId === r.courseId)
				: f.certificates.length > 0;
		case "source":
			return f.source === r.value;
		case "videos":
			return r.op === "atLeast" ? f.videosWatched >= r.n : f.videosWatched <= r.n;
		case "minutes":
			return r.op === "atLeast" ? f.minutesWatched >= r.n : f.minutesWatched <= r.n;
		case "signedUp":
			return r.op === "more"
				? f.createdAt < now - r.days * DAY
				: f.createdAt >= now - r.days * DAY;
		case "language":
			return f.watchLocale === r.value;
		case "canEmail":
			return f.newsOptIn;
	}
}

/** Learners who match every rule. No rules means every learner. */
export function matches(facts: LearnerFacts[], rules: Rule[], now = Date.now()): LearnerFacts[] {
	return facts.filter((f) => rules.every((r) => matchRule(f, r, now)));
}

export async function members(db: Db, audience: Pick<Audience, "rules">, facts?: LearnerFacts[]) {
	const all = facts ?? (await learnerFacts(db));
	const people = matches(all, rulesOf(audience));
	return { people, emailable: people.filter((p) => p.newsOptIn) };
}

/** Webhook URLs must be https (http://localhost too, in development and tests). */
export function validDestinationUrl(input: unknown): string | null {
	if (typeof input !== "string" || input.length > 2000) return null;
	try {
		const url = new URL(input.trim());
		const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.protocol === "https:" || (url.protocol === "http:" && local && import.meta.env.DEV))
			return url.toString();
	} catch {}
	return null;
}

export const newSigningSecret = () => `whsec_${randomToken()}`;

/** The JSON a tool gets for one person. */
export function personPayload(
	f: LearnerFacts,
	titles: Map<string, { title: string; slug: string }>,
) {
	return {
		email: f.email,
		name: f.name,
		language: f.watchLocale,
		source: f.source,
		signedUpAt: new Date(f.createdAt).toISOString(),
		lastActiveAt: f.lastActiveAt ? new Date(f.lastActiveAt).toISOString() : null,
		minutesWatched: f.minutesWatched,
		courses: Object.entries(f.courses).map(([id, c]) => ({
			title: titles.get(id)?.title ?? null,
			slug: titles.get(id)?.slug ?? null,
			progress: c.pct,
			finished: !!c.finishedAt,
		})),
		certified: f.certificates.map((c) => titles.get(c.courseId)?.slug ?? c.courseId),
	};
}

export const PAGE_SIZE = 1000;

export interface SendResult {
	ok: boolean;
	count: number;
	added: number;
	removed: number;
	status: number | null;
	error: string | null;
}

/**
 * Sends one audience: who's in it now (opted-in only), who joined and who left since the last
 * successful send. Throws when the destination doesn't answer 2xx, so the queue retries.
 */
export async function sendAudience(
	env: AppEnv,
	db: Db,
	audienceId: string,
	attempt = 1,
): Promise<SendResult> {
	const audience = await db.select().from(audiences).where(eq(audiences.id, audienceId)).get();
	if (!audience)
		return { ok: true, count: 0, added: 0, removed: 0, status: null, error: "deleted" };
	const url = validDestinationUrl(audience.destinationUrl);
	if (!audience.enabled || audience.destination === "csv" || !url) {
		return { ok: true, count: 0, added: 0, removed: 0, status: null, error: "not connected" };
	}
	const facts = await learnerFacts(db);
	const { people, emailable } = await members(db, audience, facts);
	const before = await db
		.select({ userId: audienceMembers.userId })
		.from(audienceMembers)
		.where(eq(audienceMembers.audienceId, audience.id))
		.all();
	const beforeIds = new Set(before.map((b) => b.userId));
	const nowIds = new Set(emailable.map((p) => p.id));
	const byId = new Map(facts.map((f) => [f.id, f]));
	const added = emailable.filter((p) => !beforeIds.has(p.id));
	const removedIds = [...beforeIds].filter((id) => !nowIds.has(id));

	const titles = new Map(
		(
			await db.$client
				.prepare(
					`SELECT c.id, c.slug, COALESCE((SELECT t.title FROM course_translations t WHERE t.course_id = c.id AND t.locale = c.original_locale), c.slug) AS title FROM courses c`,
				)
				.all<{ id: string; slug: string; title: string }>()
		).results?.map((c) => [c.id, { title: c.title, slug: c.slug }]) ?? [],
	);
	const academy = await getSetting(db, "academy");
	const [send] = await db
		.insert(audienceSends)
		.values({
			audienceId: audience.id,
			status: "queued",
			count: emailable.length,
			added: added.length,
			removed: removedIds.length,
			attempts: attempt,
		})
		.returning();
	const pages = Math.max(1, Math.ceil(emailable.length / PAGE_SIZE));
	let status: number | null = null;
	try {
		for (let page = 0; page < pages; page++) {
			const body = JSON.stringify({
				event: "audience.sync",
				deliveryId: send.id,
				sentAt: new Date().toISOString(),
				academy: { name: academy.name, url: siteOrigin(env) },
				audience: {
					id: audience.id,
					name: audience.name,
					description: audience.description,
				},
				total: people.length,
				count: emailable.length,
				part: page + 1,
				parts: pages,
				people: emailable
					.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
					.map((p) => personPayload(p, titles)),
				added: page === 0 ? added.map((p) => p.email) : [],
				removed:
					page === 0 ? removedIds.map((id) => byId.get(id)?.email).filter(Boolean) : [],
			});
			const headers: Record<string, string> = {
				"content-type": "application/json",
				"user-agent": `YourGPT-Academy/${APP_VERSION}`,
				"x-academy-event": "audience.sync",
				"x-academy-delivery": send.id,
			};
			if (audience.signingSecret)
				headers["x-academy-signature"] =
					`sha256=${await hmacHex(audience.signingSecret, body)}`;
			const res = await fetch(url, {
				method: "POST",
				headers,
				body,
				signal: AbortSignal.timeout(15_000),
			});
			status = res.status;
			await res.body?.cancel().catch(() => undefined);
			if (!res.ok) throw new Error(`The destination answered ${res.status}`);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await db
			.update(audienceSends)
			.set({
				status: "failed",
				error: message.slice(0, 300),
				httpStatus: status,
				finishedAt: new Date(),
			})
			.where(eq(audienceSends.id, send.id));
		await db
			.update(audiences)
			.set({
				lastStatus: `failed: ${message}`.slice(0, 200),
				lastCount: people.length,
				lastEmailable: emailable.length,
			})
			.where(eq(audiences.id, audience.id));
		throw new Error(`Audience "${audience.name}": ${message}`);
	}
	// Sent: remember who was in it.
	if (removedIds.length) {
		for (let i = 0; i < removedIds.length; i += 50) {
			await db
				.delete(audienceMembers)
				.where(
					and(
						eq(audienceMembers.audienceId, audience.id),
						inArray(audienceMembers.userId, removedIds.slice(i, i + 50)),
					),
				);
		}
	}
	for (let i = 0; i < added.length; i += 25) {
		await db
			.insert(audienceMembers)
			.values(added.slice(i, i + 25).map((p) => ({ audienceId: audience.id, userId: p.id })))
			.onConflictDoNothing();
	}
	await db
		.update(audienceSends)
		.set({ status: "sent", httpStatus: status, finishedAt: new Date() })
		.where(eq(audienceSends.id, send.id));
	await db
		.update(audiences)
		.set({
			lastSentAt: new Date(),
			lastStatus: "sent",
			lastCount: people.length,
			lastEmailable: emailable.length,
		})
		.where(eq(audiences.id, audience.id));
	return {
		ok: true,
		count: emailable.length,
		added: added.length,
		removed: removedIds.length,
		status,
		error: null,
	};
}

/** Audiences to send this hour. */
export async function connectedAudiences(db: Db): Promise<Audience[]> {
	const rows = await db.select().from(audiences).where(eq(audiences.enabled, true)).all();
	return rows.filter((a) => a.destination !== "csv" && validDestinationUrl(a.destinationUrl));
}

/** The audiences the design starts with, so an admin has examples to edit. */
export const STARTER_AUDIENCES: { name: string; description: string; rules: Rule[] }[] = [
	{
		name: "Stopped mid-course",
		description: "A nudge back to the chapter they stopped on.",
		rules: [
			{ type: "progress", courseId: null, min: 10, max: 90 },
			{ type: "lastWatched", op: "more", days: 7 },
		],
	},
	{
		name: "Finished, not certified",
		description: "Invite them to take the exam.",
		rules: [
			{ type: "finished", courseId: null, op: "more", days: 2 },
			{ type: "exam", courseId: null, passed: false },
		],
	},
	{
		name: "Certified",
		description: "First to hear about the next course.",
		rules: [{ type: "certificate", courseId: null }],
	},
	{
		name: "Watched before their call",
		description: "Hand to sales with what they watched.",
		rules: [
			{ type: "source", value: "call" },
			{ type: "videos", op: "atLeast", n: 2 },
		],
	},
	{
		name: "Signed up, never watched",
		description: "A welcome with the first video.",
		rules: [
			{ type: "minutes", op: "atMost", n: 0 },
			{ type: "signedUp", op: "more", days: 1 },
		],
	},
];
