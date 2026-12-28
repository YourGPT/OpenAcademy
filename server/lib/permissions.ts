/**
 * What each team role may do, from the design's Settings › Team grid. Shared by the API and
 * the admin pages (it has no server-only imports). Learners have no role.
 */
export const ROLES = ["owner", "admin", "editor", "support", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
	owner: "Owner",
	admin: "Admin",
	editor: "Editor",
	support: "Support",
	viewer: "Viewer",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
	owner: "Everything.",
	admin: "Everything except ownership and deploy settings.",
	editor: "Videos, chapters, languages and exams. All courses or some.",
	support: "Learners, what they ask the tutor, and certificates.",
	viewer: "Reports and exports. Can't change anything.",
};

const ALL: readonly Role[] = ROLES;
const MANAGERS: readonly Role[] = ["owner", "admin"];
const CONTENT: readonly Role[] = ["owner", "admin", "editor"];

export const PERMISSIONS = {
	/** Open the admin at all. */
	"admin.access": ALL,
	/** Overview and reports. */
	"reports.view": ALL,
	/** Upload and publish videos (editors: their courses). */
	"videos.publish": CONTENT,
	/** Edit courses, chapters and titles (editors: their courses). */
	"courses.edit": CONTENT,
	/** Languages and translations. */
	"languages.edit": CONTENT,
	/** Exams and certificate design. */
	"certification.edit": CONTENT,
	"certificates.revoke": ["owner", "admin", "support"],
	/** See learners and their progress (editors: their courses). */
	"learners.view": ALL,
	/** The Course tutor page, with what learners asked (editors: their courses). */
	"tutor.view": ["owner", "admin", "editor", "support"],
	"tutor.edit": CONTENT,
	"audiences.manage": MANAGERS,
	"share.manage": MANAGERS,
	/** CSV exports. Viewers may export. */
	"exports.download": ["owner", "admin", "viewer"],
	"pages.edit": CONTENT,
	/** The asset library: upload, change and delete files. */
	"assets.edit": CONTENT,
	"components.edit": MANAGERS,
	/** Let code components run scripts. */
	"components.scripts": ["owner"],
	/** Appearance, templates and general settings. */
	"settings.edit": MANAGERS,
	/** Emails: switches, templates and test sends. */
	"emails.edit": MANAGERS,
	/** API keys for the management API and MCP. */
	"api.manage": MANAGERS,
	/** Team members (admins can't change the owner). */
	"team.manage": MANAGERS,
	/** Deploy settings, backups and ownership. */
	"system.manage": ["owner"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function isRole(value: unknown): value is Role {
	return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role | null | undefined, permission: Permission): boolean {
	if (!role) return false;
	return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

/** Whether `actor` may give or take away `target` (admins can't touch the owner). */
export function canManageRole(actor: Role | null | undefined, target: Role): boolean {
	if (actor === "owner") return true;
	if (actor === "admin") return target !== "owner";
	return false;
}
