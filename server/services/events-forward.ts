/**
 * Learner events, sent on to a webhook every hour with the learner's email, so an admin can start
 * their own flows in n8n, Zapier or Make. Only the events listed in TRACKED_EVENTS go out. Each
 * person carries `canEmail`, so tools can respect who opted in to course emails.
 */
import type { Db } from "../db";
import { APP_VERSION, type AppEnv, siteOrigin } from "../env";
import { hmacHex } from "../lib/crypto";
import { getSetting, setSetting } from "../lib/settings";
import { TRACKED_EVENTS } from "./analytics";
import { validDestinationUrl } from "./audiences";

const BATCH = 500;

export async function forwardEvents(env: AppEnv, db: Db): Promise<string> {
	const conf = await getSetting(db, "events.webhook");
	const url = validDestinationUrl(conf.url);
	if (!conf.enabled || !url) return "Sending events is off.";
	const types = Object.keys(TRACKED_EVENTS);
	const rows =
		(
			await db.$client
				.prepare(
					`SELECT e.id, e.type, e.created_at, e.locale, e.data, u.email, u.name, u.news_opt_in, c.slug AS course, l.slug AS lesson
					 FROM events e JOIN users u ON u.id = e.user_id AND u.role IS NULL
					 LEFT JOIN courses c ON c.id = e.course_id LEFT JOIN lessons l ON l.id = e.lesson_id
					 WHERE e.created_at > ?1 AND e.type IN (${types.map(() => "?").join(",")})
					 ORDER BY e.created_at LIMIT ${BATCH}`,
				)
				.bind(conf.cursor, ...types)
				.all<{
					id: string;
					type: string;
					created_at: number;
					locale: string | null;
					data: string | null;
					email: string;
					name: string | null;
					news_opt_in: number;
					course: string | null;
					lesson: string | null;
				}>()
		).results ?? [];
	if (!rows.length) return "No new events.";
	const academy = await getSetting(db, "academy");
	const body = JSON.stringify({
		event: "events",
		sentAt: new Date().toISOString(),
		academy: { name: academy.name, url: siteOrigin(env) },
		events: rows.map((r) => ({
			id: r.id,
			type: r.type,
			at: new Date(r.created_at).toISOString(),
			email: r.email,
			name: r.name,
			canEmail: !!r.news_opt_in,
			language: r.locale,
			course: r.course,
			lesson: r.lesson,
			data: r.data ? JSON.parse(r.data) : null,
		})),
	});
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"user-agent": `YourGPT-Academy/${APP_VERSION}`,
		"x-academy-event": "events",
	};
	if (conf.secret) headers["x-academy-signature"] = `sha256=${await hmacHex(conf.secret, body)}`;
	const res = await fetch(url, {
		method: "POST",
		headers,
		body,
		signal: AbortSignal.timeout(15_000),
	});
	await res.body?.cancel().catch(() => undefined);
	if (!res.ok) throw new Error(`The events webhook answered ${res.status}`);
	await setSetting(db, "events.webhook", { ...conf, cursor: rows[rows.length - 1].created_at });
	return `Sent ${rows.length} events.`;
}
