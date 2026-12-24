import { getAppContext } from "@server/context";
import { BUILTIN_PAGES, STARTERS, type StarterId } from "@server/lib/page-model";
import { can } from "@server/lib/permissions";
import { enabledLocales, listPages } from "@server/services/pages";
import { Award, ExternalLink, FileText, Layers, Loader2, Palette, Plus, X } from "lucide-react";
import { useState } from "react";
import { Link, redirect, useNavigate } from "react-router";
import { toast } from "sonner";
import { Pill } from "@/components/admin/bits";
import { LocalDate } from "@/components/admin/local-date";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/pages";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { db, session, env } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "pages.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [pages, { locales, def }] = await Promise.all([listPages(db), enabledLocales(db)]);
	let host = "";
	try {
		host = new URL(env.SITE_URL).host;
	} catch {
		host = new URL(request.url).host;
	}
	return {
		pages,
		locales,
		defaultLocale: def,
		host,
		canAppearance: can(role, "settings.edit"),
		canCertification: can(role, "certification.edit"),
	};
}

const STATUS = {
	published: { label: "Published", tone: "ok" },
	draft: { label: "Draft", tone: "off" },
	scheduled: { label: "Scheduled", tone: "info" },
} as const;

function StarterThumb({ id }: { id: StarterId }) {
	const bars: Record<StarterId, { h: number; w: string; c: string; a?: string }[]> = {
		blank: [{ h: 6, w: "40%", c: "#D4D4D8", a: "flex-start" }],
		landing: [
			{ h: 10, w: "70%", c: "#18181B", a: "center" },
			{ h: 22, w: "100%", c: "#D4D4D8" },
			{ h: 8, w: "40%", c: "#2563EB", a: "center" },
		],
		faq: [
			{ h: 8, w: "50%", c: "#18181B", a: "flex-start" },
			{ h: 6, w: "100%", c: "#D4D4D8" },
			{ h: 6, w: "100%", c: "#D4D4D8" },
			{ h: 6, w: "100%", c: "#D4D4D8" },
		],
		about: [
			{ h: 8, w: "60%", c: "#18181B", a: "flex-start" },
			{ h: 20, w: "100%", c: "#D4D4D8" },
			{ h: 10, w: "100%", c: "#E4E4E7" },
		],
		course: [
			{ h: 26, w: "100%", c: "#18181B" },
			{ h: 6, w: "70%", c: "#D4D4D8", a: "flex-start" },
			{ h: 8, w: "36%", c: "#2563EB", a: "flex-start" },
		],
	};
	return (
		<span
			aria-hidden="true"
			className="flex h-16 flex-col justify-center gap-1.5 rounded-md border bg-white p-2.5"
		>
			{bars[id].map((b, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: a drawing
					key={i}
					className="block rounded-sm"
					style={{
						height: b.h,
						width: b.w,
						background: b.c,
						alignSelf: b.a ?? "stretch",
					}}
				/>
			))}
		</span>
	);
}

const slugify = (v: string) =>
	v
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^\w\s-]/g, "")
		.trim()
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-")
		.slice(0, 60);

export default function PagesSettings({ loaderData: d }: Route.ComponentProps) {
	const navigate = useNavigate();
	const [showNew, setShowNew] = useState(d.pages.filter((p) => p.kind === "custom").length === 0);
	const [starter, setStarter] = useState<StarterId>("landing");
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [slugTouched, setSlugTouched] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const custom = d.pages.filter((p) => p.kind === "custom");
	const builtin = d.pages.filter((p) => p.kind === "builtin");

	async function create(e: React.FormEvent) {
		e.preventDefault();
		setBusy("create");
		try {
			const res = await api<{ id: string }>("/admin/pages", {
				method: "POST",
				body: { name, slug, starter },
			});
			navigate(`/admin/pages/${res.id}`);
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "";
			toast.error(
				code === "address_taken"
					? "Another page or share link already uses that address."
					: code === "address_reserved"
						? "That address belongs to the academy. Pick another."
						: "Couldn't create the page.",
			);
			setBusy(null);
		}
	}

	async function editBuiltin(slug: string) {
		setBusy(slug);
		try {
			const res = await api<{ id: string }>("/admin/pages/builtin", {
				method: "POST",
				body: { slug },
			});
			navigate(`/admin/pages/${res.id}`);
		} catch {
			toast.error("Couldn't open the page builder.");
			setBusy(null);
		}
	}

	return (
		<>
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex flex-col gap-1">
					<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Pages</h2>
					<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
						Build any page from sections: landing pages, an FAQ, a webinar sign-up. Each
						page has a version in every language you turn on, and you write the text for
						each one.
					</p>
				</div>
				{!showNew ? (
					<button
						type="button"
						onClick={() => setShowNew(true)}
						className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
					>
						<Plus className="size-4" aria-hidden="true" />
						New page
					</button>
				) : null}
			</div>

			{showNew ? (
				<form
					onSubmit={create}
					className="flex flex-col gap-4 rounded-xl border p-5"
					aria-labelledby="new-page-title"
				>
					<div className="flex items-center justify-between">
						<h3 id="new-page-title" className="m-0 text-base font-semibold">
							New page
						</h3>
						<button
							type="button"
							aria-label="Close"
							onClick={() => setShowNew(false)}
							className="flex size-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100"
						>
							<X className="size-4" aria-hidden="true" />
						</button>
					</div>
					<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
						<legend className="mb-2 text-[13px] font-medium">Start from</legend>
						<div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
							{STARTERS.map((s) => (
								<label
									key={s.id}
									className={cn(
										"flex cursor-pointer flex-col gap-2 rounded-lg border p-2.5",
										starter === s.id
											? "border-zinc-900 shadow-[0_0_0_1px_#18181B]"
											: "hover:border-zinc-400",
									)}
								>
									<input
										type="radio"
										name="starter"
										value={s.id}
										checked={starter === s.id}
										onChange={() => setStarter(s.id)}
										className="sr-only"
									/>
									<StarterThumb id={s.id} />
									<span className="text-[13px] font-medium">{s.name}</span>
									<span className="text-xs text-muted-foreground">
										{s.description}
									</span>
								</label>
							))}
						</div>
					</fieldset>
					<div className="flex flex-wrap gap-4">
						<label className="flex min-w-[220px] flex-1 flex-col gap-1.5 text-[13px] font-medium">
							Page name
							<input
								required
								maxLength={60}
								value={name}
								placeholder="Webinar: AI agents 101"
								onChange={(e) => {
									setName(e.target.value);
									if (!slugTouched) setSlug(slugify(e.target.value));
								}}
								className="h-9 rounded-lg border px-3 text-sm font-normal"
							/>
						</label>
						<label className="flex min-w-[260px] flex-1 flex-col gap-1.5 text-[13px] font-medium">
							Address
							<span className="flex h-9 items-center overflow-hidden rounded-lg border text-sm font-normal">
								<span className="flex h-full items-center border-e bg-zinc-50 px-2.5 text-muted-foreground">
									{d.host}/
								</span>
								<input
									required
									value={slug}
									placeholder="webinar"
									onChange={(e) => {
										setSlugTouched(true);
										setSlug(slugify(e.target.value));
									}}
									className="h-full min-w-0 flex-1 px-2.5 font-mono text-[13px] outline-none"
								/>
							</span>
						</label>
					</div>
					<div className="flex justify-end gap-2">
						<button
							type="button"
							onClick={() => setShowNew(false)}
							className="inline-flex h-9 items-center rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={busy === "create"}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
						>
							{busy === "create" ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							Create and open the builder
						</button>
					</div>
				</form>
			) : null}

			<section className="flex flex-col gap-3" aria-labelledby="your-pages">
				<div className="flex flex-wrap items-baseline gap-x-3">
					<h3 id="your-pages" className="m-0 text-base font-semibold">
						Your pages
					</h3>
					<span className="text-sm text-muted-foreground">
						Add them to the header or footer menu in Appearance.
					</span>
				</div>
				<div className="overflow-x-auto rounded-xl border">
					<table className="w-full min-w-[720px] border-collapse text-sm">
						<thead>
							<tr className="h-10 border-b text-start text-muted-foreground">
								<th className="px-4 text-start font-medium">Page</th>
								<th className="px-4 text-start font-medium">Sections</th>
								<th className="px-4 text-start font-medium">Languages</th>
								<th className="px-4 text-start font-medium">Last edited</th>
								<th className="px-4 text-start font-medium">Status</th>
							</tr>
						</thead>
						<tbody>
							{custom.length ? (
								custom.map((p) => (
									<tr key={p.id} className="border-b last:border-0">
										<td className="px-4 py-3">
											<Link
												to={`/admin/pages/${p.id}`}
												className="flex flex-col no-underline"
											>
												<span className="font-medium text-foreground">
													{p.name}
												</span>
												<span className="font-mono text-xs text-muted-foreground">
													{p.path}
												</span>
											</Link>
										</td>
										<td className="px-4 py-3 text-zinc-600">
											{p.sections} section{p.sections === 1 ? "" : "s"}
											{p.components
												? ` · ${p.components} component${p.components === 1 ? "" : "s"}`
												: ""}
										</td>
										<td className="px-4 py-3">
											<LangChips langs={p.languages} />
										</td>
										<td className="px-4 py-3 text-zinc-600">
											<span className="flex flex-col">
												<span>{p.updatedBy ?? "—"}</span>
												<span className="text-xs text-muted-foreground">
													<LocalDate at={p.updatedAt} />
												</span>
											</span>
										</td>
										<td className="px-4 py-3">
											<span className="flex flex-col items-start gap-1">
												<Pill tone={STATUS[p.status].tone}>
													{p.status === "scheduled" && p.publishAt ? (
														<span>
															Goes live{" "}
															<LocalDate at={p.publishAt} time />
														</span>
													) : (
														STATUS[p.status].label
													)}
												</Pill>
												{p.unpublishedChanges && p.status !== "draft" ? (
													<span className="text-xs text-muted-foreground">
														Unpublished changes
													</span>
												) : null}
											</span>
										</td>
									</tr>
								))
							) : (
								<tr>
									<td
										colSpan={5}
										className="px-4 py-8 text-center text-muted-foreground"
									>
										No pages yet. Make one with New page.
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
				<div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
					<span className="flex items-center gap-1.5">
						<span className="rounded bg-zinc-900 px-1 font-mono text-[10px] font-semibold text-zinc-50">
							ES
						</span>
						All sections written
					</span>
					<span className="flex items-center gap-1.5">
						<span className="rounded border border-amber-400 px-1 font-mono text-[10px] font-semibold text-amber-800">
							HI
						</span>
						Some sections show {d.defaultLocale.toUpperCase()}
					</span>
					<span className="flex items-center gap-1.5">
						<span className="rounded border border-dashed border-zinc-300 px-1 font-mono text-[10px] font-semibold text-zinc-400">
							HE
						</span>
						Not written yet
					</span>
				</div>
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="builtin-pages">
				<div className="flex flex-col gap-1">
					<h3 id="builtin-pages" className="m-0 text-base font-semibold">
						Built-in pages
					</h3>
					<span className="text-sm text-muted-foreground">
						The academy's own pages. Some take your sections; the rest follow your
						template's colors, fonts, header and footer.
					</span>
				</div>
				<ul className="m-0 flex list-none flex-col divide-y rounded-xl border p-0">
					{(Object.keys(BUILTIN_PAGES) as (keyof typeof BUILTIN_PAGES)[]).map((slug) => {
						const b = BUILTIN_PAGES[slug];
						const row = builtin.find((p) => p.slug === slug);
						return (
							<li
								key={slug}
								className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
							>
								<Layers className="size-4 text-zinc-500" aria-hidden="true" />
								<span className="flex min-w-[180px] flex-col">
									<span className="font-medium">{b.name}</span>
									<span className="font-mono text-xs text-muted-foreground">
										{b.path}
									</span>
								</span>
								<span className="flex-1 text-zinc-600">
									{b.what}
									{row && row.sections > 1 ? ` · ${row.sections - 1} added` : ""}
								</span>
								<button
									type="button"
									onClick={() => editBuiltin(slug)}
									disabled={busy === slug}
									className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-60"
								>
									{busy === slug ? (
										<Loader2
											className="size-3.5 animate-spin"
											aria-hidden="true"
										/>
									) : null}
									Edit sections
								</button>
							</li>
						);
					})}
					{[
						{
							name: "Lesson player",
							path: "/courses/…/…",
							what: "Colors and fonts from your template",
							to: "/admin/settings/appearance",
							act: "Appearance",
							icon: Palette,
							show: d.canAppearance,
						},
						{
							name: "Sign in",
							path: "/sign-in",
							what: "Colors, logo and the welcome text",
							to: "/admin/settings/appearance",
							act: "Appearance",
							icon: Palette,
							show: d.canAppearance,
						},
						{
							name: "Certificate and check page",
							path: "/verify/…",
							what: "The certificate design and the call to action",
							to: "/admin/certification/design",
							act: "Certification",
							icon: Award,
							show: d.canCertification,
						},
					].map((b) => (
						<li
							key={b.name}
							className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
						>
							<FileText className="size-4 text-zinc-500" aria-hidden="true" />
							<span className="flex min-w-[180px] flex-col">
								<span className="font-medium">{b.name}</span>
								<span className="font-mono text-xs text-muted-foreground">
									{b.path}
								</span>
							</span>
							<span className="flex-1 text-zinc-600">{b.what}</span>
							{b.show ? (
								<Link
									to={b.to}
									className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
								>
									<b.icon className="size-3.5" aria-hidden="true" />
									{b.act}
								</Link>
							) : null}
						</li>
					))}
				</ul>
				<a
					href="/"
					target="_blank"
					rel="noreferrer"
					className="inline-flex items-center gap-1.5 self-start text-[13px] text-muted-foreground"
				>
					<ExternalLink className="size-3.5" aria-hidden="true" />
					Open the academy
				</a>
			</section>
		</>
	);
}

function LangChips({ langs }: { langs: { code: string; state: "full" | "partial" | "none" }[] }) {
	return (
		<span className="flex gap-1">
			{langs.map((l) => (
				<span
					key={l.code}
					title={
						l.state === "full"
							? `${l.code.toUpperCase()}: all sections written`
							: l.state === "partial"
								? `${l.code.toUpperCase()}: some sections show the default language`
								: `${l.code.toUpperCase()}: not written yet`
					}
					className={cn(
						"rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase",
						l.state === "full"
							? "bg-zinc-900 text-zinc-50"
							: l.state === "partial"
								? "border border-amber-400 text-amber-800"
								: "border border-dashed border-zinc-300 text-zinc-400",
					)}
				>
					{l.code}
				</span>
			))}
		</span>
	);
}
