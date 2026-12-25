/**
 * "Delete my account": removes the person and everything kept about them. Rows that point at the
 * user cascade (sessions, progress, exam attempts, certificates, audience membership, personal
 * pre-call links). This also removes what doesn't cascade: tutor questions, their events, sign-in
 * codes, pending team invites, the email log, rate-limit counters and the certificate files in R2.
 *
 * The audit log keeps its entries (the email in them is masked) so the team's actions stay
 * accountable.
 */
import { eq, inArray, or } from "drizzle-orm";
import {
	certificates,
	emailSends,
	events,
	loginCodes,
	rateLimits,
	teamInvites,
	tutorQuestions,
	users,
} from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { previewKeyFor } from "./certificates";

export async function deleteAccount(
	env: AppEnv,
	db: Db,
	user: { id: string; email: string },
): Promise<void> {
	const certs = await db
		.select({ imageKey: certificates.imageKey, pdfKey: certificates.pdfKey })
		.from(certificates)
		.where(eq(certificates.userId, user.id))
		.all();
	const files = certs
		.flatMap((c) => [c.imageKey, c.pdfKey, c.imageKey ? previewKeyFor(c.imageKey) : null])
		.filter((k): k is string => Boolean(k));
	const email = user.email.toLowerCase();
	// One batch: all of it goes, or none of it does.
	await db.batch([
		db.delete(tutorQuestions).where(eq(tutorQuestions.userId, user.id)),
		db.delete(events).where(eq(events.userId, user.id)),
		db
			.delete(emailSends)
			.where(or(eq(emailSends.userId, user.id), eq(emailSends.email, email))),
		db.delete(loginCodes).where(eq(loginCodes.email, email)),
		db.delete(teamInvites).where(eq(teamInvites.email, email)),
		db
			.delete(rateLimits)
			.where(
				inArray(rateLimits.key, [
					`code:email:${email}`,
					`code:undelivered:${email}`,
					`handoff:user:${user.id}`,
				]),
			),
		db.delete(users).where(eq(users.id, user.id)),
	]);
	// The rows are gone; the files follow. R2 deletes up to 1,000 keys a call.
	for (let i = 0; i < files.length; i += 1000) await env.FILES.delete(files.slice(i, i + 1000));
}
