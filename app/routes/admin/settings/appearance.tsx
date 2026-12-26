import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import {
	FONT_STACKS,
	isAsDesigned,
	PRESETS,
	pickText,
	TEMPLATES,
	type TemplateInfo,
	type Theme,
	templateInfo,
} from "@server/lib/theme";
import { listPages } from "@server/services/pages";
import { readTheme } from "@server/services/theme";
import { Check, Download, ExternalLink, FileText, Loader2, Palette, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Link, redirect, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { Pill } from "@/components/admin/bits";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/appearance";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "settings.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [theme, pages] = await Promise.all([readTheme(db), listPages(db)]);
	return {
		theme,
		templates: TEMPLATES.map((t) => ({ ...t })),
		pages: pages.filter((p) => p.kind === "custom"),
	};
}

/** What the academy changed on top of its template, as the design's summary rows. */
function summary(theme: Theme): { k: string; v: string }[] {
	const t = (v: Record<string, string>) => pickText(v, "en", "en");
	const h = theme.header;
	const header = [
		{ classic: "Classic", centered: "Centered", minimal: "Minimal" }[h.layout],
		h.announcement && t(h.announcementText) ? "announcement bar" : null,
		h.button && t(h.buttonText) ? `button “${t(h.buttonText)}”` : null,
	]
		.filter(Boolean)
		.join(" · ");
	const f = theme.footer;
	const footer = [
		f.layout === "columns" ? (f.dark ? "Columns on dark" : "Columns") : "One line",
		f.social ? "social links" : null,
		f.powered ? "“Powered by YourGPT”" : null,
	]
		.filter(Boolean)
		.join(" · ");
	const cssLines = theme.css.split("\n").filter((l) => l.trim()).length;
	return [
		{ k: "Header", v: header },
		{ k: "Footer", v: footer },
		{ k: "Colors", v: `${PRESETS[theme.preset].name} · ${theme.mode}` },
		{
			k: "Fonts",
			v: [
				{ geist: "Geist", inter: "Inter", serif: "Serif headings" }[theme.font],
				theme.fonts.heading ? `${theme.fonts.heading.name} for headings` : null,
				theme.fonts.body ? `${theme.fonts.body.name} for text` : null,
			]
				.filter(Boolean)
				.join(" · "),
		},
		{ k: "Menus", v: theme.menu.map((m) => t(m.label)).join(", ") || "None" },
		{
			k: "Custom code",
			v:
				[
					cssLines ? `${cssLines} line${cssLines === 1 ? "" : "s"} of CSS` : null,
					theme.head.trim() ? "code in <head>" : null,
				]
					.filter(Boolean)
					.join(" · ") || "None",
		},
	];
}

/** A small drawing of a template, from its look. */
function TemplateThumb({ info }: { info: TemplateInfo }) {
	const l = info.look;
	const preset = PRESETS[l.preset];
	const dark = l.mode === "dark";
	const bg =
		info.colors?.background ?? (dark ? "#09090B" : l.mode === "warm" ? "#FAF7F2" : "#FFFFFF");
	const fg =
		info.colors?.foreground ?? (dark ? "#FAFAFA" : l.mode === "warm" ? "#1C1917" : "#18181B");
	const accent = info.colors?.accent ?? (dark ? preset.accent : preset.primary);
	const radius = { sharp: "2px", soft: "6px", round: "999px" }[l.radius];
	return (
		<div
			aria-hidden="true"
			className="flex h-[132px] flex-col gap-2.5 overflow-hidden rounded-lg border p-3"
			style={{ background: bg, color: fg }}
		>
			<div
				className={cn(
					"flex items-center gap-1.5",
					l.headerLayout === "centered" ? "justify-center" : "justify-between",
				)}
			>
				<span className="flex items-center gap-1.5">
					<span className="size-3 rounded-sm" style={{ background: accent }} />
					<span
						className="h-1.5 w-10 rounded-full"
						style={{ background: fg, opacity: 0.7 }}
					/>
				</span>
				{l.headerLayout !== "centered" ? (
					<span
						className="h-3 w-8"
						style={{ background: accent, borderRadius: radius }}
					/>
				) : null}
			</div>
			<div
				className={cn(
					"flex flex-col gap-1.5 pt-1",
					l.headerLayout === "minimal" && "items-center",
				)}
			>
				<span
					className="text-[15px] leading-tight"
					style={{
						fontFamily: FONT_STACKS[l.font].head,
						fontWeight: l.font === "serif" ? 400 : 600,
					}}
				>
					Learn with confidence
				</span>
				<span
					className="h-1.5 w-3/4 rounded-full"
					style={{ background: fg, opacity: 0.25 }}
				/>
				<span
					className="mt-1 h-4 w-16"
					style={{ background: accent, borderRadius: radius }}
				/>
			</div>
			<div className="mt-auto flex gap-1.5">
				{[0, 1, 2].map((i) => (
					<span
						key={i}
						className="h-4 flex-1 rounded"
						style={{ background: fg, opacity: dark ? 0.15 : 0.08 }}
					/>
				))}
			</div>
		</div>
	);
}

export default function AppearanceSettings({ loaderData: d }: Route.ComponentProps) {
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const [busy, setBusy] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<TemplateInfo | null>(null);
	const [importing, setImporting] = useState<{ name: string; data: unknown } | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const active = templateInfo(d.theme.template);
	const rows = summary(d.theme);

	async function switchTemplate(info: TemplateInfo) {
		setBusy(info.id);
		try {
			await api("/admin/appearance/template", {
				method: "POST",
				body: { template: info.id },
			});
			toast.success(`${info.name} is live. Your logo, menus, pages and courses stayed.`);
			setConfirm(null);
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't switch the template.");
		} finally {
			setBusy(null);
		}
	}

	async function doImport() {
		if (!importing) return;
		setBusy("import");
		try {
			await api("/admin/appearance/import", { method: "POST", body: importing.data });
			toast.success("Theme imported and published.");
			setImporting(null);
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "not_a_theme_file"
					? "That file isn't an academy theme file."
					: "Couldn't import the theme.",
			);
		} finally {
			setBusy(null);
		}
	}

	return (
		<>
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Appearance</h2>
				<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
					Start from a template, then change anything in the editor. Switching templates
					keeps your logo, menus, pages, courses and translations.
				</p>
			</div>

			<section className="flex flex-col gap-4" aria-labelledby="templates-title">
				<div className="flex items-baseline gap-2">
					<h3 id="templates-title" className="m-0 text-base font-semibold">
						Templates
					</h3>
					<span className="text-sm text-muted-foreground">
						{d.templates.filter((t) => t.source === "builtin").length} built in
						{d.templates.some((t) => t.source === "repo")
							? ` · ${d.templates.filter((t) => t.source === "repo").length} from the repo`
							: ""}
					</span>
				</div>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
					{d.templates.map((info) => {
						const isActive = info.id === active.id;
						return (
							<div
								key={info.id}
								className={cn(
									"flex flex-col gap-3 rounded-xl border p-3",
									isActive && "border-zinc-900 shadow-[0_0_0_1px_#18181B]",
								)}
							>
								<TemplateThumb info={info} />
								<div className="flex flex-col gap-1 px-1">
									<span className="flex items-center gap-2 text-sm font-semibold">
										{info.name}
										{isActive ? <Pill tone="ok">Active</Pill> : null}
										{info.source === "repo" ? (
											<Pill tone="info">Repo</Pill>
										) : null}
									</span>
									<span className="text-[13px] leading-normal text-muted-foreground">
										{info.description}
									</span>
								</div>
								<div className="mt-auto flex gap-2 px-1 pb-1">
									<Link
										to={`/admin/appearance?template=${info.id}`}
										className="inline-flex h-8 items-center rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
									>
										Preview
									</Link>
									{isActive ? (
										<Link
											to="/admin/appearance"
											className="inline-flex h-8 items-center rounded-lg bg-zinc-100 px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-200"
										>
											Customize
										</Link>
									) : (
										<button
											type="button"
											onClick={() => setConfirm(info)}
											className="inline-flex h-8 items-center rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800"
										>
											Use template
										</button>
									)}
								</div>
							</div>
						);
					})}
				</div>
				<p className="m-0 text-[13px] text-muted-foreground">
					Developers can add templates as folders in the repo's{" "}
					<code className="font-mono text-xs">themes/</code> directory. They show up here.
				</p>
			</section>

			<section
				className="flex flex-col gap-3 rounded-xl border"
				aria-labelledby="changes-title"
			>
				<div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
					<h3
						id="changes-title"
						className="m-0 flex items-center gap-2 text-base font-semibold"
					>
						Your changes on top of {active.name}
						<Pill tone={isAsDesigned(d.theme) ? "off" : "info"}>
							{isAsDesigned(d.theme) ? "As designed" : "Customized"}
						</Pill>
					</h3>
					<Link
						to="/admin/appearance"
						className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 no-underline hover:bg-zinc-800"
					>
						<Palette className="size-3.5" aria-hidden="true" />
						Open the editor
					</Link>
				</div>
				<dl className="m-0 grid grid-cols-[140px_1fr] gap-x-4 gap-y-2.5 px-5 pb-5 text-sm max-sm:grid-cols-1">
					{rows.map((r) => (
						<div key={r.k} className="contents">
							<dt className="text-muted-foreground">{r.k}</dt>
							<dd className="m-0 max-sm:mb-2">{r.v}</dd>
						</div>
					))}
				</dl>
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="pages-title">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<h3 id="pages-title" className="m-0 text-base font-semibold">
						Pages
					</h3>
					<div className="flex gap-2">
						<Link
							to="/admin/settings/pages"
							className="inline-flex h-8 items-center rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							Manage pages
						</Link>
						<Link
							to="/admin/settings/components"
							className="inline-flex h-8 items-center rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							Components
						</Link>
					</div>
				</div>
				{d.pages.length ? (
					<ul className="m-0 flex list-none flex-col divide-y rounded-xl border p-0">
						{d.pages.map((p) => (
							<li key={p.id} className="flex items-center gap-3 px-4 py-3 text-sm">
								<FileText className="size-4 text-zinc-500" aria-hidden="true" />
								<Link
									to={`/admin/pages/${p.id}`}
									className="font-medium text-foreground"
								>
									{p.name}
								</Link>
								<span className="font-mono text-xs text-muted-foreground">
									{p.path}
								</span>
								<span className="flex-1" />
								<Pill
									tone={
										p.status === "published"
											? "ok"
											: p.status === "scheduled"
												? "info"
												: "off"
									}
								>
									{p.status === "published"
										? "Published"
										: p.status === "scheduled"
											? "Scheduled"
											: "Draft"}
								</Pill>
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
						No pages of your own yet. Build landing pages, an FAQ or a webinar sign-up
						in Pages.
					</p>
				)}
			</section>

			<section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border p-5">
				<div className="flex flex-col gap-1">
					<h3 className="m-0 text-base font-semibold">Theme file</h3>
					<p className="m-0 text-sm text-muted-foreground">
						Move your look to another academy, or keep a backup.
					</p>
				</div>
				<div className="flex gap-2">
					<a
						href="/api/admin/appearance/export"
						className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium text-foreground no-underline hover:bg-zinc-50"
					>
						<Download className="size-4" aria-hidden="true" />
						Export
					</a>
					<button
						type="button"
						onClick={() => fileRef.current?.click()}
						className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
					>
						<Upload className="size-4" aria-hidden="true" />
						Import
					</button>
					<input
						ref={fileRef}
						type="file"
						accept="application/json,.json"
						className="hidden"
						onChange={async (e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							if (!file) return;
							try {
								setImporting({
									name: file.name,
									data: JSON.parse(await file.text()),
								});
							} catch {
								toast.error("That file isn't JSON.");
							}
						}}
					/>
				</div>
			</section>

			<Dialog open={Boolean(confirm)} onOpenChange={(o) => !o && setConfirm(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Use the {confirm?.name} template?</DialogTitle>
						<DialogDescription>
							Learners see it at once. Your logo, menus, pages, courses and
							translations stay. Colors, fonts, corners and the header and footer
							layout change to {confirm?.name}'s.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter className="gap-2">
						<button
							type="button"
							onClick={() =>
								confirm && navigate(`/admin/appearance?template=${confirm.id}`)
							}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
						>
							<ExternalLink className="size-4" aria-hidden="true" />
							Preview first
						</button>
						<button
							type="button"
							disabled={busy === confirm?.id}
							onClick={() => confirm && switchTemplate(confirm)}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
						>
							{busy === confirm?.id ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : (
								<Check className="size-4" aria-hidden="true" />
							)}
							Use {confirm?.name}
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog open={Boolean(importing)} onOpenChange={(o) => !o && setImporting(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Import {importing?.name}?</DialogTitle>
						<DialogDescription>
							It replaces the current theme and goes live at once. Export the current
							one first if you want a backup. Logos, pages and courses don't change.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<button
							type="button"
							onClick={doImport}
							disabled={busy === "import"}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
						>
							{busy === "import" ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							Import and publish
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
