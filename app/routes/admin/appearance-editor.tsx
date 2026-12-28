import { courses as coursesTable, courseTranslations } from "@db/schema";
import { type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import type { AssetInfo } from "@server/lib/asset-model";
import { type PageDoc, sectionType } from "@server/lib/page-model";
import { can } from "@server/lib/permissions";
import { getSetting } from "@server/lib/settings";
import {
	applyTemplate,
	FONT_STACKS,
	type FooterColumn,
	isAsDesigned,
	type MenuItem,
	PRESETS,
	type PresetId,
	pickText,
	TEMPLATES,
	type Text,
	type Theme,
} from "@server/lib/theme";
import { listFonts } from "@server/services/assets";
import { docOf, ensureBuiltinPage, listPages } from "@server/services/pages";
import { readTheme } from "@server/services/theme";
import { asc, eq } from "drizzle-orm";
import {
	ArrowLeft,
	Code,
	Eye,
	EyeOff,
	Home,
	IdCard,
	LayoutTemplate,
	Loader2,
	Menu as MenuIcon,
	PaintBucket,
	PanelBottom,
	PanelTop,
	Plus,
	Trash2,
	Type,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { data, Link, useBlocker, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { assetProblem, UploadButton, uploadAsset } from "@/components/admin/assets";
import {
	DEVICE_WIDTH,
	type Device,
	DevicePicker,
	Field,
	ImageInput,
	inputClass,
	LanguageTabs,
	Panel,
	Segmented,
	SortableList,
	SwitchRow,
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
import { api } from "@/lib/api";
import { localizedPath } from "@/lib/paths";
import { usePreviewSender } from "@/lib/preview";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/appearance-editor";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (!can(session?.user.role ?? null, "settings.edit")) throw data(null, { status: 403 });
	const [theme, academy, logoDark, favicon, home, pages, courseRows, fonts] = await Promise.all([
		readTheme(db),
		getSetting(db, "academy"),
		getSetting(db, "branding.logoDarkKey"),
		getSetting(db, "branding.faviconKey"),
		ensureBuiltinPage(db, "@home"),
		listPages(db),
		db
			.select({
				slug: coursesTable.slug,
				original: coursesTable.originalLocale,
				locale: courseTranslations.locale,
				title: courseTranslations.title,
			})
			.from(coursesTable)
			.innerJoin(courseTranslations, eq(courseTranslations.courseId, coursesTable.id))
			.orderBy(asc(coursesTable.position), asc(coursesTable.createdAt))
			.all(),
		listFonts(db),
	]);
	const courseTitles = new Map<string, { original: string; titles: Text }>();
	for (const { slug, original, locale, title } of courseRows) {
		const course = courseTitles.get(slug) ?? { original, titles: {} };
		course.titles[locale] = title;
		courseTitles.set(slug, course);
	}
	const template = new URL(request.url).searchParams.get("template");
	return {
		theme,
		canEditHead: can(session?.user.role, "system.manage"),
		fonts,
		startTemplate: template && TEMPLATES.some((t) => t.id === template) ? template : null,
		name: academy.name,
		logoUrl: site.logoUrl,
		logoDarkUrl: logoDark ? `/files/${logoDark}` : "",
		faviconUrl: favicon ? `/files/${favicon}` : "",
		home: { id: home.id, doc: docOf(home.draft) },
		locales: site.locales as Locale[],
		defaultLocale: site.defaultLocale as Locale,
		templates: TEMPLATES.map((t) => ({ id: t.id, name: t.name, look: t.look })),
		links: [
			...pages
				.filter((p) => p.kind === "custom")
				.map((p) => ({ label: p.name, href: p.path, group: "Your pages" })),
			...[...courseTitles].map(([slug, { original, titles }]) => ({
				label: pickText(titles, site.defaultLocale, original),
				titles,
				href: `/courses/${slug}`,
				group: "Courses",
			})),
		],
	};
}

export function meta() {
	return [{ title: "Appearance · Admin" }, { name: "robots", content: "noindex" }];
}

const uploadBranding = (slot: "logo" | "logoDark" | "favicon") => async (file: File) => {
	const body = new FormData();
	body.set("file", file);
	return (await api<{ url: string }>(`/admin/branding/${slot}`, { method: "POST", body })).url;
};

type Fonts = Theme["fonts"];

/** The academy's own fonts, from the asset library, for headings and for text. */
function OwnFonts({
	options,
	fonts,
	onPick,
	onAdd,
}: {
	options: AssetInfo[];
	fonts: Fonts;
	onPick: (slot: keyof Fonts, font: Fonts[keyof Fonts]) => void;
	/** After an upload. */
	onAdd: (font: AssetInfo) => void;
}) {
	const pick = (slot: keyof Fonts, font?: AssetInfo) =>
		onPick(slot, font ? { url: font.url, name: font.name, variable: font.variable } : null);
	return (
		<div className="flex flex-col gap-3 border-t pt-3.5">
			{(
				[
					["heading", "Your own font for headings"],
					["body", "Your own font for text"],
				] as const
			).map(([slot, label]) => (
				<Field key={slot} label={label} htmlFor={`font-${slot}`}>
					<div className="flex items-center gap-2">
						<select
							id={`font-${slot}`}
							className={inputClass}
							value={fonts[slot]?.url ?? ""}
							onChange={(e) =>
								pick(
									slot,
									options.find((f) => f.url === e.target.value),
								)
							}
						>
							<option value="">None</option>
							{options.map((f) => (
								<option key={f.id} value={f.url}>
									{f.name}
									{f.variable ? "" : " (one weight)"}
								</option>
							))}
						</select>
						<UploadButton
							kinds={["font"]}
							onFiles={async ([file]) => {
								try {
									const font = await uploadAsset(file, ["font"]);
									onAdd(font);
									pick(slot, font);
								} catch (error) {
									toast.error(assetProblem(error, ["font"]));
								}
							}}
						/>
					</div>
				</Field>
			))}
			<p className="m-0 text-xs text-muted-foreground">
				WOFF2 loads fastest. A variable font has every weight in one file. Scripts your font
				doesn't have, such as Hindi or Hebrew, fall back to Noto. Google Fonts work through
				Custom code.
			</p>
		</div>
	);
}

const uid = () => Math.random().toString(36).slice(2, 10);

const BUILTIN_LINKS = [
	{ label: "All courses", href: "/courses" },
	{ label: "Learning paths", href: "/#paths" },
	{ label: "Before your call", href: "/before-your-call" },
	{ label: "My learning", href: "/my-learning" },
	{ label: "Check a certificate", href: "/verify" },
];

type PanelId =
	"template" | "identity" | "colors" | "type" | "header" | "footer" | "home" | "menus" | "css";

export default function AppearanceEditor({ loaderData: d }: Route.ComponentProps) {
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const initial = useMemo(
		() => ({
			theme: d.startTemplate ? applyTemplate(d.theme, d.startTemplate) : d.theme,
			name: d.name,
			home: d.home.doc.sections.map((s) => ({
				id: s.id,
				type: s.type,
				hidden: Boolean(s.hidden),
			})),
		}),
		[d],
	);
	const saved = useMemo(
		() => ({
			theme: d.theme,
			name: d.name,
			home: d.home.doc.sections.map((s) => ({
				id: s.id,
				type: s.type,
				hidden: Boolean(s.hidden),
			})),
		}),
		[d],
	);
	const [theme, setTheme] = useState<Theme>(initial.theme);
	const [name, setName] = useState(initial.name);
	const [home, setHome] = useState(initial.home);
	const [open, setOpen] = useState<PanelId | null>("template");
	const [device, setDevice] = useState<Device>("desktop");
	const [lang, setLang] = useState<Locale>(d.defaultLocale);
	const [publishing, setPublishing] = useState(false);
	const [logos, setLogos] = useState({
		logo: d.logoUrl ?? "",
		logoDark: d.logoDarkUrl,
		favicon: d.faviconUrl,
	});
	/** Fonts uploaded here. The library has them too, once the page has loaded again. */
	const [added, setAdded] = useState<AssetInfo[]>([]);
	const fonts = [...added.filter((a) => !d.fonts.some((f) => f.id === a.id)), ...d.fonts];
	const frame = useRef<HTMLIFrameElement>(null);
	const dirty = JSON.stringify({ theme, name, home }) !== JSON.stringify(saved);
	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			dirty && currentLocation.pathname !== nextLocation.pathname,
	);

	const homeDoc: PageDoc = useMemo(() => {
		const byId = new Map(d.home.doc.sections.map((s) => [s.id, s]));
		return {
			...d.home.doc,
			sections: home
				.map((h) => {
					const s = byId.get(h.id);
					if (!s) return null;
					const { hidden: _, ...rest } = s;
					return h.hidden ? { ...rest, hidden: true } : rest;
				})
				.filter((s): s is NonNullable<typeof s> => Boolean(s)),
		};
	}, [d.home.doc, home]);
	usePreviewSender(frame, { theme, name, page: { id: d.home.id, doc: homeDoc } });

	const set = useCallback(<K extends keyof Theme>(key: K, value: Theme[K]) => {
		setTheme((t) => ({ ...t, [key]: value }));
	}, []);
	const setHeader = (patch: Partial<Theme["header"]>) =>
		setTheme((t) => ({ ...t, header: { ...t.header, ...patch } }));
	const setFooter = (patch: Partial<Theme["footer"]>) =>
		setTheme((t) => ({ ...t, footer: { ...t.footer, ...patch } }));
	const withText = (t: Text, value: string): Text => {
		const next = { ...t };
		if (value) next[lang] = value;
		else delete next[lang];
		return next;
	};
	const placeholder = (t: Text) => (lang === d.defaultLocale ? "" : (t[d.defaultLocale] ?? ""));
	const toggle = (id: PanelId) => setOpen((o) => (o === id ? null : id));
	const langName = localeName(lang);

	async function publish() {
		setPublishing(true);
		try {
			const res = await api<{ theme: Theme }>("/admin/appearance", {
				method: "PUT",
				body: {
					theme,
					name,
					home: { sections: home.map((h) => ({ id: h.id, hidden: h.hidden })) },
				},
			});
			toast.success("Published. Learners see it within a minute.");
			// As it was saved, such as with a font's new name. What changed meanwhile stays.
			setTheme((now) => (now === theme ? res.theme : now));
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't publish the changes.");
		} finally {
			setPublishing(false);
		}
	}

	function discard() {
		setTheme(saved.theme);
		setName(saved.name);
		setHome(saved.home);
		if (d.startTemplate) navigate("/admin/appearance", { replace: true });
	}

	const previewSrc = `${localizedPath("/", lang, d.defaultLocale)}?preview=1`;
	const tplNote = isAsDesigned(theme) ? "As designed" : "Customized";
	const pill = (on: boolean) =>
		cn(
			"flex flex-col gap-2 rounded-lg border p-2.5 text-start text-[13px]",
			on ? "border-zinc-900 shadow-[0_0_0_1px_#18181B]" : "hover:border-zinc-400",
		);

	return (
		<div className="flex h-svh flex-col bg-zinc-50">
			<header className="flex h-14 shrink-0 items-center gap-3 border-b bg-white px-4">
				<Link
					to="/admin/settings/appearance"
					className="flex size-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100"
					aria-label="Back to Settings › Appearance"
				>
					<ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
				</Link>
				<h1 className="m-0 text-[15px] font-semibold">Appearance</h1>
				{dirty ? (
					<span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
						Unsaved changes
					</span>
				) : null}
				<span className="flex-1" />
				<DevicePicker value={device} onChange={setDevice} />
				<button
					type="button"
					onClick={discard}
					disabled={!dirty || publishing}
					className="inline-flex h-8 items-center rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
				>
					Discard
				</button>
				<button
					type="button"
					onClick={publish}
					disabled={!dirty || publishing}
					className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-[13px] font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
				>
					{publishing ? (
						<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					) : null}
					Publish changes
				</button>
			</header>
			<div className="flex min-h-0 flex-1">
				<aside className="flex w-[360px] shrink-0 flex-col overflow-y-auto border-e bg-white max-md:w-[300px]">
					{d.locales.length > 1 ? (
						<div className="flex flex-col gap-1.5 border-b px-4 py-3">
							<span className="text-xs text-muted-foreground">Text in</span>
							<LanguageTabs locales={d.locales} value={lang} onChange={setLang} />
						</div>
					) : null}
					<Panel
						title="Template"
						icon={LayoutTemplate}
						open={open === "template"}
						onToggle={() => toggle("template")}
						note={<span className="text-xs text-muted-foreground">{tplNote}</span>}
					>
						<div className="grid grid-cols-3 gap-2">
							{d.templates.map((tp) => {
								const p = PRESETS[tp.look.preset];
								const dark = tp.look.mode === "dark";
								return (
									<button
										key={tp.id}
										type="button"
										aria-pressed={theme.template === tp.id}
										onClick={() => setTheme((t) => applyTemplate(t, tp.id))}
										className={pill(theme.template === tp.id)}
									>
										<span
											className="flex h-12 items-end rounded-md border p-1.5"
											style={{
												background: dark
													? "#09090B"
													: tp.look.mode === "warm"
														? "#FAF7F2"
														: "#FFFFFF",
											}}
										>
											<span
												className="h-3 w-8"
												style={{
													background: dark ? p.accent : p.primary,
													borderRadius:
														tp.look.radius === "round" ? 999 : 3,
												}}
											/>
										</span>
										<span className="font-medium">{tp.name}</span>
									</button>
								);
							})}
						</div>
						<p className="m-0 text-xs text-muted-foreground">
							Switching keeps your logo, texts, menus and pages.
						</p>
					</Panel>
					<Panel
						title="Site identity"
						icon={IdCard}
						open={open === "identity"}
						onToggle={() => toggle("identity")}
					>
						<Field label="Site name" htmlFor="site-name">
							<input
								id="site-name"
								className={inputClass}
								value={name}
								maxLength={80}
								onChange={(e) => setName(e.target.value)}
							/>
						</Field>
						<Field label={`Tagline · ${langName}`} htmlFor="tagline">
							<input
								id="tagline"
								dir={localeDir(lang)}
								className={inputClass}
								value={theme.tagline[lang] ?? ""}
								placeholder={placeholder(theme.tagline)}
								maxLength={120}
								onChange={(e) =>
									set("tagline", withText(theme.tagline, e.target.value))
								}
							/>
						</Field>
						<Field label="Logo" hint="SVG or PNG. Saved as soon as you upload it.">
							<ImageInput
								value={logos.logo}
								square
								upload={uploadBranding("logo")}
								label="Upload"
								onChange={async (url) => {
									if (!url)
										await api("/admin/branding/logo", {
											method: "DELETE",
										}).catch(() => undefined);
									setLogos((l) => ({ ...l, logo: url }));
									frame.current?.contentWindow?.location.reload();
								}}
							/>
						</Field>
						<Field
							label="Logo on dark backgrounds"
							hint="Used when the dark theme is on. Without one, the logo is used."
						>
							<ImageInput
								value={logos.logoDark}
								square
								upload={uploadBranding("logoDark")}
								label="Upload"
								onChange={async (url) => {
									if (!url)
										await api("/admin/branding/logoDark", {
											method: "DELETE",
										}).catch(() => undefined);
									setLogos((l) => ({ ...l, logoDark: url }));
								}}
							/>
						</Field>
						<Field label="Favicon" hint="A square PNG, SVG or ICO.">
							<ImageInput
								value={logos.favicon}
								square
								accept="image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon"
								upload={uploadBranding("favicon")}
								label="Upload"
								onChange={async (url) => {
									if (!url)
										await api("/admin/branding/favicon", {
											method: "DELETE",
										}).catch(() => undefined);
									setLogos((l) => ({ ...l, favicon: url }));
								}}
							/>
						</Field>
					</Panel>
					<Panel
						title="Colors and shape"
						icon={PaintBucket}
						open={open === "colors"}
						onToggle={() => toggle("colors")}
					>
						<Field
							label="Theme"
							hint={`${PRESETS[theme.preset].name} · or set any color in Custom code`}
						>
							<div
								className="flex flex-wrap gap-2"
								role="radiogroup"
								aria-label="Theme colors"
							>
								{(Object.keys(PRESETS) as PresetId[]).map((k) => (
									// biome-ignore lint/a11y/useSemanticElements: color swatches
									<button
										key={k}
										type="button"
										role="radio"
										aria-checked={theme.preset === k}
										title={PRESETS[k].name}
										onClick={() => set("preset", k)}
										className={cn(
											"flex size-9 overflow-hidden rounded-full border-2",
											theme.preset === k
												? "border-zinc-900"
												: "border-transparent",
										)}
									>
										<span
											className="flex-1"
											style={{ background: PRESETS[k].primary }}
										/>
										<span
											className="flex-1"
											style={{ background: PRESETS[k].accent }}
										/>
										<span className="sr-only">{PRESETS[k].name}</span>
									</button>
								))}
							</div>
						</Field>
						<Field label="Mode">
							<Segmented
								label="Mode"
								value={theme.mode}
								onChange={(v) => set("mode", v)}
								options={[
									{ value: "light", label: "Light" },
									{ value: "warm", label: "Warm" },
									{ value: "dark", label: "Dark" },
									{
										value: "auto",
										label: "Auto",
										title: "Follows the visitor's device",
									},
								]}
							/>
						</Field>
						<Field label="Corners">
							<Segmented
								label="Corners"
								value={theme.radius}
								onChange={(v) => set("radius", v)}
								options={[
									{ value: "sharp", label: "Sharp" },
									{ value: "soft", label: "Soft" },
									{ value: "round", label: "Round" },
								]}
							/>
						</Field>
					</Panel>
					<Panel
						title="Fonts"
						icon={Type}
						open={open === "type"}
						onToggle={() => toggle("type")}
					>
						<div className="flex flex-col gap-2" role="radiogroup" aria-label="Fonts">
							{(
								[
									["geist", "Geist · clean and neutral"],
									["inter", "Inter · familiar product feel"],
									["serif", "Serif headings · editorial"],
								] as const
							).map(([id, label]) => (
								// biome-ignore lint/a11y/useSemanticElements: font cards
								<button
									key={id}
									type="button"
									role="radio"
									aria-checked={theme.font === id}
									onClick={() => set("font", id)}
									className={cn(
										"flex items-center gap-3 rounded-lg border px-3 py-2.5 text-start",
										theme.font === id
											? "border-zinc-900 shadow-[0_0_0_1px_#18181B]"
											: "hover:border-zinc-400",
									)}
								>
									<span
										className="text-xl"
										style={{
											fontFamily: FONT_STACKS[id].head,
											fontWeight: id === "serif" ? 400 : 600,
										}}
									>
										Aa
									</span>
									<span className="text-[13px]">{label}</span>
								</button>
							))}
						</div>
						<OwnFonts
							options={fonts}
							fonts={theme.fonts}
							onPick={(slot, font) =>
								setTheme((t) => ({ ...t, fonts: { ...t.fonts, [slot]: font } }))
							}
							onAdd={(font) => setAdded((all) => [font, ...all])}
						/>
					</Panel>
					<Panel
						title="Header"
						icon={PanelTop}
						open={open === "header"}
						onToggle={() => toggle("header")}
					>
						<Field label="Layout">
							<div className="grid grid-cols-3 gap-2">
								{(
									[
										["classic", "Classic"],
										["centered", "Centered"],
										["minimal", "Minimal"],
									] as const
								).map(([id, label]) => (
									<button
										key={id}
										type="button"
										aria-pressed={theme.header.layout === id}
										onClick={() => setHeader({ layout: id })}
										className={pill(theme.header.layout === id)}
									>
										<span
											className={cn(
												"flex h-7 items-center gap-1 rounded border bg-white px-1.5",
												id === "centered"
													? "justify-center"
													: "justify-between",
											)}
										>
											<span className="h-1.5 w-5 rounded-full bg-zinc-800" />
											{id !== "centered" ? (
												<span className="h-1.5 w-7 rounded-full bg-zinc-300" />
											) : null}
										</span>
										<span className="font-medium">{label}</span>
									</button>
								))}
							</div>
						</Field>
						<div className="flex flex-col divide-y">
							<SwitchRow
								label="Stick to the top when scrolling"
								checked={theme.header.sticky}
								onChange={(v) => setHeader({ sticky: v })}
							/>
							<SwitchRow
								label="Announcement bar"
								checked={theme.header.announcement}
								onChange={(v) => setHeader({ announcement: v })}
							/>
							<SwitchRow
								label="Search"
								checked={theme.header.search}
								onChange={(v) => setHeader({ search: v })}
							/>
							<SwitchRow
								label="Language switcher"
								checked={theme.header.language}
								onChange={(v) => setHeader({ language: v })}
							/>
							<SwitchRow
								label="Sign in link"
								checked={theme.header.signIn}
								onChange={(v) => setHeader({ signIn: v })}
							/>
							<SwitchRow
								label="Button"
								checked={theme.header.button}
								onChange={(v) => setHeader({ button: v })}
							/>
						</div>
						{theme.header.announcement ? (
							<>
								<Field label={`Announcement text · ${langName}`} htmlFor="ann-text">
									<input
										id="ann-text"
										dir={localeDir(lang)}
										className={inputClass}
										value={theme.header.announcementText[lang] ?? ""}
										placeholder={
											placeholder(theme.header.announcementText) ||
											"New: get certified"
										}
										onChange={(e) =>
											setHeader({
												announcementText: withText(
													theme.header.announcementText,
													e.target.value,
												),
											})
										}
									/>
								</Field>
								<Field label="Announcement links to" htmlFor="ann-link">
									<input
										id="ann-link"
										className={inputClass}
										value={theme.header.announcementLink}
										placeholder="/courses/… or https://…"
										onChange={(e) =>
											setHeader({ announcementLink: e.target.value })
										}
									/>
								</Field>
							</>
						) : null}
						{theme.header.button ? (
							<>
								<Field label={`Button text · ${langName}`} htmlFor="btn-text">
									<input
										id="btn-text"
										dir={localeDir(lang)}
										className={inputClass}
										value={theme.header.buttonText[lang] ?? ""}
										placeholder={
											placeholder(theme.header.buttonText) || "Book a demo"
										}
										onChange={(e) =>
											setHeader({
												buttonText: withText(
													theme.header.buttonText,
													e.target.value,
												),
											})
										}
									/>
								</Field>
								<Field label="Links to" htmlFor="btn-link">
									<input
										id="btn-link"
										className={inputClass}
										value={theme.header.buttonLink}
										placeholder="https://…"
										onChange={(e) => setHeader({ buttonLink: e.target.value })}
									/>
								</Field>
							</>
						) : null}
						<button
							type="button"
							onClick={() => setOpen("menus")}
							className="self-start text-[13px] font-medium text-link underline-offset-2 hover:underline"
						>
							Edit the menu items
						</button>
					</Panel>
					<Panel
						title="Footer"
						icon={PanelBottom}
						open={open === "footer"}
						onToggle={() => toggle("footer")}
					>
						<Field label="Layout">
							<Segmented
								label="Footer layout"
								value={theme.footer.layout}
								onChange={(v) => setFooter({ layout: v })}
								options={[
									{ value: "simple", label: "Simple line" },
									{ value: "columns", label: "Columns" },
								]}
							/>
						</Field>
						<Field
							label="Columns"
							hint="Links in a simple line come from the first columns."
						>
							<div className="flex flex-col gap-3">
								{theme.footer.columns.map((col, ci) => (
									<FooterColumnEditor
										key={col.id}
										col={col}
										lang={lang}
										placeholder={placeholder}
										withText={withText}
										onChange={(next) =>
											setFooter({
												columns: theme.footer.columns.map((c, i) =>
													i === ci ? next : c,
												),
											})
										}
										onRemove={() =>
											setFooter({
												columns: theme.footer.columns.filter(
													(_, i) => i !== ci,
												),
											})
										}
									/>
								))}
								{theme.footer.columns.length < 4 ? (
									<button
										type="button"
										onClick={() =>
											setFooter({
												columns: [
													...theme.footer.columns,
													{ id: uid(), title: {}, links: [] },
												],
											})
										}
										className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50"
									>
										<Plus className="size-3.5" aria-hidden="true" />
										Add column
									</button>
								) : null}
							</div>
						</Field>
						<div className="flex flex-col divide-y">
							<SwitchRow
								label="Dark background"
								checked={theme.footer.dark}
								onChange={(v) => setFooter({ dark: v })}
							/>
							<SwitchRow
								label="Social links"
								checked={theme.footer.social}
								onChange={(v) => setFooter({ social: v })}
							/>
							<SwitchRow
								label="Language switcher"
								checked={theme.footer.language}
								onChange={(v) => setFooter({ language: v })}
							/>
							<SwitchRow
								label="“Powered by YourGPT” badge"
								checked={theme.footer.powered}
								onChange={(v) => setFooter({ powered: v })}
							/>
						</div>
						{theme.footer.social ? (
							<div className="grid grid-cols-2 gap-2">
								{(["linkedin", "x", "youtube", "github"] as const).map((k) => (
									<Field
										key={k}
										label={
											{
												linkedin: "LinkedIn",
												x: "X",
												youtube: "YouTube",
												github: "GitHub",
											}[k]
										}
										htmlFor={`social-${k}`}
									>
										<input
											id={`social-${k}`}
											className={inputClass}
											placeholder="https://…"
											value={theme.footer.socialLinks[k]}
											onChange={(e) =>
												setFooter({
													socialLinks: {
														...theme.footer.socialLinks,
														[k]: e.target.value,
													},
												})
											}
										/>
									</Field>
								))}
							</div>
						) : null}
						<Field
							label={`Copyright line · ${langName}`}
							htmlFor="copyright"
							hint="Empty shows © year and the site name."
						>
							<input
								id="copyright"
								dir={localeDir(lang)}
								className={inputClass}
								value={theme.footer.copyright[lang] ?? ""}
								placeholder={
									placeholder(theme.footer.copyright) ||
									`© ${new Date().getFullYear()} ${name}`
								}
								onChange={(e) =>
									setFooter({
										copyright: withText(theme.footer.copyright, e.target.value),
									})
								}
							/>
						</Field>
					</Panel>
					<Panel
						title="Home page"
						icon={Home}
						open={open === "home"}
						onToggle={() => toggle("home")}
					>
						<p className="m-0 text-xs text-muted-foreground">
							Drag to reorder. Turn a section off to hide it.
						</p>
						<SortableList
							label="Home page sections"
							items={home}
							onChange={setHome}
							render={(h) => (
								<span className="flex h-9 items-center gap-2 rounded-lg border bg-white px-2.5 text-[13px]">
									<span
										className={cn(
											"flex-1 truncate",
											h.hidden && "text-zinc-400",
										)}
									>
										{sectionType(h.type)?.name ?? h.type}
									</span>
									<button
										type="button"
										aria-label={h.hidden ? "Show section" : "Hide section"}
										aria-pressed={!h.hidden}
										onClick={() =>
											setHome((list) =>
												list.map((x) =>
													x.id === h.id ? { ...x, hidden: !x.hidden } : x,
												),
											)
										}
										className="flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
									>
										{h.hidden ? (
											<EyeOff className="size-4" aria-hidden="true" />
										) : (
											<Eye className="size-4" aria-hidden="true" />
										)}
									</button>
								</span>
							)}
						/>
						<Link
							to={`/admin/pages/${d.home.id}`}
							className="inline-flex h-8 items-center self-start rounded-lg border bg-white px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							Open in the page builder
						</Link>
						<p className="m-0 text-xs text-muted-foreground">
							Add any section or your own components there: text, video, FAQ, course
							list, tutor chat, custom HTML and more.
						</p>
					</Panel>
					<Panel
						title="Menus"
						icon={MenuIcon}
						open={open === "menus"}
						onToggle={() => toggle("menus")}
					>
						<span className="text-[13px] font-medium">Header menu</span>
						<MenuEditor
							items={theme.menu}
							lang={lang}
							langName={langName}
							placeholder={placeholder}
							withText={withText}
							onChange={(menu) => set("menu", menu)}
							links={d.links}
						/>
						<p className="m-0 text-xs text-muted-foreground">
							Labels are translated per language, like video titles.
						</p>
					</Panel>
					<Panel
						title="Custom code"
						icon={Code}
						open={open === "css"}
						onToggle={() => toggle("css")}
					>
						<Field
							label="CSS"
							htmlFor="css"
							hint="Added after the template's own CSS. Variables: --primary, --link, --radius, --font-body, --font-heading."
						>
							<textarea
								id="css"
								spellCheck={false}
								className={cn(textareaClass, "min-h-40 font-mono text-xs")}
								value={theme.css}
								placeholder={
									":root {\n  --link: #2563EB;\n}\n.site-header { backdrop-filter: blur(8px); }"
								}
								onChange={(e) => set("css", e.target.value)}
							/>
						</Field>
						<Field
							label="Code in <head>"
							htmlFor="head"
							hint={
								d.canEditHead
									? "Analytics or verification tags, on learner pages only."
									: "Only the Owner can change this code, because it runs for everyone who opens the site."
							}
						>
							<textarea
								id="head"
								spellCheck={false}
								className={cn(
									textareaClass,
									"min-h-24 font-mono text-xs",
									!d.canEditHead && "bg-zinc-50 text-muted-foreground",
								)}
								readOnly={!d.canEditHead}
								value={theme.head}
								placeholder="<!-- Analytics or verification tags -->"
								onChange={(e) => set("head", e.target.value)}
							/>
						</Field>
						<p className="m-0 text-xs text-muted-foreground">
							Theme files live in the repo too, for deeper changes. Settings here
							survive updates.
						</p>
					</Panel>
				</aside>
				<main className="flex min-w-0 flex-1 flex-col items-center overflow-auto p-6 max-md:p-3">
					<div
						className="flex h-full min-h-[600px] w-full flex-col overflow-hidden rounded-xl border bg-white shadow-sm transition-[max-width]"
						style={{ maxWidth: DEVICE_WIDTH[device] }}
					>
						<div className="flex h-8 shrink-0 items-center gap-2 border-b bg-zinc-50 px-3 text-xs text-muted-foreground">
							<span className="flex gap-1" aria-hidden="true">
								<span className="size-2 rounded-full bg-zinc-300" />
								<span className="size-2 rounded-full bg-zinc-300" />
								<span className="size-2 rounded-full bg-zinc-300" />
							</span>
							<span className="truncate">
								Preview · {name} · {langName}
							</span>
						</div>
						<iframe
							ref={frame}
							key={previewSrc}
							src={previewSrc}
							title="Preview of the academy"
							className="min-h-0 w-full flex-1 border-0"
						/>
					</div>
				</main>
			</div>
			<Dialog
				open={blocker.state === "blocked"}
				onOpenChange={(o) => !o && blocker.reset?.()}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Leave without publishing?</DialogTitle>
						<DialogDescription>
							Your changes aren't live yet. They'll be lost if you leave.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter className="gap-2">
						<button
							type="button"
							onClick={() => blocker.reset?.()}
							className="inline-flex h-9 items-center rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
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

function MenuEditor({
	items,
	lang,
	langName,
	placeholder,
	withText,
	onChange,
	links,
	compact = false,
}: {
	items: MenuItem[];
	lang: Locale;
	langName: string;
	placeholder: (t: Text) => string;
	withText: (t: Text, v: string) => Text;
	onChange: (items: MenuItem[]) => void;
	/** Courses carry their title in each language. */
	links: { label: string; titles?: Text; href: string; group: string }[];
	compact?: boolean;
}) {
	const [adding, setAdding] = useState("");
	const options: typeof links = [
		...BUILTIN_LINKS.map((l) => ({ ...l, group: "Academy" })),
		...links,
	];
	return (
		<div className="flex flex-col gap-2">
			<SortableList
				label="Menu items"
				items={items}
				onChange={onChange}
				render={(m) => (
					<span className="flex items-center gap-1.5">
						<input
							aria-label={`Label · ${langName}`}
							dir={localeDir(lang)}
							className={cn(inputClass, "h-8 flex-1")}
							value={m.label[lang] ?? ""}
							placeholder={placeholder(m.label) || "Label"}
							onChange={(e) =>
								onChange(
									items.map((x) =>
										x.id === m.id
											? { ...x, label: withText(x.label, e.target.value) }
											: x,
									),
								)
							}
						/>
						<input
							aria-label="Links to"
							className={cn(
								inputClass,
								"h-8 w-[38%] font-mono text-xs",
								compact && "w-[42%]",
							)}
							value={m.href}
							placeholder="/page"
							onChange={(e) =>
								onChange(
									items.map((x) =>
										x.id === m.id ? { ...x, href: e.target.value } : x,
									),
								)
							}
						/>
						<button
							type="button"
							aria-label="Remove"
							onClick={() => onChange(items.filter((x) => x.id !== m.id))}
							className="flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
						>
							<Trash2 className="size-3.5" aria-hidden="true" />
						</button>
					</span>
				)}
			/>
			<select
				aria-label="Add a page, course or link"
				className={cn(inputClass, "h-8 text-[13px]")}
				value={adding}
				onChange={(e) => {
					const v = e.target.value;
					setAdding("");
					if (!v) return;
					if (v === "__link")
						onChange([
							...items,
							{ id: uid(), label: { [lang]: "Link" }, href: "https://" },
						]);
					else {
						const o = options.find((x) => x.href === v);
						if (o)
							onChange([
								...items,
								{ id: uid(), label: o.titles ?? { [lang]: o.label }, href: o.href },
							]);
					}
				}}
			>
				<option value="">Add a page, course or link…</option>
				{["Academy", "Your pages", "Courses"].map((g) =>
					options.some((o) => o.group === g) ? (
						<optgroup key={g} label={g}>
							{options
								.filter((o) => o.group === g)
								.map((o) => (
									<option key={o.href} value={o.href}>
										{o.label}
									</option>
								))}
						</optgroup>
					) : null,
				)}
				<option value="__link">A link to another site</option>
			</select>
		</div>
	);
}

function FooterColumnEditor({
	col,
	lang,
	placeholder,
	withText,
	onChange,
	onRemove,
}: {
	col: FooterColumn;
	lang: Locale;
	placeholder: (t: Text) => string;
	withText: (t: Text, v: string) => Text;
	onChange: (c: FooterColumn) => void;
	onRemove: () => void;
}) {
	return (
		<div className="flex flex-col gap-2 rounded-lg border bg-zinc-50/60 p-2.5">
			<span className="flex items-center gap-1.5">
				<input
					aria-label="Column title"
					dir={localeDir(lang)}
					className={cn(inputClass, "h-8 flex-1 font-medium")}
					value={col.title[lang] ?? ""}
					placeholder={placeholder(col.title) || "Column title"}
					onChange={(e) =>
						onChange({ ...col, title: withText(col.title, e.target.value) })
					}
				/>
				<button
					type="button"
					aria-label="Remove column"
					onClick={onRemove}
					className="flex size-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100"
				>
					<Trash2 className="size-3.5" aria-hidden="true" />
				</button>
			</span>
			<MenuEditor
				compact
				items={col.links}
				lang={lang}
				langName={localeName(lang)}
				placeholder={placeholder}
				withText={withText}
				onChange={(links) => onChange({ ...col, links })}
				links={[]}
			/>
		</div>
	);
}
