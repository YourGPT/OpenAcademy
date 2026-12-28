import { can, ROLE_LABELS, type Role } from "@server/lib/permissions";
import type { SessionUser } from "@server/lib/session";
import { ChevronRight, ChevronsUpDown, ExternalLink, LogOut, Menu, UserRound } from "lucide-react";
import { createContext, Fragment, useContext, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { BrandMark } from "@/components/brand";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ADMIN_SECTIONS, type AdminSection, isSection } from "./nav";
import { usePendingPath } from "./pending";

export function visibleSections(sections: AdminSection[], role: Role | null): AdminSection[] {
	return sections.filter((s) => s.permissions.some((p) => can(role, p)));
}

const NavContext = createContext<{ openNav: () => void }>({ openNav: () => {} });

function SidebarNav({
	user,
	academyName,
	logoUrl,
	onNavigate,
}: {
	user: SessionUser;
	academyName: string;
	logoUrl: string | null;
	onNavigate?: () => void;
}) {
	const navigate = useNavigate();
	// The clicked item is marked at once, not when its page is ready.
	const pending = usePendingPath();
	const items = visibleSections(ADMIN_SECTIONS, user.role);
	const groups = ["Platform", "Workspace"] as const;

	async function signOut() {
		await api("/auth/sign-out", { method: "POST" }).catch(() => {});
		navigate("/");
	}

	return (
		<div className="flex h-full flex-col gap-4 p-2">
			<DropdownMenu>
				<DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-lg p-2 text-start hover:bg-zinc-100">
					<BrandMark logoUrl={logoUrl} size={32} />
					<span className="flex min-w-0 flex-1 flex-col leading-tight">
						<span className="truncate text-sm font-semibold">{academyName}</span>
						<span className="text-xs text-muted-foreground">Admin</span>
					</span>
					<ChevronsUpDown className="size-4 text-muted-foreground" aria-hidden="true" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-56">
					<DropdownMenuItem asChild>
						<Link to="/">
							<ExternalLink aria-hidden="true" />
							View the academy
						</Link>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						onSelect={() => void signOut()}
						className="text-red-700 focus:text-red-700"
					>
						<LogOut aria-hidden="true" className="text-red-700" />
						Sign out
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>

			<nav aria-label="Admin" className="flex flex-col gap-4">
				{groups.map((group) => {
					const groupItems = items.filter((i) => i.group === group);
					if (!groupItems.length) return null;
					return (
						<div key={group} className="flex flex-col gap-0.5">
							<span className="flex h-8 items-center px-2 text-xs font-medium text-muted-foreground">
								{group}
							</span>
							{groupItems.map((item) => (
								<NavLink
									key={item.to}
									to={item.to}
									end={item.slug === ""}
									onClick={onNavigate}
									className={({ isActive }) =>
										cn(
											"flex h-8 items-center gap-2 rounded-md px-2 text-sm no-underline",
											(pending ? isSection(item, pending) : isActive)
												? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
												: "text-sidebar-foreground hover:bg-zinc-100",
										)
									}
								>
									<item.icon className="size-4" aria-hidden="true" />
									{item.label}
								</NavLink>
							))}
						</div>
					);
				})}
			</nav>
			<span className="flex-1" />
			<div className="flex items-center gap-2.5 p-2">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-zinc-700">
					<UserRound className="size-4" aria-hidden="true" />
				</span>
				<span className="flex min-w-0 flex-1 flex-col leading-tight">
					<span className="truncate text-sm font-medium">{user.name || user.email}</span>
					<span className="truncate text-xs text-muted-foreground">
						{user.role ? ROLE_LABELS[user.role] : ""}
						{user.name ? ` · ${user.email}` : ""}
					</span>
				</span>
			</div>
		</div>
	);
}

/** The admin's frame: the sidebar from the design, and a sheet for it on small screens. */
export function AdminShell({
	user,
	academyName,
	logoUrl,
	children,
}: {
	user: SessionUser;
	academyName: string;
	logoUrl: string | null;
	children: React.ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<NavContext.Provider value={{ openNav: () => setOpen(true) }}>
			<div className="flex min-h-svh bg-white">
				<aside className="sticky top-0 hidden h-svh w-60 shrink-0 border-e bg-sidebar md:block">
					<SidebarNav user={user} academyName={academyName} logoUrl={logoUrl} />
				</aside>
				<Sheet open={open} onOpenChange={setOpen}>
					<SheetContent side="left" className="w-72 bg-sidebar p-0">
						<SheetTitle className="sr-only">Admin menu</SheetTitle>
						<SheetDescription className="sr-only">
							Sections of the admin
						</SheetDescription>
						<SidebarNav
							user={user}
							academyName={academyName}
							logoUrl={logoUrl}
							onNavigate={() => setOpen(false)}
						/>
					</SheetContent>
				</Sheet>
				<div className="flex min-w-0 flex-1 flex-col">{children}</div>
			</div>
		</NavContext.Provider>
	);
}

export interface Crumb {
	label: string;
	to?: string;
}

/** The bar above each admin page: breadcrumb on the left, actions on the right. */
export function AdminHeader({
	crumbs,
	actions,
	sticky,
}: {
	crumbs: Crumb[];
	actions?: React.ReactNode;
	/** Stays in view on a long page, so its Save button does too. */
	sticky?: boolean;
}) {
	const { openNav } = useContext(NavContext);
	return (
		<header
			className={cn(
				"flex h-14 items-center gap-2 border-b px-4",
				sticky && "sticky top-0 z-30 bg-white",
			)}
		>
			<button
				type="button"
				onClick={openNav}
				aria-label="Open the admin menu"
				className="flex size-8 items-center justify-center rounded-md hover:bg-zinc-100 md:hidden"
			>
				<Menu className="size-4" aria-hidden="true" />
			</button>
			<nav
				aria-label="Breadcrumb"
				className="flex min-w-0 flex-1 items-center gap-1.5 text-sm"
			>
				{crumbs.map((c, i) => (
					<Fragment key={c.label}>
						{i > 0 ? (
							<ChevronRight
								className="size-3.5 shrink-0 text-zinc-400 rtl:rotate-180"
								aria-hidden="true"
							/>
						) : null}
						{c.to && i < crumbs.length - 1 ? (
							<Link
								to={c.to}
								className="truncate text-muted-foreground no-underline hover:text-foreground"
							>
								{c.label}
							</Link>
						) : (
							<span
								className="truncate font-medium"
								aria-current={i === crumbs.length - 1 ? "page" : undefined}
							>
								{c.label}
							</span>
						)}
					</Fragment>
				))}
			</nav>
			{actions}
		</header>
	);
}

/** A milestone that isn't built yet, said plainly. */
export function ComingLater({ section }: { section: AdminSection }) {
	return (
		<div className="flex max-w-xl flex-col gap-3 rounded-xl border border-dashed p-6">
			<span className="flex items-center gap-2 text-sm font-medium">
				<section.icon className="size-4 text-muted-foreground" aria-hidden="true" />
				{section.label} arrives in milestone {section.arrives}
			</span>
			<p className="m-0 text-sm leading-relaxed text-muted-foreground">{section.about}</p>
		</div>
	);
}
