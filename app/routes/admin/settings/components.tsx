import { getAppContext } from "@server/context";
import { sectionType } from "@server/lib/page-model";
import { can } from "@server/lib/permissions";
import { fillTemplate } from "@server/lib/sandbox";
import { frameVars } from "@server/lib/theme";
import { listLibrary } from "@server/services/components";
import { readTheme } from "@server/services/theme";
import { Blocks, Code, FolderGit2, Loader2, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, redirect, useNavigate } from "react-router";
import { toast } from "sonner";
import { Segmented } from "@/components/admin/editor-bits";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import { CodeFrame } from "@/components/code-frame";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/components";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "pages.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [items, theme] = await Promise.all([listLibrary(db), readTheme(db)]);
	return { items, canCode: can(role, "components.edit"), vars: frameVars(theme) };
}

const KIND = {
	section: { label: "Section", cls: "border-violet-200 bg-violet-50 text-violet-700" },
	code: { label: "Code", cls: "border-zinc-900 bg-zinc-900 text-zinc-50" },
	repo: { label: "From the repo", cls: "border-info-line bg-info-soft text-info" },
} as const;

export default function ComponentsSettings({ loaderData: d }: Route.ComponentProps) {
	const navigate = useNavigate();
	const [filter, setFilter] = useState<"all" | "section" | "code" | "repo">("all");
	const [busy, setBusy] = useState(false);
	const shown = d.items.filter((c) => filter === "all" || c.kind === filter);

	async function newCode() {
		setBusy(true);
		try {
			const res = await api<{ id: string }>("/admin/components", {
				method: "POST",
				body: { kind: "code", name: "New component" },
			});
			navigate(`/admin/components/${res.id}`);
		} catch {
			toast.error("Couldn't create the component.");
			setBusy(false);
		}
	}

	return (
		<>
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Components</h2>
				<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
					Reusable pieces you drop into any page or the home page. Change one and it
					updates everywhere it's used.
				</p>
			</div>
			<div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-3">
				<Link
					to="/admin/settings/pages"
					className="flex gap-3 rounded-xl border p-4 text-foreground no-underline hover:border-zinc-400"
				>
					<span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
						<Blocks className="size-4" aria-hidden="true" />
					</span>
					<span className="flex flex-col gap-1">
						<span className="text-sm font-semibold">Save a section as a component</span>
						<span className="text-[13px] leading-normal text-muted-foreground">
							No code. Build it in the page builder, then choose “Save as component”.
							For editors and admins.
						</span>
					</span>
				</Link>
				<button
					type="button"
					onClick={newCode}
					disabled={!d.canCode || busy}
					className="flex gap-3 rounded-xl border p-4 text-start hover:border-zinc-400 disabled:cursor-not-allowed disabled:opacity-60"
				>
					<span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-zinc-50">
						{busy ? (
							<Loader2 className="size-4 animate-spin" aria-hidden="true" />
						) : (
							<Code className="size-4" aria-hidden="true" />
						)}
					</span>
					<span className="flex flex-col gap-1">
						<span className="text-sm font-semibold">Code a component</span>
						<span className="text-[13px] leading-normal text-muted-foreground">
							HTML and CSS, with fields that editors fill in, like any section. Owners
							and admins only.
						</span>
					</span>
				</button>
			</div>
			<section className="flex flex-col gap-3" aria-labelledby="library-title">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<h3 id="library-title" className="m-0 text-base font-semibold">
						Library
					</h3>
					<Segmented
						label="Show"
						value={filter}
						onChange={setFilter}
						options={[
							{ value: "all", label: "All" },
							{ value: "section", label: "Sections" },
							{ value: "code", label: "Code" },
							{ value: "repo", label: "From the repo" },
						]}
					/>
				</div>
				{shown.length ? (
					<div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
						{shown.map((c) => {
							const editable = c.kind === "section" || d.canCode;
							const card = (
								<>
									<div className="flex h-28 items-center justify-center overflow-hidden rounded-lg border bg-zinc-50 p-3">
										{c.kind === "section" ? (
											<span className="flex flex-col items-center gap-1.5 text-xs text-muted-foreground">
												<Blocks
													className="size-5 text-violet-500"
													aria-hidden="true"
												/>
												{sectionType(c.sectionType ?? "")?.name ??
													"Section"}
											</span>
										) : (
											<div className="pointer-events-none w-full origin-top scale-[0.8]">
												<CodeFrame
													html={fillTemplate(
														c.html,
														Object.fromEntries(
															c.fields.map((f) => [
																f.key,
																f.type === "link" ? "#" : f.label,
															]),
														),
														c.fields,
													)}
													css={c.css}
													themeVars={d.vars}
													title={`Preview of ${c.name}`}
												/>
											</div>
										)}
									</div>
									<div className="flex flex-col gap-1 px-1">
										<span className="flex items-center gap-2 text-sm font-semibold">
											{c.name}
											<span
												className={cn(
													"rounded-md border px-1.5 py-px text-[11px] font-medium",
													KIND[c.kind].cls,
												)}
											>
												{KIND[c.kind].label}
											</span>
										</span>
										<span className="text-xs text-muted-foreground">
											{c.usedOn
												? `Used on ${c.usedOn} page${c.usedOn === 1 ? "" : "s"}`
												: "Not used yet"}
											{c.updatedBy ? ` · ${c.updatedBy}` : ""}
											{c.updatedAt
												? ` · ${new Date(c.updatedAt).toLocaleDateString("en", { timeZone: "UTC", month: "short", day: "numeric" })}`
												: ""}
										</span>
									</div>
								</>
							);
							return editable ? (
								<Link
									key={c.id}
									to={`/admin/components/${c.id}`}
									className="flex flex-col gap-3 rounded-xl border p-3 text-foreground no-underline hover:border-zinc-400"
								>
									{card}
								</Link>
							) : (
								<div
									key={c.id}
									className="flex flex-col gap-3 rounded-xl border p-3"
								>
									{card}
								</div>
							);
						})}
					</div>
				) : (
					<p className="m-0 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
						Nothing here yet.
					</p>
				)}
			</section>
			<div className="flex gap-3 rounded-xl border bg-zinc-50 p-4 text-[13px] leading-normal text-zinc-600">
				<ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
				<p className="m-0">
					<span className="font-medium text-foreground">
						Code components run in a sandbox.
					</span>{" "}
					They can't read learner data, sign-in sessions or the admin. Scripts are off
					unless the Owner turns them on in System. Developers can also add components as
					folders in the repo's <code className="font-mono text-xs">components/</code>{" "}
					directory. <FolderGit2 className="inline size-3.5" aria-hidden="true" />
				</p>
			</div>
		</>
	);
}
