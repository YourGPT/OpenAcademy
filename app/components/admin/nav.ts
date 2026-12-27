import type { Permission } from "@server/lib/permissions";
import {
	Award,
	Component,
	FileText,
	House,
	Images,
	KeyRound,
	Languages,
	Link2,
	Mail,
	Megaphone,
	MonitorPlay,
	Palette,
	Server,
	Settings,
	SlidersHorizontal,
	Sparkle,
	Users,
} from "lucide-react";

export interface AdminSection {
	slug: string;
	to: string;
	label: string;
	icon: typeof House;
	/** Any one of these permissions shows the item. */
	permissions: Permission[];
	group: "Platform" | "Workspace";
	/** The milestone that builds this page, when it isn't built yet. */
	arrives?: string;
	about?: string;
}

/** Whether a menu item is for this path: its own page or, except for a menu's first, one below it. */
export const isSection = (section: AdminSection, path: string) =>
	path === section.to || (section.slug !== "" && path.startsWith(`${section.to}/`));

export const ADMIN_SECTIONS: AdminSection[] = [
	{
		slug: "",
		to: "/admin",
		label: "Overview",
		icon: House,
		permissions: ["reports.view"],
		group: "Platform",
	},
	{
		slug: "courses",
		to: "/admin/courses",
		label: "Courses",
		icon: MonitorPlay,
		permissions: ["courses.edit"],
		group: "Platform",
	},
	{
		slug: "languages",
		to: "/admin/languages",
		label: "Languages",
		icon: Languages,
		permissions: ["languages.edit"],
		group: "Platform",
	},
	{
		slug: "learners",
		to: "/admin/learners",
		label: "Learners",
		icon: Users,
		permissions: ["learners.view"],
		group: "Platform",
	},
	{
		slug: "tutor",
		to: "/admin/tutor",
		label: "Course tutor",
		icon: Sparkle,
		permissions: ["tutor.edit", "tutor.handoffs"],
		group: "Platform",
	},
	{
		slug: "certification",
		to: "/admin/certification",
		label: "Certification",
		icon: Award,
		permissions: ["certification.edit", "certificates.revoke"],
		group: "Platform",
	},
	{
		slug: "audiences",
		to: "/admin/audiences",
		label: "Audiences",
		icon: Megaphone,
		permissions: ["audiences.manage", "exports.download"],
		group: "Workspace",
	},
	{
		slug: "share",
		to: "/admin/share",
		label: "Share links",
		icon: Link2,
		permissions: ["share.manage"],
		group: "Workspace",
	},
	{
		slug: "settings",
		to: "/admin/settings",
		label: "Settings",
		icon: Settings,
		permissions: [
			"settings.edit",
			"pages.edit",
			"components.edit",
			"emails.edit",
			"api.manage",
			"team.manage",
			"system.manage",
		],
		group: "Workspace",
	},
];

export const SETTINGS_SECTIONS: AdminSection[] = [
	{
		slug: "",
		to: "/admin/settings",
		label: "General",
		icon: SlidersHorizontal,
		permissions: ["settings.edit"],
		group: "Workspace",
	},
	{
		slug: "appearance",
		to: "/admin/settings/appearance",
		label: "Appearance",
		icon: Palette,
		permissions: ["settings.edit"],
		group: "Workspace",
		about: "Template, header, footer, colors, fonts and the home page.",
	},
	{
		slug: "pages",
		to: "/admin/settings/pages",
		label: "Pages",
		icon: FileText,
		permissions: ["pages.edit"],
		group: "Workspace",
		about: "Your own pages, built from sections in every language.",
	},
	{
		slug: "components",
		to: "/admin/settings/components",
		label: "Components",
		icon: Component,
		permissions: ["components.edit"],
		group: "Workspace",
		about: "Sandboxed HTML and CSS components for your pages.",
	},
	{
		slug: "assets",
		to: "/admin/settings/assets",
		label: "Assets",
		icon: Images,
		permissions: ["assets.edit"],
		group: "Workspace",
		about: "Images, PDFs and fonts, and where each one is used.",
	},
	{
		slug: "emails",
		to: "/admin/settings/emails",
		label: "Emails",
		icon: Mail,
		permissions: ["emails.edit"],
		group: "Workspace",
		about: "What the academy emails, when, and how it looks.",
	},
	{
		slug: "api",
		to: "/admin/settings/api",
		label: "API keys & MCP",
		icon: KeyRound,
		permissions: ["api.manage"],
		group: "Workspace",
		about: "Manage the academy from scripts and from AI apps such as Claude.",
	},
	{
		slug: "team",
		to: "/admin/settings/team",
		label: "Team members",
		icon: Users,
		permissions: ["team.manage"],
		group: "Workspace",
		about: "Invite people and give them a role: Admin, Editor, Support or Viewer.",
	},
	{
		slug: "system",
		to: "/admin/settings/system",
		label: "System",
		icon: Server,
		permissions: ["system.manage"],
		group: "Workspace",
	},
];
