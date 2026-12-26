import { type Locale, localeDir, localeName } from "@locales/index";
import {
	type FieldDef,
	fieldsFor,
	missingText,
	newSection,
	type PageDoc,
	type PageProblem,
	SECTION_TYPES,
	type SectionDoc,
	type SectionGroup,
	sectionId,
	sectionType,
} from "@server/lib/page-model";
import { type ComponentInfo, componentIds, docProblems } from "@server/lib/page-resolve";
import {
	ArrowLeft,
	Blocks,
	Code,
	Copy,
	ExternalLink,
	Eye,
	EyeOff,
	FileText,
	LayoutGrid,
	Loader2,
	MoreHorizontal,
	Plus,
	Search,
	Settings2,
	Sparkles,
	Trash2,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import {
	DEVICE_WIDTH,
	type Device,
	DevicePicker,
	Field,
	inputClass,
	LanguageTabs,
	MissingLanguageNote,
	Segmented,
	SortableList,
	SwitchRow,
	savedMessage,
	saveLabel,
	textareaClass,
} from "@/components/admin/editor-bits";
import { FieldInput, type PickerData } from "@/components/admin/field-input";
import { LeaveDialog, useLeaveGuard } from "@/components/admin/leave-guard";
import { LocalDate } from "@/components/admin/local-date";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ApiError, api } from "@/lib/api";
import { localizedPath } from "@/lib/paths";
import { usePreviewSender } from "@/lib/preview";
import { cn } from "@/lib/utils";

export interface BuilderPage {
	mode: "page";
	id: string;
	kind: "custom" | "builtin";
	name: string;
	/** The live address. */
	slug: string;
	/** The address as last typed. On a live page it waits for the next publish. */
	draftSlug: string;
	path: string;
	status: "draft" | "published" | "scheduled";
	publishAt: number | null;
	unpublishedChanges: boolean;
	host: string;
	/** Header and footer links to this page, and whether this role may remove them. */
	menuLinks: string[];
	canEditMenus: boolean;
}

export interface BuilderComponent {
	mode: "component";
	id: string;
	name: string;
	usedOn: number;
	/** Live pages that change on save, and pages that use it only in unpublished changes. */
	reach: { live: number; drafts: number };
	/** The page the preview draws the component on. */
	previewPageId: string;
}

export interface BuilderProps {
	target: BuilderPage | BuilderComponent;
	doc: PageDoc;
	locales: Locale[];
	defaultLocale: Locale;
	components: ComponentInfo[];
	pickers: PickerData;
	canCode: boolean;
}

const GROUPS: SectionGroup[] = ["Basic", "Academy", "Marketing", "Advanced"];

const PROBLEM: Record<PageProblem, string> = {
	placeholder: "still has starter text",
	empty: "isn't filled in yet",
	video: "has no video picked, so learners won't see it",
	image: "has no image, so learners won't see it",
	embed: "has no address, so learners won't see it",
	button: "has a button that goes nowhere",
};

const listNames = (names: string[]) =>
	new Intl.ListFormat("en", { type: "conjunction" }).format(names);

const STATUS_PILL = {
	published: "border-success-line bg-success-soft text-success",
	draft: "border-zinc-200 bg-zinc-100 text-zinc-600",
	scheduled: "border-info-line bg-info-soft text-info",
} as const;

/** The page builder: sections on the left, the live page in the middle, settings on the right. */
export function PageBuilder({
	target,
	doc: initialDoc,
	locales,
	defaultLocale,
	components: initialComponents,
	pickers,
	canCode,
}: BuilderProps) {
	const navigate = useNavigate();
	const page = target.mode === "page" ? target : null;
	const [doc, setDoc] = useState<PageDoc>(initialDoc);
	const [name, setName] = useState(target.name);
	const [slug, setSlug] = useState(page?.draftSlug ?? "");
	const [liveSlug, setLiveSlug] = useState(page?.slug ?? "");
	const [selected, setSelected] = useState<string | null>(
		target.mode === "component" ? (initialDoc.sections[0]?.id ?? null) : null,
	);
	const [panel, setPanel] = useState<"library" | "section" | "page">(
		target.mode === "component" ? "section" : initialDoc.sections.length ? "page" : "library",
	);
	const [lang, setLang] = useState<Locale>(defaultLocale);
	const [device, setDevice] = useState<Device>("desktop");
	const [save, setSave] = useState<"saved" | "saving" | "dirty" | "error">("saved");
	const [status, setStatus] = useState(page?.status ?? "draft");
	const [goesLive, setGoesLive] = useState(page?.publishAt ?? null);
	/** Set while asking about unfinished sections: when to publish. */
	const [asking, setAsking] = useState<{ publishAt: string | null } | null>(null);
	const [removeLinks, setRemoveLinks] = useState(true);
	const [changes, setChanges] = useState(page?.unpublishedChanges ?? false);
	const [busy, setBusy] = useState<string | null>(null);
	const [saveAs, setSaveAs] = useState<SectionDoc | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [components, setComponents] = useState(initialComponents);
	const frame = useRef<HTMLIFrameElement>(null);
	const byId = useMemo(() => Object.fromEntries(components.map((c) => [c.id, c])), [components]);
	const fields = useCallback(
		(s: SectionDoc): FieldDef[] => fieldsFor(s, s.componentId ? byId[s.componentId] : null),
		[byId],
	);
	const missing = useMemo(() => {
		const out: Record<string, number> = {};
		for (const l of locales)
			out[l] = doc.sections.filter(
				(s) => !s.hidden && missingText(s, l, defaultLocale, fields(s)),
			).length;
		return out;
	}, [doc, locales, defaultLocale, fields]);
	const problems = useMemo(
		() =>
			docProblems(doc, byId).map(({ section: s, problem }) => ({
				id: s.id,
				label:
					(s.componentId && byId[s.componentId]?.section && byId[s.componentId].name) ||
					(sectionType(s.type)?.name ?? s.type),
				problem,
			})),
		[doc, byId],
	);
	const current = doc.sections.find((s) => s.id === selected) ?? null;

	// The preview draws the unsaved page; in component mode, on the home page.
	const previewPageId = target.mode === "page" ? target.id : target.previewPageId;
	const previewPath =
		target.mode === "page"
			? target.kind === "builtin"
				? target.path
				: `/${slug || target.slug}`
			: "/";
	const previewSrc = `${localizedPath(target.mode === "page" ? (target.kind === "builtin" ? target.path : `/${liveSlug}`) : "/", lang, defaultLocale)}?preview=1`;
	// Components the page uses go with it, so one made here a moment ago draws in the preview.
	const used = useMemo(
		() =>
			Object.fromEntries(
				componentIds(doc)
					.filter((id) => byId[id])
					.map((id) => [id, byId[id]]),
			),
		[doc, byId],
	);
	usePreviewSender(
		frame,
		{ page: { id: previewPageId, doc, components: used }, selected },
		(id) => {
			setSelected(id);
			setPanel("section");
		},
	);

	// Pages save as you go; published pages change only when you publish. Components save on Save.
	const now = JSON.stringify({ doc, name, slug });
	const latest = useRef(now);
	latest.current = now;
	/** What the server has, as last sent. */
	const stored = useRef(now);
	const saving = useRef<Promise<boolean> | null>(null);
	const unsaved = () => stored.current !== latest.current;

	/** Saves what's changed now, one save at a time, so an older one can't land last. */
	function flush(): Promise<boolean> {
		saving.current ??= (async () => {
			try {
				while (unsaved()) {
					const sent = latest.current;
					const { slug: address, ...body } = JSON.parse(sent);
					setSave("saving");
					const saved = await api<{ slug: string }>(`/admin/pages/${target.id}`, {
						method: "PUT",
						body: page?.kind === "custom" ? { ...body, slug: address } : body,
					});
					stored.current = sent;
					setLiveSlug(saved.slug);
					setChanges(true);
				}
				setSave("saved");
				return true;
			} catch (error) {
				setSave("error");
				toast.error(
					error instanceof ApiError && error.code === "address_taken"
						? "Another page already uses that address."
						: error instanceof ApiError && error.code === "address_reserved"
							? "That address belongs to the academy."
							: "Couldn't save. Check your connection.",
				);
				return false;
			} finally {
				saving.current = null;
			}
		})();
		return saving.current;
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: saves when the page's content changes
	useEffect(() => {
		if (!unsaved()) {
			// Typed back to what's saved.
			setSave((s) => (s === "saving" ? s : "saved"));
			return;
		}
		setSave("dirty");
		if (target.mode !== "page") return;
		const timer = setTimeout(flush, 900);
		return () => clearTimeout(timer);
	}, [now]);

	// Leaving saves a page's last edit first. If that fails, or it's a component, it asks.
	const blocker = useLeaveGuard(unsaved);
	const [stuck, setStuck] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each time leaving is stopped
	useEffect(() => {
		if (blocker.state !== "blocked") {
			setStuck(false);
			return;
		}
		if (target.mode !== "page") setStuck(true);
		else void flush().then((ok) => (ok ? blocker.proceed() : setStuck(true)));
	}, [blocker.state]);

	const change = (id: string, patch: (s: SectionDoc) => Partial<SectionDoc>) =>
		setDoc((d) => ({
			...d,
			sections: d.sections.map((s) => (s.id === id ? { ...s, ...patch(s) } : s)),
		}));
	const update = (id: string, patch: Partial<SectionDoc>) => change(id, () => patch);
	/** Changes the section as it is by then: an upload can end after more was typed. */
	const setValue = (id: string, field: FieldDef, value: unknown) =>
		change(id, (s) => {
			if (!field.perLanguage) return { data: { ...s.data, [field.key]: value } };
			const text = { ...(s.text[lang] ?? {}) };
			if (value === "" || value == null || (Array.isArray(value) && !value.length))
				delete text[field.key];
			else text[field.key] = value;
			const all = { ...s.text, [lang]: text };
			if (!Object.keys(text).length) delete all[lang];
			return { text: all };
		});

	function addSection(type: string, componentId?: string) {
		const s = newSection(type);
		if (componentId) s.componentId = componentId;
		const comp = componentId ? byId[componentId] : null;
		if (comp?.kind === "code") {
			// Start with the field names, so the editor sees what to fill in.
			const text: Record<string, unknown> = {};
			for (const f of comp.fields)
				if (f.perLanguage && f.type === "text") text[f.key] = f.label;
			if (Object.keys(text).length) s.text = { [defaultLocale]: text };
		}
		setDoc((d) => {
			const at = selected ? d.sections.findIndex((x) => x.id === selected) : -1;
			const next = [...d.sections];
			next.splice(at === -1 ? next.length : at + 1, 0, s);
			return { ...d, sections: next };
		});
		setSelected(s.id);
		setPanel("section");
	}

	function duplicate(s: SectionDoc) {
		const copy = { ...structuredClone(s), id: sectionId() };
		setDoc((d) => {
			const at = d.sections.findIndex((x) => x.id === s.id);
			const next = [...d.sections];
			next.splice(at + 1, 0, copy);
			return { ...d, sections: next };
		});
		setSelected(copy.id);
	}

	function remove(s: SectionDoc) {
		setDoc((d) => ({ ...d, sections: d.sections.filter((x) => x.id !== s.id) }));
		setSelected(null);
		setPanel("library");
	}

	/** Publishes, or first asks about sections that aren't finished. */
	function askToPublish(publishAt: string | null) {
		if (problems.length) setAsking({ publishAt });
		else void publish(publishAt);
	}

	async function publish(publishAt: string | null) {
		if (target.mode !== "page") return;
		setAsking(null);
		setBusy("publish");
		try {
			if (!(await flush())) return;
			const done = await api<{ slug: string; menuLinks: number }>(
				`/admin/pages/${target.id}/publish`,
				{
					method: "POST",
					body: { publishAt: publishAt ? new Date(publishAt).toISOString() : null },
				},
			);
			setLiveSlug(done.slug);
			setChanges(unsaved());
			const later = Boolean(publishAt && new Date(publishAt).getTime() > Date.now());
			setStatus(later ? "scheduled" : "published");
			setGoesLive(later ? new Date(publishAt!).getTime() : null);
			const behind = locales.filter((l) => missing[l]).map((l) => localeName(l));
			toast.success(
				later
					? "Scheduled. It goes live then."
					: behind.length
						? "Published. Learners see it within a minute."
						: "Published in every language. Learners see it within a minute.",
				{
					description:
						[
							behind.length
								? `${listNames(behind)} still ${behind.length === 1 ? "shows" : "show"} ${localeName(defaultLocale)} text in some sections.`
								: "",
							done.menuLinks
								? `Updated ${done.menuLinks} menu link${done.menuLinks === 1 ? "" : "s"} to the new address.`
								: "",
						]
							.filter(Boolean)
							.join(" ") || undefined,
				},
			);
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "address_taken"
					? "Another page or share link already uses that address."
					: "Couldn't publish.",
			);
		} finally {
			setBusy(null);
		}
	}

	async function saveComponent() {
		if (target.mode !== "component" || !doc.sections[0]) return;
		setBusy("save");
		const sent = now;
		try {
			const res = await api<{ pagesUpdated: number }>(`/admin/components/${target.id}`, {
				method: "PUT",
				body: { name, section: doc.sections[0] },
			});
			stored.current = sent;
			setSave(unsaved() ? "dirty" : "saved");
			toast.success(savedMessage(res.pagesUpdated, target.reach.drafts));
		} catch {
			toast.error("Couldn't save the component.");
		} finally {
			setBusy(null);
		}
	}

	async function pageAction(action: "unpublish" | "duplicate" | "delete") {
		if (target.mode !== "page") return;
		setBusy(action);
		try {
			if (action === "delete") {
				const links = target.menuLinks.length && target.canEditMenus && removeLinks;
				await api(`/admin/pages/${target.id}${links ? "?links=remove" : ""}`, {
					method: "DELETE",
				});
				// Nothing left to save.
				stored.current = latest.current;
				toast.success("Page deleted.");
				navigate("/admin/settings/pages");
			} else if (action === "duplicate") {
				if (!(await flush())) return;
				const res = await api<{ id: string }>(`/admin/pages/${target.id}/duplicate`, {
					method: "POST",
				});
				navigate(`/admin/pages/${res.id}`);
			} else {
				await api(`/admin/pages/${target.id}/unpublish`, { method: "POST" });
				setStatus("draft");
				toast.success("Taken offline. It's a draft again.");
			}
		} catch {
			toast.error("That didn't work. Try again.");
		} finally {
			setBusy(null);
			setConfirmDelete(false);
		}
	}

	const back = target.mode === "page" ? "/admin/settings/pages" : "/admin/settings/components";
	const langName = localeName(lang);
	const defName = localeName(defaultLocale);
	const statusLabel =
		status === "scheduled" && goesLive ? (
			<>
				Goes live <LocalDate at={goesLive} time />
			</>
		) : (
			{ published: "Published", draft: "Draft", scheduled: "Scheduled" }[status]
		);

	return (
		<div className="flex h-svh flex-col bg-zinc-50">
			<LeaveDialog blocker={blocker} open={stuck}>
				{target.mode === "page"
					? "Your last change couldn't be saved. It will be lost."
					: "Your changes to this component will be lost."}
			</LeaveDialog>
			<header className="flex h-14 shrink-0 items-center gap-3 border-b bg-white px-4">
				<Link
					to={back}
					aria-label={target.mode === "page" ? "Back to Pages" : "Back to Components"}
					className="flex size-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100"
				>
					<ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
				</Link>
				<div className="flex min-w-0 flex-col leading-tight">
					<span className="truncate text-[15px] font-semibold">{name || "Untitled"}</span>
					<span className="truncate font-mono text-xs text-muted-foreground">
						{target.mode === "page"
							? previewPath
							: `Component · used on ${target.usedOn} page${target.usedOn === 1 ? "" : "s"}`}
					</span>
				</div>
				{page ? (
					<span
						className={cn(
							"rounded-md border px-2 py-0.5 text-xs font-medium",
							STATUS_PILL[status],
						)}
					>
						{statusLabel}
					</span>
				) : null}
				<span className="text-xs text-muted-foreground" aria-live="polite">
					{save === "saving"
						? "Saving…"
						: save === "error"
							? "Not saved"
							: save === "dirty"
								? target.mode === "page"
									? "Editing…"
									: "Unsaved changes"
								: target.mode === "page"
									? "Saved"
									: ""}
				</span>
				<span className="flex-1" />
				<LanguageTabs locales={locales} value={lang} onChange={setLang} missing={missing} />
				<DevicePicker value={device} onChange={setDevice} tablet={false} />
				{page ? (
					<>
						<a
							href={previewSrc}
							target="_blank"
							rel="noreferrer"
							className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							<ExternalLink className="size-3.5" aria-hidden="true" />
							Preview
						</a>
						<PublishButton
							busy={busy === "publish"}
							scheduled={page.kind === "custom"}
							disabled={!changes && status === "published" && save === "saved"}
							onPublish={askToPublish}
						/>
						{page.kind === "custom" ? (
							<DropdownMenu>
								<DropdownMenuTrigger
									aria-label="More"
									className="flex size-8 items-center justify-center rounded-lg border bg-white hover:bg-zinc-50"
								>
									<MoreHorizontal className="size-4" aria-hidden="true" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem onSelect={() => pageAction("duplicate")}>
										<Copy className="size-4" aria-hidden="true" />
										Duplicate page
									</DropdownMenuItem>
									{status !== "draft" ? (
										<DropdownMenuItem onSelect={() => pageAction("unpublish")}>
											<EyeOff className="size-4" aria-hidden="true" />
											Take offline
										</DropdownMenuItem>
									) : null}
									<DropdownMenuSeparator />
									<DropdownMenuItem
										variant="destructive"
										onSelect={() => setConfirmDelete(true)}
									>
										<Trash2 className="size-4" aria-hidden="true" />
										Delete page
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						) : null}
					</>
				) : (
					<button
						type="button"
						onClick={saveComponent}
						disabled={busy === "save" || save === "saved"}
						className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
					>
						{busy === "save" ? (
							<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
						) : null}
						{saveLabel(target.mode === "component" ? target.reach.live : 0)}
					</button>
				)}
			</header>
			<div className="flex min-h-0 flex-1">
				<aside className="flex w-[260px] shrink-0 flex-col border-e bg-white max-lg:w-[220px]">
					<div className="flex items-center justify-between px-4 pb-2 pt-4">
						<span className="text-[13px] font-semibold">Sections</span>
						{target.mode === "page" ? (
							<span className="text-xs text-muted-foreground">Drag to reorder</span>
						) : null}
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
						<SortableList
							label="Sections"
							items={doc.sections}
							onChange={(sections) => setDoc((d) => ({ ...d, sections }))}
							render={(s) => {
								const def = sectionType(s.type);
								const comp = s.componentId ? byId[s.componentId] : null;
								const on = selected === s.id && panel === "section";
								const miss = missingText(s, lang, defaultLocale, fields(s));
								return (
									<span
										className={cn(
											"flex h-9 items-center gap-1.5 rounded-lg border px-2 text-[13px]",
											on ? "border-[#2563EB] bg-[#EFF6FF]" : "bg-white",
										)}
									>
										<button
											type="button"
											onClick={() => {
												setSelected(s.id);
												setPanel("section");
											}}
											className={cn(
												"flex min-w-0 flex-1 items-center gap-1.5 text-start",
												s.hidden && "text-zinc-400",
											)}
										>
											{comp ? (
												<Blocks
													className="size-3.5 shrink-0 text-violet-600"
													aria-label="Shared component"
												/>
											) : null}
											<span className="truncate">
												{comp?.name ?? def?.name ?? s.type}
											</span>
											{miss ? (
												<span
													className="size-1.5 shrink-0 rounded-full bg-amber-500"
													title={`No ${langName} text yet`}
												/>
											) : null}
										</button>
										<button
											type="button"
											aria-label={s.hidden ? "Show section" : "Hide section"}
											aria-pressed={!s.hidden}
											onClick={() =>
												update(s.id, { hidden: !s.hidden || undefined })
											}
											className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
										>
											{s.hidden ? (
												<EyeOff className="size-3.5" aria-hidden="true" />
											) : (
												<Eye className="size-3.5" aria-hidden="true" />
											)}
										</button>
									</span>
								);
							}}
						/>
						{target.mode === "page" ? (
							<button
								type="button"
								onClick={() => setPanel("library")}
								className={cn(
									"mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed text-[13px] font-medium",
									panel === "library"
										? "border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]"
										: "text-zinc-600 hover:bg-zinc-50",
								)}
							>
								<Plus className="size-3.5" aria-hidden="true" />
								Add section
							</button>
						) : null}
					</div>
					<div className="flex flex-col gap-2 border-t p-3 text-xs text-muted-foreground">
						{target.mode === "page" ? (
							<button
								type="button"
								onClick={() => setPanel("page")}
								className={cn(
									"flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium text-foreground",
									panel === "page" ? "border-zinc-900" : "hover:bg-zinc-50",
								)}
							>
								<Settings2 className="size-3.5" aria-hidden="true" />
								Page settings
							</button>
						) : null}
						<span className="flex items-start gap-1.5">
							<Blocks
								className="mt-px size-3.5 shrink-0 text-violet-600"
								aria-hidden="true"
							/>
							is a shared component. A dot means text is missing in the language
							you're viewing.
						</span>
					</div>
				</aside>
				<main className="flex min-w-0 flex-1 flex-col items-center overflow-auto p-5 max-md:p-2">
					<div
						className="flex h-full min-h-[560px] w-full flex-col overflow-hidden rounded-xl border bg-white shadow-sm"
						style={{ maxWidth: DEVICE_WIDTH[device] }}
					>
						<div className="flex h-8 shrink-0 items-center gap-2 border-b bg-zinc-50 px-3 text-xs text-muted-foreground">
							<span className="truncate">
								Showing {langName} · header and footer from Appearance
							</span>
						</div>
						<iframe
							ref={frame}
							key={previewSrc}
							src={previewSrc}
							title="Preview of the page"
							className="min-h-0 w-full flex-1 border-0"
						/>
					</div>
				</main>
				<aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-s bg-white max-lg:w-[300px]">
					{panel === "library" && target.mode === "page" ? (
						<Library
							components={components}
							canCode={canCode}
							onAdd={addSection}
							onClose={() => setPanel("page")}
						/>
					) : panel === "page" && page ? (
						<PageSettings
							page={page}
							doc={doc}
							setDoc={setDoc}
							name={name}
							setName={setName}
							slug={slug}
							setSlug={setSlug}
							moving={status !== "draft" && slug !== liveSlug}
							lang={lang}
							langName={langName}
							defaultLocale={defaultLocale}
						/>
					) : current ? (
						<SectionSettings
							key={current.id}
							section={current}
							fields={fields(current)}
							component={current.componentId ? byId[current.componentId] : null}
							lang={lang}
							langName={langName}
							defName={defName}
							defaultLocale={defaultLocale}
							pickers={pickers}
							canCode={canCode}
							componentMode={target.mode === "component"}
							componentName={target.mode === "component" ? name : undefined}
							setComponentName={target.mode === "component" ? setName : undefined}
							onValue={(f, v) => setValue(current.id, f, v)}
							onUpdate={(patch) => update(current.id, patch)}
							onClose={() => {
								setSelected(null);
								setPanel(target.mode === "page" ? "library" : "section");
							}}
							onDuplicate={() => duplicate(current)}
							onRemove={() => remove(current)}
							onSaveAs={() => setSaveAs(current)}
						/>
					) : (
						<p className="m-0 p-6 text-sm text-muted-foreground">
							Pick a section on the left, or in the preview.
						</p>
					)}
				</aside>
			</div>
			<SaveAsDialog
				section={saveAs}
				onClose={() => setSaveAs(null)}
				onSaved={(id, compName) => {
					if (!saveAs) return;
					setComponents((list) => [
						...list,
						{
							id,
							kind: "section",
							name: compName,
							html: "",
							css: "",
							fields: [],
							section: saveAs,
						},
					]);
					update(saveAs.id, { type: "component", componentId: id, data: {}, text: {} });
					setSaveAs(null);
				}}
			/>
			<Dialog open={Boolean(asking)} onOpenChange={(open) => !open && setAsking(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Some sections aren't finished</DialogTitle>
						<DialogDescription>
							Pick one to fix it, or publish the page as it is.
						</DialogDescription>
					</DialogHeader>
					<ul className="m-0 flex max-h-72 list-none flex-col gap-1.5 overflow-y-auto p-0">
						{problems.map((p) => (
							<li key={`${p.id}-${p.problem}`}>
								<button
									type="button"
									onClick={() => {
										setAsking(null);
										setSelected(p.id);
										setPanel("section");
									}}
									className="w-full rounded-lg border px-3 py-2 text-start text-[13px] hover:bg-zinc-50"
								>
									<span className="font-medium">{p.label}</span>{" "}
									{PROBLEM[p.problem]}
								</button>
							</li>
						))}
					</ul>
					<DialogFooter>
						<button
							type="button"
							onClick={() => asking && publish(asking.publishAt)}
							className="inline-flex h-9 items-center rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
						>
							{asking?.publishAt ? "Schedule anyway" : "Publish anyway"}
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Delete {name}?</DialogTitle>
						<DialogDescription>
							It goes offline in every language and can't be brought back.
						</DialogDescription>
					</DialogHeader>
					{page?.menuLinks.length ? (
						<div className="flex flex-col gap-2 rounded-lg border bg-zinc-50 px-3 py-2.5 text-[13px]">
							<span className="font-medium">These links lead to this page:</span>
							<ul className="m-0 flex flex-col gap-0.5 ps-4">
								{page.menuLinks.map((l) => (
									<li key={l}>{l}</li>
								))}
							</ul>
							{page.canEditMenus ? (
								<SwitchRow
									label="Remove them too"
									checked={removeLinks}
									onChange={setRemoveLinks}
								/>
							) : (
								<span className="text-muted-foreground">
									They'll stop working. Ask an Owner or Admin to remove them in
									Appearance.
								</span>
							)}
						</div>
					) : null}
					<DialogFooter>
						<button
							type="button"
							onClick={() => pageAction("delete")}
							disabled={busy === "delete"}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
						>
							{busy === "delete" ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							Delete page
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

function PublishButton({
	busy,
	scheduled,
	disabled,
	onPublish,
}: {
	busy: boolean;
	scheduled: boolean;
	disabled: boolean;
	onPublish: (at: string | null) => void;
}) {
	const [at, setAt] = useState("");
	return (
		<span className="flex">
			<button
				type="button"
				onClick={() => onPublish(null)}
				disabled={busy || disabled}
				className={cn(
					"inline-flex h-8 items-center gap-1.5 bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50",
					scheduled ? "rounded-s-lg" : "rounded-lg",
				)}
			>
				{busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
				Publish
			</button>
			{scheduled ? (
				<Popover>
					<PopoverTrigger
						aria-label="Schedule"
						className="inline-flex h-8 items-center rounded-e-lg border-s border-zinc-700 bg-zinc-900 px-2 text-zinc-50 hover:bg-zinc-800"
					>
						<span className="text-xs">▾</span>
					</PopoverTrigger>
					<PopoverContent align="end" className="flex w-72 flex-col gap-3">
						<span className="text-sm font-medium">Go live later</span>
						<input
							type="datetime-local"
							aria-label="Go live at"
							className={inputClass}
							value={at}
							onChange={(e) => setAt(e.target.value)}
						/>
						<button
							type="button"
							disabled={!at || busy}
							onClick={() => onPublish(at)}
							className="inline-flex h-8 items-center justify-center rounded-lg bg-zinc-900 text-[13px] font-medium text-zinc-50 disabled:opacity-50"
						>
							Schedule
						</button>
						<span className="text-xs text-muted-foreground">
							In your browser's time zone.
						</span>
					</PopoverContent>
				</Popover>
			) : null}
		</span>
	);
}

function Library({
	components,
	canCode,
	onAdd,
	onClose,
}: {
	components: ComponentInfo[];
	canCode: boolean;
	onAdd: (type: string, componentId?: string) => void;
	onClose: () => void;
}) {
	const [q, setQ] = useState("");
	const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
	const groups = GROUPS.map((g) => ({
		g,
		items: SECTION_TYPES.filter(
			(t) =>
				t.group === g &&
				t.type !== "component" &&
				(!t.codeOnly || canCode) &&
				(match(t.name) || match(t.description)),
		),
	}));
	const own = components.filter((c) => match(c.name));
	const icon = (g: SectionGroup) =>
		g === "Basic"
			? FileText
			: g === "Academy"
				? Sparkles
				: g === "Marketing"
					? LayoutGrid
					: Code;
	return (
		<div className="flex flex-col">
			<div className="flex items-center justify-between border-b px-4 py-3">
				<span className="text-sm font-semibold">Add a section</span>
				<button
					type="button"
					aria-label="Close"
					onClick={onClose}
					className="flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
				>
					<X className="size-4" aria-hidden="true" />
				</button>
			</div>
			<div className="p-3">
				<label className="flex h-9 items-center gap-2 rounded-lg border px-2.5 text-sm">
					<Search className="size-4 text-zinc-400" aria-hidden="true" />
					<input
						className="min-w-0 flex-1 outline-none"
						placeholder="Search sections"
						value={q}
						onChange={(e) => setQ(e.target.value)}
						aria-label="Search sections"
					/>
				</label>
			</div>
			<div className="flex flex-col gap-4 px-3 pb-6">
				{groups.slice(0, 3).map(({ g, items }) =>
					items.length ? (
						<LibGroup
							key={g}
							title={g}
							items={items.map((t) => ({
								key: t.type,
								name: t.name,
								d: t.description,
								onAdd: () => onAdd(t.type),
							}))}
							Icon={icon(g)}
						/>
					) : null,
				)}
				{own.length ? (
					<div className="flex flex-col gap-2">
						<span className="flex items-center justify-between text-xs font-medium text-muted-foreground">
							Your components
							<Link
								to="/admin/settings/components"
								className="text-xs font-medium text-link"
							>
								Manage
							</Link>
						</span>
						<div className="grid grid-cols-2 gap-2">
							{own.map((c) => (
								<button
									key={c.id}
									type="button"
									onClick={() => onAdd("component", c.id)}
									className="flex flex-col items-start gap-1 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 text-start hover:border-violet-400"
								>
									<Blocks className="size-4 text-violet-600" aria-hidden="true" />
									<span className="text-[13px] font-medium">{c.name}</span>
									<span className="text-xs text-muted-foreground">
										{c.kind === "code"
											? c.id.startsWith("repo:")
												? "Code · from the repo"
												: "Code"
											: "Section"}
									</span>
								</button>
							))}
						</div>
					</div>
				) : null}
				{groups.slice(3).map(({ g, items }) =>
					items.length ? (
						<LibGroup
							key={g}
							title={g}
							items={items.map((t) => ({
								key: t.type,
								name: t.name,
								d: t.description,
								onAdd: () => onAdd(t.type),
							}))}
							Icon={icon(g)}
						/>
					) : null,
				)}
			</div>
		</div>
	);
}

function LibGroup({
	title,
	items,
	Icon,
}: {
	title: string;
	items: { key: string; name: string; d: string; onAdd: () => void }[];
	Icon: typeof FileText;
}) {
	return (
		<div className="flex flex-col gap-2">
			<span className="text-xs font-medium text-muted-foreground">{title}</span>
			<div className="grid grid-cols-2 gap-2">
				{items.map((i) => (
					<button
						key={i.key}
						type="button"
						onClick={i.onAdd}
						className="flex flex-col items-start gap-1 rounded-lg border p-2.5 text-start hover:border-zinc-400"
					>
						<Icon className="size-4 text-zinc-500" aria-hidden="true" />
						<span className="text-[13px] font-medium">{i.name}</span>
						<span className="text-xs leading-snug text-muted-foreground">{i.d}</span>
					</button>
				))}
			</div>
		</div>
	);
}

function PageSettings({
	page,
	doc,
	setDoc,
	name,
	setName,
	slug,
	setSlug,
	moving,
	lang,
	langName,
	defaultLocale,
}: {
	page: BuilderPage;
	doc: PageDoc;
	setDoc: React.Dispatch<React.SetStateAction<PageDoc>>;
	name: string;
	setName: (v: string) => void;
	slug: string;
	setSlug: (v: string) => void;
	/** A live page whose new address waits for the next publish. */
	moving: boolean;
	lang: Locale;
	langName: string;
	defaultLocale: Locale;
}) {
	const setText = (key: "title" | "description", v: string) =>
		setDoc((d) => {
			const next = { ...d[key] };
			if (v) next[lang] = v;
			else delete next[lang];
			return { ...d, [key]: next };
		});
	const fb = (key: "title" | "description") =>
		lang === defaultLocale ? "" : (doc[key][defaultLocale] ?? "");
	return (
		<div className="flex flex-col gap-4 p-4">
			<span className="text-sm font-semibold">Page settings</span>
			{page.kind === "custom" ? (
				<>
					<Field
						label="Page name"
						htmlFor="page-name"
						hint="For you and your team, in the admin."
					>
						<input
							id="page-name"
							className={inputClass}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>
					<Field
						label="Address"
						htmlFor="page-slug"
						hint={
							moving
								? `Changes when you publish. Then the old address leads here, and menu links are updated.`
								: undefined
						}
					>
						<span className="flex h-9 items-center overflow-hidden rounded-lg border text-sm">
							<span className="flex h-full items-center border-e bg-zinc-50 px-2 text-xs text-muted-foreground">
								{page.host}/
							</span>
							<input
								id="page-slug"
								className="h-full min-w-0 flex-1 px-2 font-mono text-[13px] outline-none"
								value={slug}
								onChange={(e) =>
									setSlug(
										e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
									)
								}
							/>
						</span>
					</Field>
				</>
			) : null}
			<Field
				label={`Title · ${langName}`}
				htmlFor="page-title"
				hint="In the browser tab and search results."
			>
				<input
					id="page-title"
					dir={localeDir(lang)}
					className={inputClass}
					value={doc.title[lang] ?? ""}
					placeholder={fb("title") || name}
					onChange={(e) => setText("title", e.target.value)}
				/>
			</Field>
			<Field
				label={`Description · ${langName}`}
				htmlFor="page-desc"
				hint="Shown under the title in search results and link previews."
			>
				<textarea
					id="page-desc"
					dir={localeDir(lang)}
					className={textareaClass}
					value={doc.description[lang] ?? ""}
					placeholder={fb("description")}
					onChange={(e) => setText("description", e.target.value)}
				/>
			</Field>
		</div>
	);
}

function SectionSettings({
	section,
	fields,
	component,
	lang,
	langName,
	defName,
	defaultLocale,
	pickers,
	canCode,
	componentMode,
	componentName,
	setComponentName,
	onValue,
	onUpdate,
	onClose,
	onDuplicate,
	onRemove,
	onSaveAs,
}: {
	section: SectionDoc;
	fields: FieldDef[];
	component: ComponentInfo | null;
	lang: Locale;
	langName: string;
	defName: string;
	defaultLocale: Locale;
	pickers: PickerData;
	canCode: boolean;
	componentMode: boolean;
	componentName?: string;
	setComponentName?: (v: string) => void;
	onValue: (f: FieldDef, v: unknown) => void;
	onUpdate: (patch: Partial<SectionDoc>) => void;
	onClose: () => void;
	onDuplicate: () => void;
	onRemove: () => void;
	onSaveAs: () => void;
}) {
	const def = sectionType(section.type);
	const shared = component?.kind === "section";
	const locked = def?.locked;
	const codeOnly = def?.codeOnly && !canCode;
	const missing = missingText(section, lang, defaultLocale, fields);
	const style = section.style;
	const seg = <K extends keyof typeof style>(
		key: K,
		label: string,
		options: { value: (typeof style)[K]; label: string }[],
	) => (
		<div className="flex items-center justify-between gap-3">
			<span className="text-[13px]">{label}</span>
			<Segmented
				size="sm"
				label={label}
				value={style[key]}
				options={options}
				onChange={(v) => onUpdate({ style: { ...style, [key]: v } })}
			/>
		</div>
	);
	return (
		<div className="flex flex-col">
			<div className="flex items-start justify-between gap-2 border-b px-4 py-3">
				<span className="flex flex-col">
					<span className="text-sm font-semibold">
						{component?.name ?? def?.name ?? section.type}
					</span>
					<span className="text-xs text-muted-foreground">
						{component ? "Component" : locked ? "Built in" : "Section"} · editing{" "}
						{langName}
					</span>
				</span>
				{!componentMode ? (
					<button
						type="button"
						aria-label="Close"
						onClick={onClose}
						className="flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
					>
						<X className="size-4" aria-hidden="true" />
					</button>
				) : null}
			</div>
			<div className="flex flex-col gap-5 p-4">
				{componentMode && setComponentName ? (
					<Field label="Component name" htmlFor="comp-name">
						<input
							id="comp-name"
							className={inputClass}
							value={componentName}
							onChange={(e) => setComponentName(e.target.value)}
						/>
					</Field>
				) : null}
				{shared ? (
					<div className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2.5 text-[13px] text-violet-900">
						A shared component. Its text and style are the same on every page that uses
						it.
						<Link
							to={`/admin/components/${component!.id}`}
							className="self-start text-xs font-medium text-violet-700 underline"
						>
							Edit the component
						</Link>
					</div>
				) : codeOnly ? (
					<p className="m-0 rounded-lg border bg-zinc-50 px-3 py-2.5 text-[13px] text-muted-foreground">
						Custom HTML. Owners and admins can change it.
					</p>
				) : (
					<>
						{missing ? (
							<MissingLanguageNote
								language={langName}
								defaultLanguage={defName}
								onCopy={() =>
									onUpdate({
										text: {
											...section.text,
											[lang]: {
												...(section.text[defaultLocale] ?? {}),
												...(section.text[lang] ?? {}),
											},
										},
									})
								}
							/>
						) : null}
						{fields.length ? (
							<div className="flex flex-col gap-3.5">
								<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
									Content
								</span>
								{fields.map((f) => {
									const id = `f-${section.id}-${f.key}`;
									const value = f.perLanguage
										? section.text[lang]?.[f.key]
										: section.data[f.key];
									return (
										<Field
											key={f.key}
											label={
												f.perLanguage ? `${f.label} · ${langName}` : f.label
											}
											htmlFor={id}
											hint={f.help}
										>
											<FieldInput
												id={id}
												dir={f.perLanguage ? localeDir(lang) : undefined}
												field={f}
												value={value}
												fallback={
													f.perLanguage && lang !== defaultLocale
														? section.text[defaultLocale]?.[f.key]
														: undefined
												}
												onChange={(v) => onValue(f, v)}
												pickers={pickers}
											/>
										</Field>
									);
								})}
							</div>
						) : locked ? (
							<p className="m-0 text-[13px] text-muted-foreground">
								The page's own content. Move it, or add sections around it.
							</p>
						) : null}
					</>
				)}
				{!locked && !shared ? (
					<div className="flex flex-col gap-2.5">
						<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Style
						</span>
						{seg("bg", "Background", [
							{ value: "none", label: "None" },
							{ value: "soft", label: "Soft" },
							{ value: "accent", label: "Accent" },
							{ value: "dark", label: "Dark" },
						])}
						{seg("width", "Width", [
							{ value: "normal", label: "Normal" },
							{ value: "wide", label: "Wide" },
							{ value: "full", label: "Full" },
						])}
						{seg("spacing", "Spacing", [
							{ value: "s", label: "S" },
							{ value: "m", label: "M" },
							{ value: "l", label: "L" },
						])}
						{seg("align", "Align", [
							{ value: "left", label: "Left" },
							{ value: "center", label: "Center" },
						])}
					</div>
				) : null}
				{!componentMode ? (
					<div className="flex flex-col">
						<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Who sees it
						</span>
						<SwitchRow
							label="Show on desktop"
							checked={section.show.desktop}
							onChange={(v) => onUpdate({ show: { ...section.show, desktop: v } })}
						/>
						<SwitchRow
							label="Show on phones"
							checked={section.show.phone}
							onChange={(v) => onUpdate({ show: { ...section.show, phone: v } })}
						/>
						<SwitchRow
							label="Only for signed-in learners"
							checked={section.show.signedIn}
							onChange={(v) => onUpdate({ show: { ...section.show, signedIn: v } })}
						/>
					</div>
				) : null}
				{!componentMode && !locked ? (
					<div className="flex flex-wrap gap-2 border-t pt-4">
						{!component && !codeOnly && section.type !== "html" ? (
							<button
								type="button"
								onClick={onSaveAs}
								className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium hover:bg-zinc-50"
							>
								<Blocks className="size-3.5" aria-hidden="true" />
								Save as component
							</button>
						) : null}
						<button
							type="button"
							onClick={onDuplicate}
							className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium hover:bg-zinc-50"
						>
							<Copy className="size-3.5" aria-hidden="true" />
							Duplicate
						</button>
						{!codeOnly ? (
							<button
								type="button"
								onClick={onRemove}
								className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium text-red-700 hover:bg-red-50"
							>
								<Trash2 className="size-3.5" aria-hidden="true" />
								Remove
							</button>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}

function SaveAsDialog({
	section,
	onClose,
	onSaved,
}: {
	section: SectionDoc | null;
	onClose: () => void;
	onSaved: (id: string, name: string) => void;
}) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (!section) return;
		setBusy(true);
		try {
			const res = await api<{ id: string }>("/admin/components", {
				method: "POST",
				body: { kind: "section", name, section },
			});
			toast.success(`${name} is in your components. Use it on any page.`);
			onSaved(res.id, name);
			setName("");
		} catch {
			toast.error("Couldn't save the component.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog open={Boolean(section)} onOpenChange={(o) => !o && onClose()}>
			<DialogContent>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<DialogHeader>
						<DialogTitle>Save as component</DialogTitle>
						<DialogDescription>
							Use it on other pages. When you change it, it changes everywhere it's
							used.
						</DialogDescription>
					</DialogHeader>
					<Field label="Name" htmlFor="component-name">
						<input
							id="component-name"
							required
							maxLength={60}
							className={inputClass}
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="Partner logos"
						/>
					</Field>
					<DialogFooter>
						<button
							type="submit"
							disabled={busy || !name.trim()}
							className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
						>
							{busy ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							Save component
						</button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
