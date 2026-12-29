/**
 * Team members: the people with a role. They sign in with an email code like learners. An invite
 * is a row in team_invites; its ID is the token in the emailed sign-in link, valid 7 days. The
 * role is given when that email signs in.
 */

import { and, desc, eq, exists, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { auditLog, courses, teamInvites, users } from "../../db/schema";
import type { Db } from "../db";
import type { AppEnv } from "../env";
import { roleText } from "../lib/email-defaults";
import { canManageRole, ROLE_LABELS, type Role } from "../lib/permissions";
import { audit } from "./accounts";
import { revokeKeysOf } from "./api-keys";
import { teamLocale } from "./email-events";
import { notify } from "./emails";
import { getSiteInfo } from "./site";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITABLE: Role[] = ["admin", "editor", "support", "viewer"];

export type InviteRow = typeof teamInvites.$inferSelect;

export function inviteExpired(invite: Pick<InviteRow, "createdAt">, now = Date.now()): boolean {
	return now - invite.createdAt.getTime() > INVITE_TTL_MS;
}

export interface MemberItem {
	id: string;
	kind: "member" | "invite";
	name: string | null;
	email: string;
	role: Role;
	courseAccess: string[] | null;
	lastActiveAt: number | null;
	invitedAt: number | null;
	expired: boolean;
}

export async function listTeam(db: Db): Promise<MemberItem[]> {
	const [members, invites] = await Promise.all([
		db.select().from(users).where(isNotNull(users.role)).orderBy(users.createdAt).all(),
		db
			.select()
			.from(teamInvites)
			.where(isNull(teamInvites.acceptedAt))
			.orderBy(desc(teamInvites.createdAt))
			.all(),
	]);
	const order: Record<Role, number> = { owner: 0, admin: 1, editor: 2, support: 3, viewer: 4 };
	const memberEmails = new Set(members.map((m) => m.email));
	return [
		...members
			.sort((a, b) => order[a.role!] - order[b.role!])
			.map((m) => ({
				id: m.id,
				kind: "member" as const,
				name: m.name,
				email: m.email,
				role: m.role!,
				courseAccess: m.role === "editor" ? (m.courseAccess ?? null) : null,
				lastActiveAt: (m.lastActiveAt ?? m.lastSignInAt)?.getTime() ?? null,
				invitedAt: null,
				expired: false,
			})),
		...invites
			.filter((i) => !memberEmails.has(i.email))
			.map((i) => ({
				id: i.id,
				kind: "invite" as const,
				name: null,
				email: i.email,
				role: i.role,
				courseAccess: i.role === "editor" ? (i.courseAccess ?? null) : null,
				lastActiveAt: null,
				invitedAt: i.createdAt.getTime(),
				expired: inviteExpired(i),
			})),
	];
}

/** Course IDs that exist, or null for all courses. Only editors are limited. */
export async function cleanCourseAccess(
	db: Db,
	role: Role,
	raw: unknown,
): Promise<string[] | null> {
	if (role !== "editor" || !Array.isArray(raw)) return null;
	const ids = raw.filter((x): x is string => typeof x === "string").slice(0, 200);
	if (!ids.length) return [];
	const rows = await db
		.select({ id: courses.id })
		.from(courses)
		.where(inArray(courses.id, ids))
		.all();
	return rows.map((r) => r.id);
}

export function inviteUrl(origin: string, inviteId: string): string {
	return `${origin}/sign-in?invite=${encodeURIComponent(inviteId)}`;
}

async function sendInviteEmail(
	env: AppEnv,
	db: Db,
	invite: InviteRow,
	opts: { origin: string; inviterName: string },
): Promise<boolean> {
	const locale = await teamLocale(db, await getSiteInfo(db), invite.email);
	const status = await notify(
		env,
		db,
		{
			kind: "team-invite",
			// "Send again" renews createdAt, which makes it a new event.
			key: `team-invite:${invite.id}:${invite.createdAt.getTime()}`,
			to: invite.email,
			locale,
			vars: {
				inviter: opts.inviterName,
				role: roleText(locale, invite.role),
				link: inviteUrl(opts.origin, invite.id),
			},
		},
		{ now: true },
	);
	return status === "sent";
}

export async function inviteMembers(
	env: AppEnv,
	db: Db,
	input: {
		emails: string[];
		role: Role;
		courseAccess: string[] | null;
		actor: { id: string; name: string | null; email: string; role: Role | null };
		origin: string;
	},
): Promise<{
	invited: string[];
	/** Invited, but the email with the link didn't go out. */
	unsent: string[];
	skipped: { email: string; reason: string }[];
}> {
	const invited: string[] = [];
	const unsent: string[] = [];
	const skipped: { email: string; reason: string }[] = [];
	for (const email of input.emails) {
		const existing = await db.select().from(users).where(eq(users.email, email)).get();
		if (existing?.role) {
			skipped.push({ email, reason: "already_member" });
			continue;
		}
		await db
			.delete(teamInvites)
			.where(and(eq(teamInvites.email, email), isNull(teamInvites.acceptedAt)));
		const invite = (await db
			.insert(teamInvites)
			.values({
				email,
				role: input.role,
				courseAccess: input.courseAccess,
				invitedBy: input.actor.id,
			})
			.returning()
			.get())!;
		const sent = await sendInviteEmail(env, db, invite, {
			origin: input.origin,
			inviterName: input.actor.name || input.actor.email,
		});
		await audit(db, input.actor.id, "team.invite", invite.id, {
			text: `invited ${email} as ${ROLE_LABELS[input.role]}`,
		});
		invited.push(email);
		if (!sent) unsent.push(email);
	}
	return { invited, unsent, skipped };
}

/** Returns whether the email went out. */
export async function resendInvite(
	env: AppEnv,
	db: Db,
	invite: InviteRow,
	actor: { id: string; name: string | null; email: string },
	origin: string,
): Promise<boolean> {
	const fresh = (await db
		.update(teamInvites)
		.set({ createdAt: new Date() })
		.where(eq(teamInvites.id, invite.id))
		.returning()
		.get())!;
	const sent = await sendInviteEmail(env, db, fresh, {
		origin,
		inviterName: actor.name || actor.email,
	});
	await audit(db, actor.id, "team.invite_resend", invite.id, {
		text: `sent the invite to ${invite.email} again`,
	});
	return sent;
}

/** A verified sign-in can use the pending invite. An existing session must supply the exact link. */
export async function acceptInvite(
	db: Db,
	user: Pick<typeof users.$inferSelect, "id" | "email" | "role">,
	inviteId?: string,
): Promise<typeof users.$inferSelect | null> {
	if (user.role) return null;
	const pending = and(
		eq(teamInvites.email, user.email),
		isNull(teamInvites.acceptedAt),
		gte(teamInvites.createdAt, new Date(Date.now() - INVITE_TTL_MS)),
		inviteId === undefined ? undefined : eq(teamInvites.id, inviteId),
	);
	const invite = await db
		.select()
		.from(teamInvites)
		.where(pending)
		.orderBy(desc(teamInvites.createdAt))
		.get();
	if (!invite) return null;
	// Recheck the exact invitation and the user's role at the write. In this D1 batch
	// changes() counts the preceding UPDATE, so a stale link can't consume an invite.
	const [[updated]] = await db.batch([
		db
			.update(users)
			.set({
				role: invite.role,
				courseAccess: invite.role === "editor" ? invite.courseAccess : null,
			})
			.where(
				and(
					eq(users.id, user.id),
					eq(users.email, user.email),
					isNull(users.role),
					exists(
						db
							.select({ id: teamInvites.id })
							.from(teamInvites)
							.where(and(eq(teamInvites.id, invite.id), pending)),
					),
				),
			)
			.returning(),
		db
			.update(teamInvites)
			.set({ acceptedAt: new Date() })
			.where(and(eq(teamInvites.id, invite.id), sql`changes() = 1`)),
	]);
	if (!updated) return null;
	await audit(db, user.id, "team.join", user.id, {
		text: `joined the team as ${ROLE_LABELS[invite.role]}`,
	});
	return updated;
}

export type TeamError =
	"not_found" | "forbidden" | "owner_fixed" | "last_owner" | "yourself" | "invalid_role";

/** Changes a member's role or courses. Admins can't touch the Owner; nobody can remove the last Owner. */
export async function updateMember(
	db: Db,
	actor: { id: string; role: Role | null },
	memberId: string,
	patch: { role?: Role | null; courseAccess?: string[] | null },
): Promise<TeamError | null> {
	const member = await db.select().from(users).where(eq(users.id, memberId)).get();
	if (!member?.role) return "not_found";
	if (!canManageRole(actor.role, member.role)) return "forbidden";
	const nextRole = patch.role === undefined ? member.role : patch.role;
	if (member.role === "owner" && nextRole !== "owner") return "owner_fixed";
	if (nextRole === "owner" && member.role !== "owner") return "invalid_role";
	if (nextRole && !canManageRole(actor.role, nextRole)) return "forbidden";
	if (member.id === actor.id && nextRole !== member.role) return "yourself";
	const courseAccess =
		nextRole === "editor"
			? patch.courseAccess !== undefined
				? patch.courseAccess
				: (member.courseAccess ?? null)
			: null;
	// For good: joining the team again later doesn't bring old keys back.
	if (!nextRole) await revokeKeysOf(db, member.id);
	await db.update(users).set({ role: nextRole, courseAccess }).where(eq(users.id, member.id));
	const who = member.name || member.email;
	if (!nextRole) {
		await audit(db, actor.id, "team.remove", member.id, {
			text: `removed ${who} from the team`,
		});
	} else if (nextRole !== member.role) {
		await audit(db, actor.id, "team.role", member.id, {
			text: `made ${who} ${nextRole === "admin" ? "an" : "a"} ${ROLE_LABELS[nextRole]}`,
			role: nextRole,
		});
	} else {
		await audit(db, actor.id, "team.courses", member.id, {
			text: `changed the courses ${who} can edit`,
		});
	}
	return null;
}

/** The Owner hands ownership to another member and becomes an Admin. */
export async function transferOwnership(
	db: Db,
	actor: { id: string; role: Role | null },
	memberId: string,
): Promise<TeamError | null> {
	if (actor.role !== "owner") return "forbidden";
	if (memberId === actor.id) return "yourself";
	const member = await db.select().from(users).where(eq(users.id, memberId)).get();
	if (!member?.role) return "not_found";
	await db
		.update(users)
		.set({ role: "owner", courseAccess: null })
		.where(eq(users.id, member.id));
	await db.update(users).set({ role: "admin" }).where(eq(users.id, actor.id));
	await audit(db, actor.id, "team.owner", member.id, {
		text: `made ${member.name || member.email} the Owner`,
	});
	return null;
}

const ACTION_TEXT: Record<string, string> = {
	"settings.general": "changed the general settings",
	"setup.finished": "finished setup",
	"course.create": "created a course",
	"course.update": "edited a course",
	"course.delete": "deleted a course",
	"course.cover": "changed a course's cover",
	"course.cover_remove": "removed a course's cover",
	"lesson.publish": "changed a video's status",
	"lesson.update": "edited a video",
	"lesson.delete": "deleted a video",
	"languages.update": "changed the languages",
	"translations.update": "edited translations",
	"exam.update": "changed an exam",
	"certificate.revoke": "revoked a certificate",
	"certificate.restore": "restored a certificate",
	"audience.create": "created an audience",
	"audience.send": "sent an audience",
	"share_link.create": "created a share link",
	"share_link.update": "edited a share link",
	"learners.invite": "invited learners",
	"learners.export": "exported learners",
	"system.update_start": "started an update",
	"system.update_done": "updated the academy",
	"system.update_failed": "started an update that failed",
};

export interface ActivityItem {
	id: string;
	who: string;
	what: string;
	at: number;
}

/** What the team did, newest first. `withKeys`: only what was done with an API key. */
export async function teamActivity(
	db: Db,
	limit = 8,
	opts: { withKeys?: boolean } = {},
): Promise<ActivityItem[]> {
	const rows = await db
		.select({ a: auditLog, name: users.name, email: users.email })
		.from(auditLog)
		.leftJoin(users, eq(users.id, auditLog.actorId))
		.where(isNotNull(opts.withKeys ? auditLog.apiKeyId : auditLog.actorId))
		.orderBy(desc(auditLog.createdAt))
		.limit(limit * 3)
		.all();
	const out: ActivityItem[] = [];
	for (const { a, name, email } of rows) {
		const data = (a.data ?? {}) as Record<string, unknown>;
		let what = typeof data.text === "string" ? data.text : ACTION_TEXT[a.action];
		if (a.action === "certificate.revoke" && a.target) what = `revoked certificate ${a.target}`;
		if (!what) continue;
		if (typeof data.apiKey === "string") what += ` with the API key “${data.apiKey}”`;
		out.push({ id: a.id, who: name || email || "Someone", what, at: a.createdAt.getTime() });
		if (out.length >= limit) break;
	}
	return out;
}
