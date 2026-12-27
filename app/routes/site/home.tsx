import { courses as coursesTable, lessons, progress } from "@db/schema";
import { isLocale, type Locale, localeName, translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { signMediaUrl } from "@server/lib/media";
import type { RenderSection } from "@server/lib/page-resolve";
import { can } from "@server/lib/permissions";
import { type BaseTemplate, templateInfo } from "@server/lib/theme";
import { getCourse, lessonProgress, listPaths } from "@server/services/catalog";
import { type CourseCard, courseCards } from "@server/services/page-render";
import { loadPageView } from "@server/services/page-view";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import {
	ArrowRight,
	BookOpen,
	Headphones,
	Languages,
	LayoutDashboard,
	Play,
	PlayCircle,
	PlaySquare,
	Sparkle,
	TrendingUp,
	Wrench,
} from "lucide-react";
import { useState } from "react";
import { data, Link } from "react-router";
import { CourseCards } from "@/components/course-cards";
import { CustomPage, customPageMeta } from "@/components/custom-page";
import { PageSections } from "@/components/page-sections";
import { formatTime } from "@/components/player/video-player";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import { SiteHeader, SmartLink, siteHref } from "@/components/site-header";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { useSiteName, useSiteTheme } from "@/lib/site-theme";
import { cn } from "@/lib/utils";
import type { RootData } from "@/root";
import type { Route } from "./+types/home";

const sampleCourses = (language: string): CourseCard[] =>
	[
		{ title: "Getting started", summary: "The basics, in five short videos.", lessons: 5 },
		{ title: "Working as a team", summary: "Invite people and share work.", lessons: 4 },
		{ title: "Tips from the experts", summary: "Small things that save time.", lessons: 7 },
	].map((c, i) => ({
		...c,
		id: `sample-${i}`,
		slug: `sample-${i}`,
		label: null,
		pathSlug: null,
		durationSec: c.lessons * 110,
		languages: [language],
		first: "sample",
		posterUrl: null,
		hasExam: i === 0,
	}));

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { env, db, session, site } = ctx;
	// A page made in the page builder, at the root of the site (/webinar).
	if (params.lang && !(site.locales as string[]).includes(params.lang)) {
		const view = await loadPageView(ctx, request, params.lang, site.defaultLocale);
		if (!view) throw data(null, { status: 404 });
		return { kind: "page" as const, view };
	}
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const [cards, paths] = await Promise.all([
		courseCards(env, db, locale, site.locales),
		listPaths(db, locale),
	]);
	// Until setup is finished, only the wizard's preview gets here. It shows each template with
	// some courses, since a new academy has none.
	const sample = !site.setupComplete && !cards.length;
	const courses = sample ? sampleCourses(site.defaultLocale) : cards;

	// The first lesson of the first course, for the heroes.
	let firstLesson: {
		title: string;
		durationSec: number | null;
		posterKey: string | null;
	} | null = sample
		? { title: "Create your first project", durationSec: 95, posterKey: null }
		: null;
	for (const c of sample ? [] : courses) {
		const detail = await getCourse(db, { id: c.id }, locale);
		const first = detail?.lessons.find((l) => l.status === "published");
		if (first) {
			firstLesson = {
				title: first.title,
				durationSec: first.durationSec,
				posterKey: first.posterKey,
			};
			break;
		}
	}
	// The signed-in learner's most recent unfinished lesson, in any course they've watched
	// (a link-only course too: they reached it through its link).
	const last = session
		? await db
				.select({ lessonId: progress.lessonId, courseId: lessons.courseId })
				.from(progress)
				.innerJoin(lessons, eq(lessons.id, progress.lessonId))
				.innerJoin(coursesTable, eq(coursesTable.id, lessons.courseId))
				.where(
					and(
						eq(progress.userId, session.user.id),
						isNull(progress.completedAt),
						eq(lessons.status, "published"),
						ne(coursesTable.visibility, "hidden"),
					),
				)
				.orderBy(desc(progress.updatedAt))
				.get()
		: null;
	let resume = null;
	if (session && last) {
		const detail = await getCourse(db, { id: last.courseId }, locale);
		const published = detail?.lessons.filter((l) => l.status === "published") ?? [];
		const i = published.findIndex((l) => l.id === last.lessonId);
		if (detail && i >= 0) {
			const watched = await lessonProgress(
				db,
				session.user.id,
				published.map((l) => l.id),
			);
			const done = published.filter((l) => watched.get(l.id)?.completedAt).length;
			const l = published[i];
			resume = {
				course: detail.course.slug,
				courseTitle: detail.title,
				lesson: l.slug,
				title: l.title,
				n: i + 1,
				total: published.length,
				positionSec: watched.get(l.id)?.positionSec ?? 0,
				pct: Math.round((done / published.length) * 100),
				posterUrl: l.posterKey ? await signMediaUrl(env, db, l.posterKey) : null,
			};
		}
	}
	const view = await loadPageView(ctx, request, "@home", locale, { courses });
	return {
		kind: "home" as const,
		courses,
		paths: paths
			.map((p) => ({ ...p, courses: courses.filter((c) => c.pathSlug === p.slug).length }))
			.filter((p) => p.courses > 0),
		resume,
		first: firstLesson
			? {
					title: firstLesson.title,
					durationSec: firstLesson.durationSec,
					posterUrl: firstLesson.posterKey
						? await signMediaUrl(env, db, firstLesson.posterKey)
						: null,
				}
			: null,
		staff: can(session?.user.role, "admin.access"),
		locale,
		view: view!,
	};
}

export function meta({ matches, loaderData }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root) return [];
	if (loaderData?.kind === "page") return customPageMeta(root, loaderData.view);
	const title = root.site.name;
	const description = translate(root.locale, "home.sub");
	return [
		{ title },
		{ name: "description", content: description },
		{ property: "og:title", content: title },
		{ property: "og:description", content: description },
		{ property: "og:type", content: "website" },
	];
}

type HomeData = Extract<Route.ComponentProps["loaderData"], { kind: "home" }>;

const PATH_ICONS: Record<string, typeof Headphones> = {
	support: Headphones,
	sales: TrendingUp,
	operations: Wrench,
};

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : "");

/** The home page: the template's hero, learning paths, courses and call to action, plus any sections added in the page builder. */
export default function Home({ loaderData }: Route.ComponentProps) {
	if (loaderData.kind === "page") return <CustomPage view={loaderData.view} />;
	return <HomePage d={loaderData} />;
}

function HomePage({ d }: { d: HomeData }) {
	const t = useT();
	const theme = useSiteTheme();
	const base = templateInfo(theme.template).base;
	const [filter, setFilter] = useState<string>("all");
	return (
		<>
			<a
				href="#main"
				className="sr-only focus:not-sr-only focus:absolute focus:m-2 focus:rounded focus:bg-white focus:p-2"
			>
				{t("common.skipToContent")}
			</a>
			<SiteHeader />
			<main id="main">
				<PageSections
					pageId={d.view.pageId}
					sections={d.view.sections}
					extras={d.view.extras}
					builtins={{
						"home.hero": (s) => <HomeHero d={d} s={s} base={base} />,
						"home.paths": (s) =>
							d.paths.length ? (
								<HomePaths d={d} s={s} base={base} onPick={setFilter} />
							) : null,
						"home.courses": (s) => (
							<HomeCourses
								d={d}
								s={s}
								base={base}
								filter={filter}
								setFilter={setFilter}
							/>
						),
						"home.cta": (s) => <HomeCta d={d} s={s} base={base} />,
					}}
				/>
			</main>
		</>
	);
}

function useHeroText(d: HomeData, s: RenderSection, base: BaseTemplate) {
	const t = useT();
	const { user } = useRootData();
	const name = useSiteName();
	const fallback =
		user && d.resume
			? t("home.signedInTitle")
			: base === "editorial"
				? t("home.editorialTitle")
				: base === "studio"
					? t("home.studioTitle")
					: t("home.title", { academy: name });
	return {
		kicker: str(s.values.kicker) || (base === "editorial" ? name : ""),
		heading: str(s.values.heading) || fallback,
		text: str(s.values.text) || t("home.sub"),
	};
}

function HomeHero({ d, s, base }: { d: HomeData; s: RenderSection; base: BaseTemplate }) {
	const t = useT();
	const locale = useLocale();
	const { site, user } = useRootData();
	const { openSignIn } = useSignIn();
	const text = useHeroText(d, s, base);
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const first = d.courses[0];
	const firstLesson = first?.first ? path(`/courses/${first.slug}/${first.first}`) : null;
	const languageList = new Intl.ListFormat(locale, { type: "conjunction" }).format(
		site.locales.map((l) => localeName(l as Locale)),
	);
	const pill = "rounded-[var(--button-radius)]";

	if (base === "studio") {
		return (
			<>
				<section className="mx-auto flex max-w-[1200px] flex-col items-center gap-5 px-8 pb-10 pt-12 text-center max-sm:px-4">
					{site.locales.length > 1 ? (
						<span className="flex h-[30px] items-center gap-2 rounded-full border bg-zinc-50 px-3 text-[13px] text-zinc-700">
							<Languages className="size-3.5 text-link" aria-hidden="true" />
							{t("home.badge", { languages: languageList })}
						</span>
					) : null}
					<h1 className="m-0 max-w-[860px] text-[64px] font-bold leading-[1.02] tracking-[-0.04em] max-sm:text-[38px]">
						<bdi>{text.heading}</bdi>
					</h1>
					<p className="m-0 max-w-[600px] text-lg leading-relaxed text-muted-foreground">
						<bdi>{text.text}</bdi>
					</p>
				</section>
				{first ? (
					<section className="mx-auto max-w-[1200px] px-8 pb-16 max-sm:px-4">
						<div
							className="relative aspect-[21/9] overflow-hidden rounded-2xl border bg-cover bg-center max-sm:aspect-[4/3]"
							style={{
								backgroundImage: d.first?.posterUrl
									? `linear-gradient(0deg, rgba(0,0,0,0.85), rgba(0,0,0,0.25) 65%), url(${d.first.posterUrl})`
									: "radial-gradient(120% 120% at 80% 0%, var(--primary) 0%, #18181B 55%, #09090B 100%)",
							}}
						>
							<div className="absolute bottom-8 start-8 flex flex-col gap-2 text-start text-media max-sm:bottom-5 max-sm:start-5">
								<span className="text-[13px] text-media/80">
									{t("site.lessonN", { n: 1 })}
									{d.first?.durationSec
										? ` · ${formatTime(d.first.durationSec)}`
										: ""}
								</span>
								<span className="text-[28px] font-semibold tracking-[-0.02em] max-sm:text-xl">
									{d.first?.title ?? first.title}
								</span>
								{firstLesson ? (
									<span className="mt-1.5 flex flex-wrap gap-2.5">
										<Link
											to={firstLesson}
											className="flex h-11 items-center gap-2 rounded-full bg-media px-5 text-[15px] font-semibold text-media-shade no-underline"
										>
											<Play className="size-4" aria-hidden="true" />
											{t("site.play")}
										</Link>
										<Link
											to={firstLesson}
											className="flex h-11 items-center gap-2 rounded-full border border-media/40 bg-media-shade/30 px-[18px] text-[15px] font-medium text-media no-underline backdrop-blur-sm"
										>
											<Sparkle className="size-4" aria-hidden="true" />
											{t("site.askTutor")}
										</Link>
									</span>
								) : null}
							</div>
							<span className="absolute end-8 top-7 flex gap-1.5 max-sm:hidden">
								{first.languages.map((l) => (
									<span
										key={l}
										className="rounded bg-media px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase text-media-shade"
									>
										{l}
									</span>
								))}
							</span>
						</div>
					</section>
				) : null}
			</>
		);
	}

	if (base === "editorial") {
		return (
			<section className="mx-auto flex max-w-[1160px] flex-wrap items-center gap-12 px-8 pb-16 pt-[72px] max-sm:px-4 max-sm:pt-10">
				<div className="flex min-w-0 flex-[999_1_480px] flex-col items-start gap-[22px]">
					{text.kicker ? (
						<span className="text-[13px] font-semibold uppercase tracking-[0.08em] text-link">
							<bdi>{text.kicker}</bdi>
						</span>
					) : null}
					<h1 className="m-0 text-[64px] font-semibold leading-[1.02] tracking-[-0.03em] max-sm:text-[40px]">
						<bdi>{text.heading}</bdi>
					</h1>
					<p className="m-0 max-w-[520px] text-lg leading-relaxed text-muted-foreground">
						<bdi>{text.text}</bdi>
					</p>
					<span className="flex flex-wrap gap-2.5">
						{first ? (
							<Link
								to={path(`/courses/${first.slug}`)}
								className={cn(
									"flex h-[46px] items-center gap-2 bg-primary px-[22px] text-[15px] font-medium text-primary-foreground no-underline",
									pill,
								)}
							>
								<PlayCircle className="size-4" aria-hidden="true" />
								{t("site.startLearning")}
							</Link>
						) : null}
						<Link
							to={path("/courses")}
							className={cn(
								"flex h-[46px] items-center border bg-card px-[22px] text-[15px] font-medium text-foreground no-underline",
								pill,
							)}
						>
							{t("site.seeAllCourses")}
						</Link>
					</span>
				</div>
				{first ? (
					<Link
						to={firstLesson ?? path(`/courses/${first.slug}`)}
						className="min-w-0 flex-[1_1_380px] overflow-hidden rounded-3xl border bg-card text-foreground no-underline shadow-[0_24px_48px_-28px_rgba(20,83,45,0.35)]"
					>
						<span
							className="flex aspect-video items-center justify-center bg-cover bg-center"
							style={{
								backgroundImage: d.first?.posterUrl
									? `url(${d.first.posterUrl})`
									: "linear-gradient(135deg, var(--primary) 0%, var(--link) 140%)",
							}}
						>
							<span className="flex size-14 items-center justify-center rounded-full bg-media text-[var(--primary)]">
								<Play className="size-6" aria-hidden="true" />
							</span>
						</span>
						<span className="flex flex-col gap-2.5 px-[18px] py-4">
							<span className="text-xs text-muted-foreground">
								{t("site.lessonN", { n: 1 })} · {d.first?.title ?? first.title}
							</span>
							<span className="flex items-center gap-2 self-start rounded-2xl bg-zinc-100 px-3 py-2 text-[13px]">
								<Sparkle className="size-3.5 text-link" aria-hidden="true" />
								{t("site.askTutor")}
							</span>
						</span>
					</Link>
				) : null}
			</section>
		);
	}

	// Classic: the lesson to continue, or the first lesson, beside the text.
	const resumeHref = d.resume ? path(`/courses/${d.resume.course}/${d.resume.lesson}`) : null;
	const card = d.resume
		? {
				href: resumeHref!,
				label: `${t("home.continueLabel", { n: d.resume.n, total: d.resume.total })} · ${formatTime(d.resume.positionSec)}`,
				title: d.resume.title,
				courseTitle: d.resume.courseTitle,
				posterUrl: d.resume.posterUrl,
				pct: d.resume.pct as number | null,
				n: d.resume.n,
			}
		: first && d.first
			? {
					href: firstLesson ?? path(`/courses/${first.slug}`),
					label: t("site.lessonN", { n: 1 }),
					title: d.first.title,
					courseTitle: first.title,
					posterUrl: d.first.posterUrl,
					pct: null,
					n: 1,
				}
			: null;
	return (
		<section className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-12 px-8 pb-16 pt-14 max-sm:px-4 max-sm:pt-10">
			<div className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
				{site.locales.length > 1 ? (
					<span className="flex items-center gap-2 self-start rounded-full border px-3 py-1 text-[13px] text-zinc-600">
						<Languages className="size-3.5" aria-hidden="true" />
						{t("home.badge", { languages: languageList })}
					</span>
				) : null}
				{text.kicker ? (
					<span className="text-[13px] font-semibold uppercase tracking-[0.08em] text-link">
						<bdi>{text.kicker}</bdi>
					</span>
				) : null}
				<h1 className="m-0 text-[44px] font-semibold leading-[1.08] tracking-[-0.03em] max-sm:text-[32px]">
					<bdi>{text.heading}</bdi>
				</h1>
				<p className="m-0 max-w-[540px] text-[17px] leading-[1.6] text-muted-foreground">
					<bdi>{text.text}</bdi>
				</p>
				<div className="flex flex-wrap gap-2">
					{resumeHref ? (
						<Link
							to={resumeHref}
							className={cn(
								"flex h-11 items-center gap-2 bg-primary px-[18px] font-medium text-primary-foreground no-underline hover:bg-primary/90",
								pill,
							)}
						>
							<PlayCircle className="size-4" aria-hidden="true" />
							{t("course.continue")}
						</Link>
					) : first?.first ? (
						<Link
							to={path(`/courses/${first.slug}`)}
							className={cn(
								"flex h-11 items-center gap-2 bg-primary px-[18px] font-medium text-primary-foreground no-underline hover:bg-primary/90",
								pill,
							)}
						>
							<PlayCircle className="size-4" aria-hidden="true" />
							{t("home.startFirst")}
						</Link>
					) : !user ? (
						<button
							type="button"
							onClick={() => openSignIn("signin")}
							className={cn(
								"flex h-11 items-center bg-primary px-[18px] font-medium text-primary-foreground hover:bg-primary/90",
								pill,
							)}
						>
							{t("common.signIn")}
						</button>
					) : null}
					{d.courses.length ? (
						<a
							href="#courses"
							className={cn(
								"flex h-11 items-center border px-4 font-medium text-foreground no-underline hover:bg-zinc-50",
								pill,
							)}
						>
							{t("home.browse")}
						</a>
					) : null}
					{d.staff ? (
						<Link
							to="/admin"
							className={cn(
								"flex h-11 items-center gap-2 border px-4 font-medium text-foreground no-underline hover:bg-zinc-50",
								pill,
							)}
						>
							<LayoutDashboard className="size-4" aria-hidden="true" />
							{t("common.openAdmin")}
						</Link>
					) : null}
				</div>
				<ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-sm text-zinc-600">
					<li className="flex items-center gap-1.5">
						<PlaySquare className="size-4" aria-hidden="true" />
						{t("home.point1")}
					</li>
					<li className="flex items-center gap-1.5">
						<Sparkle className="size-4" aria-hidden="true" />
						{t("home.point2")}
					</li>
					<li className="flex items-center gap-1.5">
						<Languages className="size-4" aria-hidden="true" />
						{t("home.point3")}
					</li>
				</ul>
			</div>
			<div className="flex min-w-0 flex-[1_1_360px] flex-col gap-3">
				{card ? (
					<Link
						to={card.href}
						className="flex flex-col overflow-hidden rounded-[14px] border bg-card text-foreground no-underline shadow-[0_1px_2px_rgba(0,0,0,0.05),0_12px_32px_-12px_rgba(0,0,0,0.12)] hover:shadow-md"
					>
						<span
							className="relative flex aspect-video items-center justify-center bg-media-shade bg-cover bg-center"
							style={
								card.posterUrl
									? { backgroundImage: `url(${card.posterUrl})` }
									: {
											backgroundImage:
												"linear-gradient(135deg,#18181B 0%,#27272A 60%,var(--link) 130%)",
										}
							}
						>
							<span className="flex size-12 items-center justify-center rounded-full bg-media-shade/80 text-media">
								<Play className="size-[18px] rtl:rotate-180" aria-hidden="true" />
							</span>
						</span>
						<span className="flex flex-col gap-2.5 px-[18px] pb-[18px] pt-4">
							<span className="text-xs text-muted-foreground">{card.label}</span>
							<span className="font-semibold">{card.title}</span>
							{card.pct !== null ? (
								<span className="flex items-center gap-2.5">
									<span className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200">
										<span
											className="block h-full rounded-full bg-primary"
											style={{ width: `${card.pct}%` }}
										/>
									</span>
									<span className="text-xs text-muted-foreground">
										{card.pct}%
									</span>
								</span>
							) : (
								<span className="text-xs text-muted-foreground">
									{card.courseTitle}
								</span>
							)}
						</span>
					</Link>
				) : (
					<div
						aria-hidden="true"
						className="aspect-[16/10] w-full rounded-[14px] bg-[linear-gradient(135deg,#18181B_0%,#27272A_60%,var(--link)_130%)]"
					/>
				)}
				{card ? (
					// A glimpse of the tutor beside each lesson.
					<div
						aria-hidden="true"
						className="ms-12 flex flex-col gap-2.5 rounded-[14px] border bg-card p-3.5 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.15)] max-sm:ms-6"
					>
						<span className="flex items-center gap-2 text-[13px] font-semibold">
							<span className="flex size-6 items-center justify-center rounded-full bg-blue-50 text-link">
								<Sparkle className="size-3.5" />
							</span>
							{t("tutor.title")}
						</span>
						<span className="self-start rounded-[10px] bg-zinc-100 px-2.5 py-2 text-[13px] leading-normal">
							{t("tutor.greet")}
						</span>
						<span className="flex items-center gap-1.5 self-start rounded-md border px-2 py-1 text-xs font-medium">
							<PlayCircle className="size-3 text-link" />
							{t("site.lessonN", { n: card.n })} · {card.title}
						</span>
					</div>
				) : null}
			</div>
		</section>
	);
}

function HomePaths({
	d,
	s,
	base,
	onPick,
}: {
	d: HomeData;
	s: RenderSection;
	base: BaseTemplate;
	onPick: (slug: string) => void;
}) {
	const t = useT();
	return (
		<section id="paths" className={cn(base === "classic" ? "border-t bg-zinc-50" : "")}>
			<div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-8 py-14 max-sm:px-4">
				<div className="flex flex-col gap-1.5">
					<h2 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
						<bdi>{str(s.values.heading) || t("home.pathsTitle")}</bdi>
					</h2>
					<p className="m-0 text-muted-foreground">
						<bdi>{str(s.values.text) || t("home.pathsSub")}</bdi>
					</p>
				</div>
				<div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-4">
					{d.paths.map((p) => {
						const Icon = PATH_ICONS[p.slug] ?? BookOpen;
						return (
							<button
								key={p.id}
								type="button"
								onClick={() => {
									onPick(p.slug);
									document
										.getElementById("courses")
										?.scrollIntoView({ behavior: "smooth" });
								}}
								className={cn(
									"flex flex-col gap-3 border bg-card p-5 text-start text-foreground hover:shadow-sm",
									base === "editorial" ? "rounded-3xl" : "rounded-xl",
								)}
							>
								<Icon className="size-5 text-link" aria-hidden="true" />
								<span className="flex flex-col gap-1">
									<span className="font-semibold">{p.title}</span>
									{p.description ? (
										<span className="text-sm leading-normal text-muted-foreground">
											{p.description}
										</span>
									) : null}
								</span>
								<span className="mt-auto flex items-center gap-1.5 text-sm font-medium">
									{t("home.startPath")}
									<ArrowRight
										className="size-4 rtl:rotate-180"
										aria-hidden="true"
									/>
								</span>
							</button>
						);
					})}
				</div>
			</div>
		</section>
	);
}

function HomeCourses({
	d,
	s,
	base,
	filter,
	setFilter,
}: {
	d: HomeData;
	s: RenderSection;
	base: BaseTemplate;
	filter: string;
	setFilter: (v: string) => void;
}) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const shown = filter === "all" ? d.courses : d.courses.filter((c) => c.pathSlug === filter);
	const heading =
		str(s.values.heading) ||
		(base === "editorial" ? t("home.navCourses") : t("home.coursesTitle"));
	return (
		<section id="courses" className={cn(base === "classic" && "border-t")}>
			<div
				className={cn(
					"mx-auto flex max-w-[1200px] flex-col gap-6 px-8 max-sm:px-4",
					base === "classic" ? "py-14" : "pb-16 pt-2",
				)}
			>
				<div className="flex flex-wrap items-end justify-between gap-4">
					<div className="flex flex-col gap-1.5">
						<h2
							className={cn(
								"m-0 font-semibold tracking-[-0.02em]",
								base === "editorial"
									? "text-[40px]"
									: base === "studio"
										? "text-[28px]"
										: "text-2xl",
							)}
						>
							<bdi>{heading}</bdi>
						</h2>
						{base === "classic" ? (
							<p className="m-0 text-muted-foreground">
								<bdi>{str(s.values.text) || t("home.coursesSub")}</bdi>
							</p>
						) : str(s.values.text) ? (
							<p className="m-0 text-muted-foreground">
								<bdi>{str(s.values.text)}</bdi>
							</p>
						) : null}
					</div>
					{base === "editorial" ? (
						<Link
							to={localizedPath("/courses", locale, site.defaultLocale)}
							className="text-sm font-medium text-link"
						>
							{t("site.coursesTitle")}
						</Link>
					) : d.paths.length ? (
						<div
							role="tablist"
							aria-label={heading}
							className="flex gap-0.5 rounded-[var(--button-radius)] border bg-zinc-100 p-[3px]"
						>
							{[{ slug: "all", title: t("home.filterAll") }, ...d.paths].map((p) => (
								<button
									key={p.slug}
									type="button"
									role="tab"
									aria-selected={filter === p.slug}
									onClick={() => setFilter(p.slug)}
									className={cn(
										"h-8 rounded-[var(--button-radius)] px-3 text-sm font-medium",
										filter === p.slug
											? "bg-background shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
											: "text-zinc-500",
									)}
								>
									{p.title}
								</button>
							))}
						</div>
					) : null}
				</div>
				<CourseCards courses={shown} base={base} emptyText={t("home.empty")} />
			</div>
		</section>
	);
}

function HomeCta({ d, s, base }: { d: HomeData; s: RenderSection; base: BaseTemplate }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const first = d.courses[0];
	const editorial = base === "editorial";
	const heading = str(s.values.heading) || (editorial ? t("site.helpTitle") : t("site.ctaTitle"));
	const text = str(s.values.text) || (editorial ? t("site.helpSub") : t("site.ctaSub"));
	const fallbackHref = first
		? localizedPath(
				first.first ? `/courses/${first.slug}/${first.first}` : `/courses/${first.slug}`,
				locale,
				site.defaultLocale,
			)
		: localizedPath("/courses", locale, site.defaultLocale);
	const href = str(s.values.buttonLink)
		? siteHref(str(s.values.buttonLink), locale, site.defaultLocale)
		: fallbackHref;
	const button =
		str(s.values.buttonText) || (editorial ? t("site.askTutor") : t("site.ctaButton"));
	return (
		<section className="mx-auto max-w-[1200px] px-8 pb-20 max-sm:px-4">
			<div
				className={cn(
					"flex flex-wrap items-center gap-x-8 gap-y-5 px-10 py-9 max-sm:px-6",
					editorial
						? "rounded-[28px] bg-primary text-primary-foreground"
						: base === "studio"
							? "rounded-2xl border bg-[linear-gradient(90deg,var(--card),color-mix(in_srgb,var(--primary)_35%,var(--card)))]"
							: "rounded-2xl bg-zinc-950 text-zinc-50",
				)}
			>
				<span className="flex flex-[1_1_380px] flex-col gap-2">
					<span
						data-heading=""
						className={cn(
							"font-semibold tracking-[-0.02em]",
							editorial ? "text-[34px] leading-tight" : "text-[22px]",
						)}
					>
						<bdi>{heading}</bdi>
					</span>
					<span
						className={cn(
							"text-[15px] leading-relaxed",
							base === "studio" ? "text-muted-foreground" : "opacity-80",
						)}
					>
						<bdi>{text}</bdi>
					</span>
				</span>
				<SmartLink
					href={href}
					className={cn(
						"flex h-11 items-center gap-2 rounded-[var(--button-radius)] px-5 text-[15px] font-medium no-underline",
						base === "studio"
							? "bg-primary text-primary-foreground"
							: editorial
								? "bg-primary-foreground text-[var(--primary)]"
								: "bg-zinc-50 text-zinc-950 hover:bg-zinc-200",
					)}
				>
					{editorial ? <Sparkle className="size-4" aria-hidden="true" /> : null}
					{button}
					{editorial ? null : (
						<ArrowRight className="size-4 rtl:rotate-180" aria-hidden="true" />
					)}
				</SmartLink>
			</div>
		</section>
	);
}
