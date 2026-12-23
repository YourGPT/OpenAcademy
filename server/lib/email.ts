import { WorkerMailer } from "worker-mailer";
import { isLocale, type Locale, translate } from "../../locales";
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
				});
			} else if (via === "smtp") {
				await WorkerMailer.send(parseSmtpUrl(env.SMTP_URL!), {
					from: env.EMAIL_FROM,
					to: message.to,
					reply: message.replyTo || undefined,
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

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The code goes in the subject, spaced "482 913", so it shows in the notification. */
export function codeEmail(opts: {
	locale: string;
	academy: string;
	code: string;
	test?: boolean;
}): Pick<OutgoingEmail, "subject" | "text" | "html"> {
	const locale: Locale = isLocale(opts.locale) ? opts.locale : "en";
	const spaced = `${opts.code.slice(0, 3)} ${opts.code.slice(3)}`;
	const vars = { academy: opts.academy, code: spaced };
	const subject = translate(locale, opts.test ? "email.testSubject" : "email.subject", vars);
	const intro = translate(locale, opts.test ? "email.testIntro" : "email.intro", vars);
	const validity = translate(locale, "email.validity", vars);
	const dir = locale === "he" ? "rtl" : "ltr";
	const text = `${intro}\n\n${spaced}\n\n${validity}\n`;
	const html = `<!doctype html><html lang="${locale}" dir="${dir}"><body style="margin:0;background:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#09090B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:12px;padding:28px">
<tr><td style="font-size:15px;font-weight:600;padding-bottom:20px">${escapeHtml(opts.academy)}</td></tr>
<tr><td style="font-size:14px;line-height:1.55;color:#3F3F46;padding-bottom:12px">${escapeHtml(intro)}</td></tr>
<tr><td style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:600;letter-spacing:4px;padding:8px 0 16px" dir="ltr">${spaced}</td></tr>
<tr><td style="font-size:13px;line-height:1.55;color:#71717A">${escapeHtml(validity)}</td></tr>
</table></td></tr></table></body></html>`;
	return { subject, text, html };
}

/** A short notice: a few paragraphs and an optional button. */
export function noticeEmail(opts: {
	locale: string;
	academy: string;
	subject: string;
	lines: string[];
	button?: { label: string; url: string };
}): Pick<OutgoingEmail, "subject" | "text" | "html"> {
	const dir = opts.locale === "he" ? "rtl" : "ltr";
	const text = `${opts.lines.join("\n\n")}${opts.button ? `\n\n${opts.button.label}: ${opts.button.url}` : ""}\n`;
	const rows = opts.lines
		.map(
			(l) =>
				`<tr><td style="font-size:14px;line-height:1.55;color:#3F3F46;padding-bottom:12px">${escapeHtml(l)}</td></tr>`,
		)
		.join("");
	const button = opts.button
		? `<tr><td style="padding-top:8px"><a href="${escapeHtml(opts.button.url)}" style="display:inline-block;background:#18181B;color:#FAFAFA;text-decoration:none;font-size:14px;font-weight:600;padding:10px 16px;border-radius:8px">${escapeHtml(opts.button.label)}</a></td></tr>`
		: "";
	const html = `<!doctype html><html lang="${opts.locale}" dir="${dir}"><body style="margin:0;background:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#09090B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:12px;padding:28px">
<tr><td style="font-size:15px;font-weight:600;padding-bottom:20px">${escapeHtml(opts.academy)}</td></tr>
${rows}${button}
</table></td></tr></table></body></html>`;
	return { subject: opts.subject, text, html };
}

export function maskEmail(email: string): string {
	const [user, domain] = email.split("@");
	if (!domain) return "***";
	return `${user.slice(0, 1)}***@${domain}`;
}
