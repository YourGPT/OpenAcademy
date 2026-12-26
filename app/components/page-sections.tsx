import { nothingToShow } from "@server/lib/page-model";
import type { ComponentLookup, RenderSection } from "@server/lib/page-resolve";
import { resolvePage } from "@server/lib/page-resolve";
import { templateInfo } from "@server/lib/theme";
import type { PageExtras } from "@server/services/page-render";
import { Award, BookOpen, Check, ChevronDown, PlayCircle, Sparkle } from "lucide-react";
import { Link } from "react-router";
import { CodeFrame } from "@/components/code-frame";
import { CourseCards } from "@/components/course-cards";
import { SmartLink, siteHref } from "@/components/site-header";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { usePreviewState } from "@/lib/preview";
import { useSiteTheme } from "@/lib/site-theme";
import { cn } from "@/lib/utils";

export type SectionExtras = PageExtras & {
	/** The builder's preview: every component, so new sections can be drawn. */
	components?: ComponentLookup | null;
};

type Builtins = Partial<Record<string, (s: RenderSection) => React.ReactNode>>;

/** Sections with nothing in them yet leave no gap on the live page. */
function isBlank(s: RenderSection, extras: SectionExtras): boolean {
	if (s.type === "video") return !extras.videos[str(s.values.lessonId)];
	if (s.type === "image") return !str(s.values.image);
	if (s.type === "embed") return !str(s.values.url);
	return nothingToShow(s.type, s.values);
}

/**
 * A page's sections. In the builder's preview, the unsaved page replaces the loaded one. Built-in
 * blocks (the home page's hero, a page's own content) are drawn by the page through `builtins`.
 */
export function PageSections({
	pageId,
	sections,
	extras,
	builtins = {},
}: {
	pageId: string | null;
	sections: RenderSection[];
	extras: SectionExtras;
	builtins?: Builtins;
}) {
	const locale = useLocale();
	const { site, preview } = useRootData();
	const live = usePreviewState();
	let shown = sections;
	if (preview && pageId && live.page?.id === pageId) {
		shown = resolvePage(live.page.doc, locale, site.defaultLocale, {
			...extras.components,
			...live.page.components,
		}).sections;
	}
	return (
		<>
			{shown.map((s) => (
				<SectionView
					key={s.id}
					s={s}
					extras={extras}
					builtin={builtins[s.type]}
					selected={preview && live.selected === s.id}
					preview={Boolean(preview)}
				/>
			))}
		</>
	);
}

const BG: Record<string, string> = {
	none: "",
	soft: "bg-zinc-50",
	accent: "bg-[color-mix(in_srgb,var(--link)_9%,var(--background))]",
	dark: "bg-zinc-950 text-zinc-50 [--muted-foreground:var(--color-zinc-400)] [--border:var(--color-zinc-800)]",
};
const WIDTH: Record<string, string> = {
	normal: "max-w-[720px]",
	wide: "max-w-[1040px]",
	full: "max-w-[1200px]",
};
const SPACE: Record<string, string> = {
	s: "py-5",
	m: "py-9",
	l: "py-16 max-sm:py-11",
};

function SectionView({
	s,
	extras,
	builtin,
	selected,
	preview,
}: {
	s: RenderSection;
	extras: SectionExtras;
	builtin?: (s: RenderSection) => React.ReactNode;
	selected: boolean;
	preview: boolean;
}) {
	const hideClasses = cn(!s.show.desktop && "md:hidden", !s.show.phone && "max-md:hidden");
	const outline = selected ? "outline outline-2 -outline-offset-2 outline-[#2563EB]" : "";
	if (builtin || s.type === "builtin" || s.type.startsWith("home.")) {
		return (
			<div
				data-section-id={s.id}
				className={cn(hideClasses, outline, preview && "cursor-pointer")}
			>
				{builtin ? builtin(s) : null}
			</div>
		);
	}
	if (!preview && isBlank(s, extras)) return null;
	const center = s.style.align === "center";
	const dark = s.style.bg === "dark";
	return (
		<section
			data-section-id={s.id}
			className={cn(BG[s.style.bg], hideClasses, outline, preview && "cursor-pointer")}
		>
			<div
				className={cn(
					"mx-auto flex flex-col gap-4 px-8 max-sm:px-4",
					WIDTH[s.style.width],
					SPACE[s.style.spacing],
					center ? "items-center text-center" : "items-start",
				)}
			>
				<SectionBody s={s} extras={extras} dark={dark} center={center} preview={preview} />
			</div>
		</section>
	);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

function Button({
	text,
	href,
	primary = true,
	dark = false,
}: {
	text: string;
	href: string;
	primary?: boolean;
	dark?: boolean;
}) {
	const locale = useLocale();
	const { site } = useRootData();
	if (!text) return null;
	return (
		<SmartLink
			href={href ? siteHref(href, locale, site.defaultLocale) : "#"}
			className={cn(
				"inline-flex h-11 items-center justify-center rounded-[var(--button-radius)] px-5 text-[15px] font-medium no-underline",
				primary
					? dark
						? "bg-zinc-50 text-zinc-950 hover:bg-zinc-200"
						: "bg-primary text-primary-foreground hover:bg-primary/90"
					: "border bg-background text-foreground hover:bg-zinc-50",
			)}
		>
			<bdi>{text}</bdi>
		</SmartLink>
	);
}

function Heading({ text, level = 2 }: { text: string; level?: 1 | 2 }) {
	if (!text) return null;
	return level === 1 ? (
		<h1 className="m-0 text-[42px] font-semibold leading-[1.08] tracking-[-0.03em] max-sm:text-[30px]">
			<bdi>{text}</bdi>
		</h1>
	) : (
		<h2 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
			<bdi>{text}</bdi>
		</h2>
	);
}

function Paragraphs({ text, className }: { text: string; className?: string }) {
	if (!text) return null;
	return (
		<>
			{text
				.split(/\n{2,}/)
				.filter(Boolean)
				.map((p, i) => (
					<p
						// biome-ignore lint/suspicious/noArrayIndexKey: paragraphs have no IDs
						key={i}
						className={cn(
							"m-0 max-w-[65ch] whitespace-pre-line leading-relaxed",
							className,
						)}
					>
						<bdi>{p}</bdi>
					</p>
				))}
		</>
	);
}

function SectionBody({
	s,
	extras,
	dark,
	center,
	preview,
}: {
	s: RenderSection;
	extras: SectionExtras;
	dark: boolean;
	center: boolean;
	preview: boolean;
}) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const theme = useSiteTheme();
	const v = s.values;
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	switch (s.type) {
		case "hero": {
			const image = str(v.image);
			const text = (
				<div
					className={cn(
						"flex min-w-0 flex-col gap-4",
						center ? "items-center" : "items-start",
					)}
				>
					{str(v.kicker) ? (
						<span className="text-[13px] font-semibold uppercase tracking-[0.08em] text-link">
							<bdi>{str(v.kicker)}</bdi>
						</span>
					) : null}
					<Heading text={str(v.heading)} level={1} />
					<Paragraphs text={str(v.text)} className="text-lg text-muted-foreground" />
					{str(v.buttonText) ? (
						<div className="pt-2">
							<Button text={str(v.buttonText)} href={str(v.buttonLink)} dark={dark} />
						</div>
					) : null}
				</div>
			);
			if (!image) return text;
			return (
				<div
					className={cn(
						"flex w-full flex-wrap items-center gap-10",
						center && "flex-col",
					)}
				>
					<div className="min-w-0 flex-[999_1_380px]">{text}</div>
					<img
						src={image}
						alt={str(v["image.alt"])}
						className="min-w-0 max-w-full flex-[1_1_320px] rounded-xl border object-cover"
					/>
				</div>
			);
		}
		case "text": {
			const list = arr<string>(v.list).filter(Boolean);
			return (
				<>
					<Heading text={str(v.heading)} />
					<Paragraphs text={str(v.body)} className="text-muted-foreground" />
					{list.length ? (
						<ul className="m-0 flex list-none flex-col gap-2.5 p-0">
							{list.map((item, i) => (
								<li
									// biome-ignore lint/suspicious/noArrayIndexKey: list items have no IDs
									key={i}
									className="flex items-start gap-2.5 text-start"
								>
									<Check
										className="mt-0.5 size-4 shrink-0 text-link"
										aria-hidden="true"
									/>
									<bdi>{item}</bdi>
								</li>
							))}
						</ul>
					) : null}
				</>
			);
		}
		case "image": {
			const image = str(v.image);
			if (!image) return preview ? <Placeholder text="Pick an image" /> : null;
			return (
				<figure className="m-0 flex w-full flex-col gap-2">
					<img
						src={image}
						alt={str(v.alt) || str(v["image.alt"])}
						className="w-full rounded-xl border object-cover"
					/>
					{str(v.caption) ? (
						<figcaption className="text-sm text-muted-foreground">
							<bdi>{str(v.caption)}</bdi>
						</figcaption>
					) : null}
				</figure>
			);
		}
		case "video": {
			const video = extras.videos[str(v.lessonId)];
			if (!video && !preview) return null;
			return (
				<>
					<Heading text={str(v.heading)} />
					{video?.videoUrl ? (
						<div className="flex w-full flex-col gap-2">
							{/* biome-ignore lint/a11y/useMediaCaption: captions are added when the lesson has them */}
							<video
								controls
								preload="metadata"
								poster={video.posterUrl ?? undefined}
								src={video.videoUrl}
								className="aspect-video w-full rounded-xl border bg-black"
							>
								{video.captionsUrl ? (
									<track
										kind="captions"
										src={video.captionsUrl}
										srcLang={video.captionsLang ?? locale}
										label={video.captionsLang ?? locale}
										default
									/>
								) : null}
							</video>
							<Link
								to={path(`/courses/${video.courseSlug}/${video.lessonSlug}`)}
								className="self-start text-sm font-medium text-link"
							>
								{t("site.watchInCourse")}
							</Link>
						</div>
					) : video ? (
						<Link
							to={path(`/courses/${video.courseSlug}/${video.lessonSlug}`)}
							className="flex aspect-video w-full items-center justify-center rounded-xl border bg-media-shade bg-cover bg-center text-media no-underline"
							style={
								video.posterUrl
									? { backgroundImage: `url(${video.posterUrl})` }
									: undefined
							}
						>
							<span className="flex items-center gap-2 rounded-full bg-media-shade/70 px-4 py-2 font-medium">
								<PlayCircle className="size-5" aria-hidden="true" />
								{video.title}
							</span>
						</Link>
					) : preview ? (
						<Placeholder
							text={
								str(v.lessonId)
									? "The video shows on the published page"
									: "Pick a video"
							}
						/>
					) : null}
				</>
			);
		}
		case "buttons": {
			const buttons = arr<{ text: string; link: string; primary?: boolean }>(v.buttons);
			return (
				<div className="flex flex-wrap gap-2.5">
					{buttons.map((b, i) => (
						<Button
							// biome-ignore lint/suspicious/noArrayIndexKey: buttons have no IDs
							key={i}
							text={b.text}
							href={b.link}
							primary={b.primary !== false}
							dark={dark}
						/>
					))}
				</div>
			);
		}
		case "columns": {
			const cols = arr<{ heading: string; text: string }>(v.columns);
			return (
				<>
					<Heading text={str(v.heading)} />
					<div
						className="grid w-full gap-6 text-start"
						style={{
							gridTemplateColumns: `repeat(auto-fit, minmax(min(${cols.length > 3 ? 180 : 220}px, 100%), 1fr))`,
						}}
					>
						{cols.map((c, i) => (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: columns have no IDs
								key={i}
								className="flex flex-col gap-1.5"
							>
								{c.heading ? (
									<h3 className="m-0 text-base font-semibold">
										<bdi>{c.heading}</bdi>
									</h3>
								) : null}
								<Paragraphs
									text={c.text}
									className="text-sm text-muted-foreground"
								/>
							</div>
						))}
					</div>
				</>
			);
		}
		case "quote":
			return (
				<figure className="m-0 flex flex-col gap-4">
					<blockquote
						data-heading=""
						className="m-0 text-2xl font-medium leading-snug tracking-[-0.01em]"
					>
						<bdi>“{str(v.quote)}”</bdi>
					</blockquote>
					{str(v.author) ? (
						<figcaption className="text-sm text-muted-foreground">
							<span
								className={cn(
									"font-medium",
									dark ? "text-zinc-50" : "text-foreground",
								)}
							>
								<bdi>{str(v.author)}</bdi>
							</span>
							{str(v.role) ? (
								<>
									{" · "}
									<bdi>{str(v.role)}</bdi>
								</>
							) : null}
						</figcaption>
					) : null}
				</figure>
			);
		case "courses": {
			const ids = arr<string>(v.courseIds);
			const list = ids.length
				? ids
						.map((id) => extras.courses.find((c) => c.id === id))
						.filter((c): c is NonNullable<typeof c> => Boolean(c))
				: extras.courses;
			return (
				<>
					<Heading text={str(v.heading)} />
					<div className="w-full text-start">
						<CourseCards courses={list} base={templateInfo(theme.template).base} />
					</div>
				</>
			);
		}
		case "paths":
			return (
				<>
					<Heading text={str(v.heading) || t("home.pathsTitle")} />
					<Paragraphs text={str(v.text)} className="text-muted-foreground" />
					<div className="grid w-full grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-4 text-start">
						{extras.paths
							.filter((p) => p.courses > 0 || preview)
							.map((p) => (
								<Link
									key={p.id}
									to={path(`/courses?path=${p.slug}`)}
									className="flex flex-col gap-2 rounded-xl border bg-card p-5 text-foreground no-underline hover:shadow-sm"
								>
									<BookOpen className="size-5 text-link" aria-hidden="true" />
									<span className="font-semibold">{p.title}</span>
									{p.description ? (
										<span className="text-sm text-muted-foreground">
											{p.description}
										</span>
									) : null}
								</Link>
							))}
					</div>
				</>
			);
		case "tutor": {
			const first = extras.courses.find((c) => c.first);
			if (!extras.tutor || !first)
				return preview ? (
					<Placeholder text="Shows when the tutor and a course are set up" />
				) : null;
			const starters = arr<string>(v.starters).filter(Boolean);
			const lesson = path(`/courses/${first.slug}/${first.first}`);
			return (
				<div className="flex w-full flex-col gap-4 rounded-xl border bg-card p-6 text-start text-foreground">
					<span className="flex items-center gap-2 font-semibold">
						<Sparkle className="size-4 text-link" aria-hidden="true" />
						<bdi>{str(v.heading) || t("site.askTutor")}</bdi>
					</span>
					{starters.length ? (
						<div className="flex flex-wrap gap-2">
							{starters.map((q, i) => (
								<Link
									// biome-ignore lint/suspicious/noArrayIndexKey: starters have no IDs
									key={i}
									to={lesson}
									className="rounded-full border px-3 py-1.5 text-sm text-foreground no-underline hover:bg-zinc-50"
								>
									<bdi>{q}</bdi>
								</Link>
							))}
						</div>
					) : null}
					<p className="m-0 text-sm text-muted-foreground">{t("site.tutorNote")}</p>
					<Link
						to={lesson}
						className="inline-flex h-10 items-center self-start rounded-[var(--button-radius)] bg-primary px-4 text-sm font-medium text-primary-foreground no-underline"
					>
						{t("site.askTutor")}
					</Link>
				</div>
			);
		}
		case "cert": {
			const course = extras.courses.find((c) => c.id === str(v.courseId));
			return (
				<>
					<Heading text={str(v.heading)} />
					<Paragraphs text={str(v.text)} className="text-muted-foreground" />
					<ol className="m-0 grid w-full list-none grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3 p-0 text-start">
						{[t("site.certStep1"), t("site.certStep2"), t("site.certStep3")].map(
							(step, i) => (
								<li
									key={step}
									className="flex items-center gap-3 rounded-xl border bg-card p-4 text-foreground"
								>
									<span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 font-mono text-sm font-semibold">
										{i === 2 ? (
											<Award className="size-4" aria-hidden="true" />
										) : (
											i + 1
										)}
									</span>
									{step}
								</li>
							),
						)}
					</ol>
					{course ? (
						<Button
							text={t("site.certButton")}
							href={`/courses/${course.slug}`}
							dark={dark}
						/>
					) : null}
				</>
			);
		}
		case "faq": {
			const items = arr<{ q: string; a: string }>(v.items).filter((x) => x.q);
			return (
				<>
					<Heading text={str(v.heading)} />
					<div className="flex w-full flex-col divide-y rounded-xl border bg-card text-start text-foreground">
						{items.map((item, i) => (
							<details
								// biome-ignore lint/suspicious/noArrayIndexKey: questions have no IDs
								key={i}
								open={i === 0}
								className="group px-5 py-4"
							>
								<summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium [&::-webkit-details-marker]:hidden">
									<bdi>{item.q}</bdi>
									<ChevronDown
										className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
										aria-hidden="true"
									/>
								</summary>
								<Paragraphs
									text={item.a}
									className="pt-2 text-sm text-muted-foreground"
								/>
							</details>
						))}
					</div>
				</>
			);
		}
		case "stats": {
			const items = arr<{ value: string; label: string }>(v.items).filter((x) => x.value);
			return (
				<>
					<Heading text={str(v.heading)} />
					<dl className="m-0 grid w-full grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-6">
						{items.map((x, i) => (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: figures have no IDs
								key={i}
								className="flex flex-col gap-1"
							>
								<dt className="order-2 text-sm text-muted-foreground">
									<bdi>{x.label}</bdi>
								</dt>
								<dd className="m-0 text-4xl font-semibold tracking-[-0.03em]">
									<bdi>{x.value}</bdi>
								</dd>
							</div>
						))}
					</dl>
				</>
			);
		}
		case "cta":
			return (
				<>
					<Heading text={str(v.heading)} />
					<Paragraphs text={str(v.text)} className="text-muted-foreground" />
					{str(v.buttonText) ? (
						<div className="pt-1">
							<Button text={str(v.buttonText)} href={str(v.buttonLink)} dark={dark} />
						</div>
					) : null}
				</>
			);
		case "embed": {
			const url = str(v.url);
			if (!url) return preview ? <Placeholder text="Add the address to embed" /> : null;
			const height = Math.max(120, Math.min(2000, Number(v.height) || 480));
			return (
				<iframe
					src={url}
					title={str(v.title) || "Embedded content"}
					loading="lazy"
					referrerPolicy="strict-origin-when-cross-origin"
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
					className="w-full rounded-xl border bg-white"
					style={{ height }}
				/>
			);
		}
		case "html":
		case "component":
			if (!s.code) return null;
			return (
				<div className="w-full">
					<CodeFrame
						html={s.code.html}
						css={s.code.css}
						themeVars={extras.frameVars}
						scripts={extras.scripts}
						title={s.code.name}
					/>
				</div>
			);
		default:
			return null;
	}
}

function Placeholder({ text }: { text: string }) {
	return (
		<div className="flex min-h-24 w-full items-center justify-center rounded-xl border border-dashed text-sm text-muted-foreground">
			{text}
		</div>
	);
}
