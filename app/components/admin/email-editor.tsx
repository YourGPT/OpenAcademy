import { type Locale, localeName } from "@locales/index";
import {
	BLOCKS,
	type BlockField,
	type BlockType,
	blockDef,
	EMAIL_LIMITS,
	type EmailBlock,
	type EmailBrand,
	type EmailDoc,
	type EmailKind,
	type EmailProblem,
	type EmailVar,
	emailDef,
	emailProblems,
	emailVars,
	fieldLimit,
	newBlock,
	sampleVars,
} from "@server/lib/email-model";
import { renderEmail } from "@server/lib/email-render";
import {
	ArrowLeft,
	Columns2,
	Copy,
	Heading,
	Image,
	KeyRound,
	type LucideIcon,
	Minus,
	MousePointerClick,
	MoveVertical,
	Plus,
	RotateCcw,
	Send,
	Settings2,
	Sparkle,
	TextQuote,
	Trash2,
	Type,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker } from "react-router";
import { toast } from "sonner";
import { buttonClass, Pill } from "@/components/admin/bits";
import {
	DEVICE_WIDTH,
	type Device,
	DevicePicker,
	Field,
	ImageInput,
	inputClass,
	LanguageTabs,
	MissingLanguageNote,
	Segmented,
	SortableList,
	textareaClass,
} from "@/components/admin/editor-bits";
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

const ICONS: Record<BlockType, LucideIcon> = {
	logo: Sparkle,
	heading: Heading,
	text: Type,
	button: MousePointerClick,
	code: KeyRound,
	image: Image,
	quote: TextQuote,
	columns: Columns2,
	divider: Minus,
	spacer: MoveVertical,
};

export interface EmailEditorProps {
	kind: EmailKind;
	/** The edited template, or null while the email is the built-in one. */
	saved: EmailDoc | null;
	builtIn: EmailDoc;
	brand: EmailBrand;
	enabled: boolean;
	logo: string | null;
	academy: string;
	origin: string;
	me: string;
	defaultLocale: Locale;
	languages: {
		code: Locale;
		dir: "ltr" | "rtl";
		unsubscribeReason: string;
		unsubscribe: string;
	}[];
}

/** What's wrong, in words. */
function problemText(p: EmailProblem): string {
	switch (p.code) {
		case "subject_required":
			return `Write a subject in ${localeName(p.detail as Locale)}, the default language.`;
		case "unknown_variable":
			return `{${p.detail}} isn't a variable of this email.`;
		case "bad_link":
			return p.detail
				? `“${p.detail}” isn't a link. Use {link} or an https:// address.`
				: "The button needs a link. Use {link} or an https:// address.";
		case "bad_image":
			return "Use a PNG, JPEG or GIF image. SVG doesn't show in most email apps.";
		case "code_required":
			return "This email needs the Sign-in code block.";
		case "code_in_subject":
			return `Keep {code} in the ${localeName(p.detail as Locale)} subject, so it shows in the notification.`;
		case "link_required":
			return "This email needs a button that opens {link}, with a label in the default language.";
		case "too_long":
			return `${p.detail}${p.locale ? ` in ${localeName(p.locale as Locale)}` : ""} is too long. The limit is ${p.max?.toLocaleString("en")} characters.`;
		case "too_many_blocks":
			return `An email can have up to ${p.max} blocks. Remove some.`;
	}
}

export function EmailEditor(p: EmailEditorProps) {
	const def = emailDef(p.kind);
	const locales = p.languages.map((l) => l.code);
	const [savedDoc, setSavedDoc] = useState(p.saved);
	const [doc, setDoc] = useState<EmailDoc>(p.saved ?? p.builtIn);
	const [lang, setLang] = useState<Locale>(p.defaultLocale);
	const [device, setDevice] = useState<Device>("desktop");
	const [selected, setSelected] = useState<string | null>(null);
	const [panel, setPanel] = useState<"email" | "library" | "block">("email");
	const [busy, setBusy] = useState<"save" | "test" | "reset" | null>(null);
	const [confirmReset, setConfirmReset] = useState(false);

	const dirty = JSON.stringify(doc) !== JSON.stringify(savedDoc ?? p.builtIn);
	const problems = useMemo(
		() => emailProblems(p.kind, doc, p.defaultLocale),
		[p.kind, doc, p.defaultLocale],
	);
	const current = doc.blocks.find((b) => b.id === selected) ?? null;
	const language = p.languages.find((l) => l.code === lang)!;
	const vars = useMemo(() => emailVars(p.kind), [p.kind]);
	const rendered = useMemo(
		() =>
			renderEmail(doc, {
				locale: lang,
				dir: language.dir,
				defaultLocale: p.defaultLocale,
				vars: sampleVars(p.kind, p.academy),
				brand: p.brand,
				origin: p.origin,
				logo: p.logo,
				unsubscribe: def.optional
					? {
							reason: language.unsubscribeReason,
							label: language.unsubscribe,
							url: "https://academy.example.com/unsubscribe",
						}
					: undefined,
				mark: true,
			}),
		[doc, lang, language, def.optional, p],
	);
	const missing = useMemo(
		() =>
			Object.fromEntries(
				locales.map((l) => [
					l,
					l === p.defaultLocale
						? 0
						: doc.blocks.filter((b) => lacksText(b, l, p.defaultLocale)).length,
				]),
			),
		[doc, locales, p.defaultLocale],
	);

	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			dirty && currentLocation.pathname !== nextLocation.pathname,
	);
	useEffect(() => {
		if (!dirty) return;
		const warn = (e: BeforeUnloadEvent) => e.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [dirty]);

	const blocksRef = useRef<HTMLElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	/** On a phone the columns are stacked, so what was opened has to be scrolled to. */
	const showPanel = useCallback((next: "email" | "library" | "block", back = false) => {
		setPanel(next);
		if (!window.matchMedia("(max-width: 767px)").matches) return;
		requestAnimationFrame(() =>
			(back ? blocksRef : panelRef).current?.scrollIntoView({ block: "start" }),
		);
	}, []);
	const closePanel = () => showPanel("email", true);
	const pick = useCallback(
		(id: string) => {
			setSelected(id);
			showPanel("block");
		},
		[showPanel],
	);
	const update = (id: string, patch: Partial<EmailBlock>) =>
		setDoc((d) => ({
			...d,
			blocks: d.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
		}));
	const insert = (block: EmailBlock) => {
		setDoc((d) => {
			const at = d.blocks.findIndex((b) => b.id === selected);
			const blocks = [...d.blocks];
			blocks.splice(at === -1 ? blocks.length : at + 1, 0, block);
			return { ...d, blocks };
		});
		pick(block.id);
	};
	const remove = (id: string) => {
		setDoc((d) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== id) }));
		setSelected(null);
		showPanel("library");
	};

	async function save() {
		const sent = doc;
		setBusy("save");
		try {
			const res = await api<{ doc: EmailDoc }>(`/admin/emails/${p.kind}/template`, {
				method: "PUT",
				body: { doc },
			});
			setSavedDoc(res.doc);
			// What was typed while it saved stays, as an unsaved change.
			setDoc((now) => (now === sent ? res.doc : now));
			toast.success("Saved. The next email uses it.");
		} catch (error) {
			const found =
				error instanceof ApiError && error.code === "template_problems"
					? (error.data.problems as EmailProblem[])
					: [];
			toast.error(found[0] ? problemText(found[0]) : "Couldn't save. Try again.");
		} finally {
			setBusy(null);
		}
	}

	async function reset() {
		setBusy("reset");
		try {
			await api(`/admin/emails/${p.kind}/template`, { method: "DELETE" });
			setSavedDoc(null);
			setDoc(p.builtIn);
			setSelected(null);
			setPanel("email");
			toast.success("Back to the default, in every language.");
		} catch {
			toast.error("Couldn't reset it. Try again.");
		} finally {
			setBusy(null);
			setConfirmReset(false);
		}
	}

	async function sendTest() {
		setBusy("test");
		try {
			const res = await api<{ via: string }>(`/admin/emails/${p.kind}/test`, {
				body: { doc, locale: lang },
			});
			if (res.via === "log")
				toast.warning(
					"No email sender could send it. Check email under Settings › System.",
				);
			else toast.success(`Test sent to ${p.me}.`);
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "rate_limited"
					? "That's a lot of tests. Try again in an hour."
					: "Couldn't send the test.",
			);
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="flex h-svh flex-col bg-zinc-50">
			<header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b bg-white px-4 py-2">
				<Link
					to="/admin/settings/emails"
					aria-label="Back to Emails"
					className="flex size-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100"
				>
					<ArrowLeft className="size-4" aria-hidden="true" />
				</Link>
				<div className="flex min-w-0 flex-col leading-tight">
					<h1 className="m-0 truncate text-[15px] font-semibold">{def.name}</h1>
					<span className="truncate text-xs text-muted-foreground">{def.event}</span>
				</div>
				{p.enabled ? null : <Pill tone="off">Off</Pill>}
				{savedDoc ? <Pill tone="info">Edited</Pill> : <Pill tone="off">Default</Pill>}
				<span className="text-xs text-muted-foreground" aria-live="polite">
					{dirty ? "Unsaved changes" : ""}
				</span>
				<span className="flex-1" />
				<LanguageTabs locales={locales} value={lang} onChange={setLang} missing={missing} />
				<DevicePicker value={device} onChange={setDevice} tablet={false} />
				<button
					type="button"
					onClick={() => setConfirmReset(true)}
					disabled={(!savedDoc && !dirty) || !!busy}
					className={cn(buttonClass.outline, "h-8 px-3 text-[13px]")}
				>
					<RotateCcw className="size-3.5" aria-hidden="true" />
					Reset to default
				</button>
				<button
					type="button"
					onClick={sendTest}
					disabled={!!busy || problems.length > 0}
					className={cn(buttonClass.outline, "h-8 px-3 text-[13px]")}
				>
					<Send className="size-3.5" aria-hidden="true" />
					{busy === "test" ? "Sending…" : "Send me a test"}
				</button>
				<button
					type="button"
					onClick={save}
					disabled={!dirty || !!busy || problems.length > 0}
					className={cn(buttonClass.primary, "h-8 px-3 text-[13px]")}
				>
					{busy === "save" ? "Saving…" : "Save"}
				</button>
			</header>
			<div className="flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto">
				<aside
					ref={blocksRef}
					className="flex w-[240px] shrink-0 flex-col border-e bg-white max-lg:w-[210px] max-md:w-full max-md:border-b max-md:border-e-0"
				>
					<div className="flex items-center justify-between px-4 pb-2 pt-4">
						<h2 className="m-0 text-[13px] font-semibold">Blocks</h2>
						<span className="text-xs text-muted-foreground">Drag to reorder</span>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
						<SortableList
							label="Blocks"
							items={doc.blocks}
							onChange={(blocks) => setDoc((d) => ({ ...d, blocks }))}
							render={(b) => {
								const Icon = ICONS[b.type];
								const bad = problems.some((x) => x.blockId === b.id);
								return (
									<button
										type="button"
										aria-pressed={panel === "block" && selected === b.id}
										onClick={() => pick(b.id)}
										className={cn(
											"flex h-9 w-full items-center gap-2 rounded-lg border px-2 text-start text-[13px]",
											panel === "block" && selected === b.id
												? "border-[#2563EB] bg-[#EFF6FF]"
												: "bg-white hover:bg-zinc-50",
											bad && "border-red-300",
										)}
									>
										<Icon
											className="size-3.5 shrink-0 text-zinc-500"
											aria-hidden="true"
										/>
										<span className="truncate">{blockDef(b.type)!.name}</span>
										{lacksText(b, lang, p.defaultLocale) ? (
											<span
												className="ms-auto size-1.5 shrink-0 rounded-full bg-amber-500"
												title={`No ${localeName(lang)} text yet`}
											/>
										) : null}
									</button>
								);
							}}
						/>
						<button
							type="button"
							onClick={() => showPanel("library")}
							className={cn(
								"mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed text-[13px] font-medium",
								panel === "library"
									? "border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]"
									: "text-zinc-600 hover:bg-zinc-50",
							)}
						>
							<Plus className="size-3.5" aria-hidden="true" />
							Add block
						</button>
					</div>
					<div className="flex flex-col gap-2 border-t p-3 text-xs text-muted-foreground">
						<button
							type="button"
							onClick={() => showPanel("email")}
							className={cn(
								"flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium text-foreground",
								panel === "email" ? "border-zinc-900" : "hover:bg-zinc-50",
							)}
						>
							<Settings2 className="size-3.5" aria-hidden="true" />
							Subject and preview line
						</button>
						Colors, logo and footer are the same in every email. Change them on the
						Emails page.
					</div>
				</aside>
				<main className="flex min-w-0 flex-1 flex-col items-center overflow-auto p-5 max-md:min-h-[560px] max-md:flex-none max-md:p-2">
					<div
						className="flex h-full min-h-[520px] w-full max-w-[720px] flex-col overflow-hidden rounded-xl border bg-white shadow-sm"
						style={device === "mobile" ? { maxWidth: DEVICE_WIDTH.mobile } : undefined}
					>
						<div
							className="flex shrink-0 flex-col gap-0.5 border-b px-4 py-3 text-sm"
							dir={language.dir}
							lang={lang}
						>
							<span className="font-semibold" data-testid="email-subject">
								{rendered.subject || "—"}
							</span>
							<span className="text-xs text-muted-foreground" dir="ltr" lang="en">
								Shown with sample values
							</span>
						</div>
						<Preview
							html={rendered.html}
							dir={language.dir}
							lang={lang}
							selected={panel === "block" ? selected : null}
							onPick={pick}
						/>
					</div>
				</main>
				<aside
					ref={panelRef}
					className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-s bg-white max-lg:w-[290px] max-md:w-full max-md:overflow-visible max-md:border-s-0 max-md:border-t"
				>
					{problems.length ? (
						<div
							role="alert"
							className="flex flex-col gap-1 border-b border-red-200 bg-red-50 px-4 py-3 text-[13px] leading-normal text-red-800"
						>
							<span className="font-medium">Fix this before saving</span>
							{[...new Set(problems.map(problemText))].map((text) => (
								<span key={text}>{text}</span>
							))}
						</div>
					) : null}
					{panel === "library" ? (
						<Library
							kind={p.kind}
							onAdd={(type) => {
								const text = STARTER[type];
								insert(
									newBlock(
										type,
										text ? { text: { [p.defaultLocale]: text } } : {},
									),
								);
							}}
							onClose={closePanel}
						/>
					) : panel === "block" && current ? (
						<BlockSettings
							key={`${current.id}-${lang}`}
							block={current}
							lang={lang}
							defaultLocale={p.defaultLocale}
							vars={vars}
							required={
								current.type === "code" &&
								def.needs === "code" &&
								doc.blocks.filter((b) => b.type === "code").length === 1
							}
							onChange={(patch) => update(current.id, patch)}
							onDuplicate={() =>
								insert({
									...structuredClone(current),
									id: newBlock(current.type).id,
								})
							}
							onRemove={() => remove(current.id)}
							onClose={closePanel}
						/>
					) : (
						<div className="flex flex-col gap-4 p-4">
							<h2 className="m-0 text-sm font-semibold">Subject and preview line</h2>
							<TextField
								key={`subject-${lang}`}
								id="email-subject"
								label={`Subject · ${localeName(lang)}`}
								value={doc.subject[lang] ?? ""}
								placeholder={doc.subject[p.defaultLocale]}
								max={EMAIL_LIMITS.line}
								vars={vars.filter((x) => !x.url)}
								onChange={(value) =>
									setDoc((d) => ({
										...d,
										subject: withText(d.subject, lang, value),
									}))
								}
							/>
							<TextField
								key={`preheader-${lang}`}
								id="email-preheader"
								label={`Preview line · ${localeName(lang)}`}
								hint="Shown after the subject in the inbox. Empty: the email's first words."
								value={doc.preheader[lang] ?? ""}
								placeholder={doc.preheader[p.defaultLocale]}
								max={EMAIL_LIMITS.line}
								vars={vars.filter((x) => !x.url)}
								onChange={(value) =>
									setDoc((d) => ({
										...d,
										preheader: withText(d.preheader, lang, value),
									}))
								}
							/>
							<div className="flex flex-col gap-2 rounded-lg border bg-zinc-50 px-3 py-2.5 text-xs leading-normal text-muted-foreground">
								<span>
									A line with an empty variable is left out: “Hi {"{name}"},” when
									the learner has no name yet.
								</span>
								{def.optional ? (
									<span>
										Learners get this only if they asked for course news. An
										unsubscribe link is always added at the end.
									</span>
								) : null}
								{def.locked ? (
									<span>
										People need this email to get in, so it's always on.
									</span>
								) : null}
							</div>
						</div>
					)}
				</aside>
			</div>
			<Dialog open={confirmReset} onOpenChange={setConfirmReset}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Reset “{def.name}”?</DialogTitle>
						<DialogDescription>
							The default blocks and texts come back in every language. Your version
							is deleted.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<button
							type="button"
							onClick={reset}
							disabled={busy === "reset"}
							className="inline-flex h-9 items-center rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
						>
							Reset
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog
				open={blocker.state === "blocked"}
				onOpenChange={(open) => !open && blocker.reset?.()}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Leave without saving?</DialogTitle>
						<DialogDescription>
							Your changes to this email will be lost.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter className="gap-2">
						<button
							type="button"
							onClick={() => blocker.reset?.()}
							className={buttonClass.outline}
						>
							Stay
						</button>
						<button
							type="button"
							onClick={() => blocker.proceed?.()}
							className="inline-flex h-9 items-center rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white hover:bg-red-700"
						>
							Leave
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

/** What a new block says until it's edited. */
const STARTER: Partial<Record<BlockType, Record<string, string>>> = {
	heading: { text: "New heading" },
	text: { text: "Write something here." },
	button: { label: "Open" },
	quote: { text: "Something to notice." },
	columns: { first: "**First**\nA few words.", second: "**Second**\nA few words." },
};

function withText(all: Record<string, string>, lang: string, value: string) {
	const next = { ...all, [lang]: value };
	if (!value) delete next[lang];
	return next;
}

/** Whether the block has text in the default language but not in this one. */
function lacksText(b: EmailBlock, lang: string, defaultLocale: string): boolean {
	return blockDef(b.type)!.fields.some(
		(f) => f.perLanguage && !!b.text[defaultLocale]?.[f.key] && !b.text[lang]?.[f.key],
	);
}

/**
 * The email in a sandboxed frame: no scripts run in it. The page can still read the frame, which
 * is how a click picks a block and how typing updates it without a reload.
 */
function Preview({
	html,
	dir,
	lang,
	selected,
	onPick,
}: {
	html: string;
	dir: string;
	lang: string;
	selected: string | null;
	onPick: (id: string) => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [ready, setReady] = useState(0);
	useEffect(() => {
		const root = frame.current?.contentDocument;
		// Each load brings a new document, so the listener goes on again.
		if (!root || !ready) return;
		const click = (e: Event) => {
			e.preventDefault();
			const id = (e.target as Element | null)
				?.closest?.("[data-block]")
				?.getAttribute("data-block");
			if (id) onPick(id);
		};
		root.addEventListener("click", click);
		return () => root.removeEventListener("click", click);
	}, [onPick, ready]);
	useEffect(() => {
		const root = frame.current?.contentDocument?.documentElement;
		if (!root || !ready) return;
		root.innerHTML = html;
		root.setAttribute("dir", dir);
		root.setAttribute("lang", lang);
		for (const el of root.querySelectorAll<HTMLElement>("[data-block]")) {
			el.style.cursor = "pointer";
			if (el.dataset.block === selected) el.style.outline = "2px solid #2563EB";
		}
	}, [html, dir, lang, selected, ready]);
	return (
		<iframe
			ref={(el) => {
				frame.current = el;
				// Rendered on the server, the frame may have loaded before React was listening.
				if (el?.contentDocument?.readyState === "complete") setReady((n) => n || 1);
			}}
			title="Preview of the email"
			sandbox="allow-same-origin"
			srcDoc="<!doctype html><html><body></body></html>"
			onLoad={() => setReady((n) => n + 1)}
			className="min-h-0 w-full flex-1 border-0"
		/>
	);
}

function Library({
	kind,
	onAdd,
	onClose,
}: {
	kind: EmailKind;
	onAdd: (type: BlockType) => void;
	onClose: () => void;
}) {
	return (
		<div className="flex flex-col">
			<PanelHead title="Add a block" onClose={onClose} />
			<div className="grid grid-cols-2 gap-2 p-3">
				{BLOCKS.filter((b) => b.type !== "code" || emailDef(kind).needs === "code").map(
					(b) => {
						const Icon = ICONS[b.type];
						return (
							<button
								key={b.type}
								type="button"
								onClick={() => onAdd(b.type)}
								className="flex flex-col items-start gap-1 rounded-lg border p-2.5 text-start hover:border-zinc-400"
							>
								<Icon className="size-4 text-zinc-500" aria-hidden="true" />
								<span className="text-[13px] font-medium">{b.name}</span>
								<span className="text-xs leading-snug text-muted-foreground">
									{b.description}
								</span>
							</button>
						);
					},
				)}
			</div>
		</div>
	);
}

function PanelHead({ title, sub, onClose }: { title: string; sub?: string; onClose: () => void }) {
	return (
		<div className="flex items-start justify-between gap-2 border-b px-4 py-3">
			<span className="flex flex-col">
				<h2 className="m-0 text-sm font-semibold">{title}</h2>
				{sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
			</span>
			<button
				type="button"
				aria-label="Close"
				onClick={onClose}
				className="flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
			>
				<X className="size-4" aria-hidden="true" />
			</button>
		</div>
	);
}

function BlockSettings({
	block,
	lang,
	defaultLocale,
	vars,
	required,
	onChange,
	onDuplicate,
	onRemove,
	onClose,
}: {
	block: EmailBlock;
	lang: Locale;
	defaultLocale: Locale;
	vars: EmailVar[];
	/** The email doesn't work without this block. */
	required: boolean;
	onChange: (patch: Partial<EmailBlock>) => void;
	onDuplicate: () => void;
	onRemove: () => void;
	onClose: () => void;
}) {
	const def = blockDef(block.type)!;
	const setField = (f: BlockField, value: string) =>
		onChange(
			f.perLanguage
				? {
						text: {
							...block.text,
							[lang]: withText(block.text[lang] ?? {}, f.key, value),
						},
					}
				: { data: { ...block.data, [f.key]: value } },
		);
	return (
		<div className="flex flex-col">
			<PanelHead title={def.name} sub={`Editing ${localeName(lang)}`} onClose={onClose} />
			<div className="flex flex-col gap-4 p-4">
				{lacksText(block, lang, defaultLocale) ? (
					<MissingLanguageNote
						language={localeName(lang)}
						defaultLanguage={localeName(defaultLocale)}
						onCopy={() =>
							onChange({
								text: {
									...block.text,
									[lang]: { ...block.text[defaultLocale], ...block.text[lang] },
								},
							})
						}
					/>
				) : null}
				{def.fields.map((f) => {
					const id = `block-${f.key}`;
					const value =
						(f.perLanguage ? block.text[lang]?.[f.key] : block.data[f.key]) ?? "";
					if (f.kind === "choice")
						return (
							<div key={f.key} className="flex items-center justify-between gap-3">
								<span className="text-[13px] font-medium">{f.label}</span>
								<Segmented
									size="sm"
									label={f.label}
									value={value}
									options={f.options!}
									onChange={(x) => setField(f, x)}
								/>
							</div>
						);
					if (f.kind === "image")
						return (
							<Field key={f.key} label={f.label} hint={f.help}>
								<ImageInput
									value={value}
									onChange={(x) => setField(f, x)}
									accept="image/png,image/jpeg,image/gif"
								/>
							</Field>
						);
					return (
						<TextField
							key={f.key}
							id={id}
							label={f.perLanguage ? `${f.label} · ${localeName(lang)}` : f.label}
							hint={f.help}
							multiline={f.kind === "text"}
							max={fieldLimit(f.kind)}
							value={value}
							placeholder={
								f.perLanguage ? block.text[defaultLocale]?.[f.key] : undefined
							}
							vars={vars.filter((x) => (f.kind === "url" ? x.url : !x.url))}
							onChange={(x) => setField(f, x)}
						/>
					);
				})}
				{block.type === "logo" ? (
					<p className="m-0 text-[13px] leading-normal text-muted-foreground">
						The logo from Appearance. Without one, or with an SVG logo, the academy's
						name shows instead.
					</p>
				) : null}
				{["divider", "spacer"].includes(block.type) ? null : (
					<div className="flex items-center justify-between gap-3">
						<span className="text-[13px] font-medium">Align</span>
						<Segmented
							size="sm"
							label="Align"
							value={block.align}
							options={[
								{ value: "start", label: "Start" },
								{ value: "center", label: "Center" },
							]}
							onChange={(align) => onChange({ align })}
						/>
					</div>
				)}
				{required ? (
					<p className="m-0 border-t pt-4 text-[13px] text-muted-foreground">
						This email doesn't work without the code, so the block stays.
					</p>
				) : (
					<div className="flex flex-wrap gap-2 border-t pt-4">
						<button
							type="button"
							onClick={onDuplicate}
							className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium hover:bg-zinc-50"
						>
							<Copy className="size-3.5" aria-hidden="true" />
							Duplicate
						</button>
						<button
							type="button"
							onClick={onRemove}
							className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium text-red-700 hover:bg-red-50"
						>
							<Trash2 className="size-3.5" aria-hidden="true" />
							Remove
						</button>
					</div>
				)}
			</div>
		</div>
	);
}

/** A text box with the email's variables under it; a click puts one at the cursor. */
function TextField({
	id,
	label,
	hint,
	value,
	placeholder,
	multiline = false,
	max,
	vars,
	onChange,
}: {
	id: string;
	label: string;
	hint?: string;
	value: string;
	placeholder?: string;
	multiline?: boolean;
	max: number;
	vars: EmailVar[];
	onChange: (value: string) => void;
}) {
	const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
	const insert = (key: string) => {
		const el = ref.current;
		const from = el?.selectionStart ?? value.length;
		const to = el?.selectionEnd ?? value.length;
		onChange(`${value.slice(0, from)}{${key}}${value.slice(to)}`);
		const at = from + key.length + 2;
		requestAnimationFrame(() => {
			el?.focus();
			el?.setSelectionRange(at, at);
		});
	};
	const props = {
		id,
		ref,
		value,
		placeholder,
		dir: "auto" as const,
		onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
			onChange(e.target.value),
	};
	return (
		<Field label={label} htmlFor={id} hint={hint}>
			{multiline ? (
				<textarea {...props} className={cn(textareaClass, "min-h-36")} />
			) : (
				<input {...props} className={inputClass} />
			)}
			{value.length > max * 0.9 ? (
				<span
					className={cn(
						"text-xs",
						value.length > max ? "text-red-700" : "text-muted-foreground",
					)}
				>
					{value.length.toLocaleString("en")} of {max.toLocaleString("en")} characters
				</span>
			) : null}
			{vars.length ? (
				<span className="flex flex-wrap gap-1">
					{vars.map((x) => (
						<button
							key={x.key}
							type="button"
							title={`${x.label}, such as “${x.sample}”`}
							aria-label={`Insert ${x.label}`}
							onClick={() => insert(x.key)}
							className="rounded-md border bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 hover:border-zinc-400 hover:text-foreground"
						>
							{`{${x.key}}`}
						</button>
					))}
				</span>
			) : null}
		</Field>
	);
}
