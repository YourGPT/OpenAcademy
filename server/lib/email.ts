import { WorkerMailer } from "worker-mailer";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { getSetting, setSetting } from "./settings";

export type EmailVia = "email-sending" | "smtp" | "log";

export interface OutgoingEmail {
	to: string;
	subject: string;
	text: string;
	html: string;
	replyTo?: string;
	/** Only headers Email Sending allows, such as List-Unsubscribe. */
	headers?: Record<string, string>;
}

export interface SendResult {
	via: EmailVia;
	/** Why the earlier senders were skipped or failed, if any. */
	errors: string[];
}

/** Which senders are configured, in the order they're tried. */
export function emailSenders(env: AppEnv): EmailVia[] {
	const senders: EmailVia[] = [];
	if (env.EMAIL && env.EMAIL_FROM) senders.push("email-sending");
	if (env.SMTP_URL) senders.push("smtp");
	senders.push("log");
	return senders;
}

function parseSmtpUrl(value: string) {
	const url = new URL(value);
	const secure = url.protocol === "smtps:";
	if (!secure && url.protocol !== "smtp:")
		throw new Error("SMTP_URL must start with smtp:// or smtps://");
	return {
		host: url.hostname,
		port: Number(url.port || (secure ? 465 : 587)),
		secure,
		startTls: !secure,
		credentials: url.username
			? {
					username: decodeURIComponent(url.username),
					password: decodeURIComponent(url.password),
				}
			: undefined,
		authType: ["plain", "login"] as ("plain" | "login")[],
	};
}

function describe(error: unknown): string {
	if (error && typeof error === "object") {
		const code = "code" in error ? String((error as { code: unknown }).code) : "";
		const message = "message" in error ? String((error as { message: unknown }).message) : "";
		return [code, message].filter(Boolean).join(": ") || "Unknown error";
	}
	return String(error);
}

/**
 * Sends through Cloudflare Email Sending, else SMTP_URL. When neither can send, `logLine` is
 * written to the Worker's logs instead (that's how the admin gets a code before email works).
 */
export async function sendEmail(
	env: AppEnv,
	db: Db | null,
	message: OutgoingEmail,
	logLine: string,
): Promise<SendResult> {
	const errors: string[] = [];
	for (const via of emailSenders(env)) {
		try {
			if (via === "email-sending") {
				await env.EMAIL.send({
					to: message.to,
					from: env.EMAIL_FROM,
					subject: message.subject,
					text: message.text,
					html: message.html,
					replyTo: message.replyTo || undefined,
					headers: message.headers,
				});
			} else if (via === "smtp") {
				await WorkerMailer.send(parseSmtpUrl(env.SMTP_URL!), {
					from: env.EMAIL_FROM,
					to: message.to,
					reply: message.replyTo || undefined,
					headers: message.headers,
					subject: message.subject,
					text: message.text,
					html: message.html,
				});
			} else {
				console.log(logLine);
			}
			if (db) await recordStatus(db, via, errors);
			return { via, errors };
		} catch (error) {
			errors.push(`${via}: ${describe(error)}`);
		}
	}
	// Unreachable: "log" never throws.
	return { via: "log", errors };
}

async function recordStatus(db: Db, via: EmailVia, errors: string[]) {
	try {
		const prev = await getSetting(db, "email.status");
		const now = Date.now();
		await setSetting(db, "email.status", {
			via,
			lastSentAt: via === "log" ? prev.lastSentAt : now,
			lastError: errors.length
				? errors.join(" · ").slice(0, 500)
				: via === "log"
					? prev.lastError
					: null,
			lastErrorAt: errors.length ? now : via === "log" ? prev.lastErrorAt : null,
		});
	} catch (error) {
		console.warn("Couldn't record email status", error);
	}
}

export function maskEmail(email: string): string {
	const [user, domain] = email.split("@");
	if (!domain) return "***";
	return `${user.slice(0, 1)}***@${domain}`;
}
