import { getAppContext } from "@server/context";
import { data, NavLink, Outlet, useLoaderData, useMatches } from "react-router";
import { PageOrSkeleton } from "@/components/admin/loading";
import { isSection, SETTINGS_SECTIONS } from "@/components/admin/nav";
import { inSettings, usePendingPath } from "@/components/admin/pending";
import { AdminHeader, visibleSections } from "@/components/admin/shell";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/layout";

export function loader({ context }: Route.LoaderArgs) {
	const { session } = getAppContext(context);
	const sections = visibleSections(SETTINGS_SECTIONS, session?.user.role ?? null).map(
		(s) => s.slug,
	);
	if (!sections.length) throw data(null, { status: 403 });
	return { sections };
}

export default function SettingsLayout() {
	const { sections } = useLoaderData<typeof loader>();
	const matches = useMatches();
	const leaf = matches[matches.length - 1];
	const next = usePendingPath();
	const pending = next && inSettings(next) ? next : null;
	const slug =
		(pending ?? leaf?.pathname)?.replace(/^\/admin\/settings\/?/, "").split("/")[0] ?? "";
	const current = SETTINGS_SECTIONS.find((s) => s.slug === slug);
	const items = SETTINGS_SECTIONS.filter((s) => sections.includes(s.slug));
	return (
		<>
			<AdminHeader
				crumbs={[
					{ label: "Settings", to: "/admin/settings" },
					{ label: current?.label ?? "General" },
				]}
				actions={
					slug === "system" ? (
						<a
							href="https://dash.cloudflare.com/?to=/:account/workers-and-pages"
							target="_blank"
							rel="noreferrer"
							className="flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							Open Cloudflare dashboard
						</a>
					) : null
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">Settings</h1>
				<div className="flex flex-wrap items-start gap-x-10 gap-y-6">
					<nav
						aria-label="Settings"
						className="flex max-w-[220px] flex-[1_1_190px] flex-col gap-0.5 max-md:max-w-none max-md:flex-row max-md:flex-wrap"
					>
						{items.map((item) => (
							<NavLink
								key={item.to}
								to={item.to}
								end
								className={({ isActive }) =>
									cn(
										"flex h-[34px] items-center gap-2 rounded-lg px-2.5 text-sm no-underline",
										(pending ? isSection(item, pending) : isActive)
											? "bg-zinc-100 font-medium text-foreground"
											: "text-zinc-600 hover:bg-zinc-50",
									)
								}
							>
								<item.icon className="size-4" aria-hidden="true" />
								{item.label}
							</NavLink>
						))}
					</nav>
					<div className="flex min-w-0 max-w-[900px] flex-[999_1_560px] flex-col gap-7">
						<PageOrSkeleton frame="settings">
							<Outlet />
						</PageOrSkeleton>
					</div>
				</div>
			</main>
		</>
	);
}
