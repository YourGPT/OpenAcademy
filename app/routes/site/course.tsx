import { isLocale, type Locale, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { signMediaUrl } from "@server/lib/media";
import { can } from "@server/lib/permissions";
import { getSetting } from "@server/lib/settings";
import { getCourse, lessonProgress, resolveLanguages } from "@server/services/catalog";
import { examState, getExam } from "@server/services/exams";
import {
	Check,
	ChevronRight,
	Clock,
	Languages,
	PlayCircle,
	PlaySquare,
	Sparkle,
} from "lucide-react";
import { Link } from "react-router";
import { ExamCard } from "@/components/certification/exam-card";
import { LinkedText } from "@/components/linked-text";
import { formatTime } from "@/components/player/video-player";
import { SiteHeader } from "@/components/site-header";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { courseNotHere } from "@/lib/moved-course";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/course";

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { db, session, site, env } = ctx;
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const detail = await getCourse(db, { slug: params.courseSlug }, locale);
	if (
		!detail ||
		(detail.course.visibility === "hidden" && !can(session?.user.role, "admin.access"))
	) {
		throw await courseNotHere(ctx, request, params.courseSlug, locale);
	}
	const mode = await getSetting(db, "languages.fallback");
	const lessons = detail.lessons.filter(
		(l) => l.status === "published" && !resolveLanguages(l, locale, mode).hidden,
	);
	const progress = session
		? await lessonProgress(
				db,
				session.user.id,
				lessons.map((l) => l.id),
			)
		: new Map();
	const rows = lessons.map((l) => {
		const p = progress.get(l.id);
		return {
			id: l.id,
			slug: l.slug,
			title: l.title,
			durationSec: l.durationSec,
			chapters: l.chapterCount,
			done: Boolean(p?.completedAt),
			positionSec: p && !p.completedAt ? p.positionSec : 0,
			lang:
				l.originalLocale === locale || l.languages.audio.includes(locale)
					? "audio"
					: l.languages.captions.includes(locale)
						? "captions"
						: "none",
		};
	});
	const resume =
		rows.find((r) => r.positionSec > 0) ?? rows.find((r) => !r.done) ?? rows[0] ?? null;
	const { coverKey } = detail.course;
	const [state, exam, coverUrl] = await Promise.all([
		examState(db, detail.course.id, session?.user.id ?? null),
		getExam(db, detail.course.id),
		coverKey ? signMediaUrl(env, db, coverKey) : null,
	]);
	const origin = siteOrigin(env, request);
	const codes = new Map<string, { audio: number; captions: number }>();
	for (const l of lessons) {
		for (const code of new Set([l.originalLocale, ...l.languages.audio])) {
			codes.set(code, {
				audio: (codes.get(code)?.audio ?? 0) + 1,
				captions: codes.get(code)?.captions ?? 0,
			});
		}
		for (const code of l.languages.captions) {
			codes.set(code, {
				audio: codes.get(code)?.audio ?? 0,
				captions: (codes.get(code)?.captions ?? 0) + 1,
			});
		}
	}
	return {
		locale,
		course: {
			slug: detail.course.slug,
			title: detail.title,
			label: detail.label,
			summary: detail.summary,
			description: detail.description,
			visibility: detail.course.visibility,
			originalLocale: detail.course.originalLocale,
			coverUrl,
		},
		lessons: rows,
		resume,
		started: rows.some((r) => r.done || r.positionSec > 0),
		watched: rows.filter((r) => r.done).length,
		durationSec: lessons.reduce((s, l) => s + (l.durationSec ?? 0), 0),
		languages: [...codes.entries()]
			.filter(([code]) => (site.locales as string[]).includes(code))
			.map(([code, n]) => ({ code, ...n })),
		url: `${origin}${localizedPath(`/courses/${detail.course.slug}`, locale, site.defaultLocale)}`,
		shareImage: coverUrl ? `${origin}${coverUrl}` : null,
		exam: {
			status: state.status,
			watched: state.watched,
			lessons: state.lessons,
			nextAt: state.nextAt,
			maxAttempts: state.maxAttempts,
			questionCount: state.questionCount,
			passPct: exam ? Math.round((exam.passMark / exam.questionCount) * 100) : 80,
			certificateId: state.certificateId,
			signedIn: !!session,
		},
	};
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	if (!d) return [];
	const description = d.course.summary ?? d.course.description ?? d.course.title;
	return [
		{ title: d.course.title },
		{ name: "description", content: description },
		{ property: "og:title", content: d.course.title },
		{ property: "og:description", content: description },
		{ property: "og:url", content: d.url },
		...(d.shareImage
			? [
					{ property: "og:image", content: d.shareImage },
					{ name: "twitter:card", content: "summary_large_image" },
				]
			: []),
		...(d.course.visibility !== "public" ? [{ name: "robots", content: "noindex" }] : []),
		{
			"script:ld+json": {
				"@context": "https://schema.org",
				"@type": "Course",
				name: d.course.title,
				description,
				inLanguage: d.course.originalLocale,
				url: d.url,
				image: d.shareImage ?? undefined,
				hasCourseInstance: { "@type": "CourseInstance", courseMode: "online" },
			},
		},
	];
}

export default function CoursePage({ loaderData: d }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const pct = d.lessons.length ? Math.round((d.watched / d.lessons.length) * 100) : 0;
	const resuming = d.started ? d.resume : null;
	const resumeHref = d.resume ? path(`/courses/${d.course.slug}/${d.resume.slug}`) : null;

	return (
		<>
			<SiteHeader />
			<main className="mx-auto flex max-w-[1200px] flex-col gap-10 px-8 py-10 max-sm:px-4">
				<nav
					aria-label="Breadcrumb"
					className="flex items-center gap-1.5 text-sm text-muted-foreground"
				>
					<Link
						to={path("/")}
						className="text-muted-foreground no-underline hover:text-foreground"
					>
						{t("home.coursesTitle")}
					</Link>
					<ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
					<span className="text-foreground">{d.course.title}</span>
				</nav>

				<section className="flex flex-wrap items-start gap-10">
					<div className="flex min-w-0 flex-[999_1_520px] flex-col gap-4">
						{d.course.label ? (
							<span className="text-sm font-medium text-link">{d.course.label}</span>
						) : null}
						<h1 className="m-0 text-4xl font-semibold leading-tight tracking-[-0.03em] max-sm:text-3xl">
							{d.course.title}
						</h1>
						{d.course.description || d.course.summary ? (
							<p className="m-0 max-w-2xl whitespace-pre-line text-[17px] leading-relaxed text-zinc-600">
								<LinkedText text={d.course.description ?? d.course.summary ?? ""} />
							</p>
						) : null}
						<div className="flex flex-wrap gap-4 text-sm text-zinc-600">
							<span className="flex items-center gap-1.5">
								<PlaySquare className="size-4" aria-hidden="true" />
								{t("home.lessonsCount", { count: d.lessons.length })}
							</span>
							{d.durationSec ? (
								<span className="flex items-center gap-1.5">
									<Clock className="size-4" aria-hidden="true" />
									{t("home.minutes", {
										count: Math.max(1, Math.round(d.durationSec / 60)),
									})}
								</span>
							) : null}
						</div>
						{resumeHref ? (
							<div className="flex flex-wrap gap-2 pt-1">
								<Link
									to={resumeHref}
									className="flex h-11 items-center gap-2 rounded-lg bg-zinc-900 px-[18px] font-medium text-zinc-50 no-underline hover:bg-zinc-800"
								>
									<PlayCircle className="size-4" aria-hidden="true" />
									{d.started ? t("course.continue") : t("course.start")}
								</Link>
								<Link
									to={resumeHref}
									className="flex h-11 items-center gap-2 rounded-lg border px-4 font-medium text-foreground no-underline hover:bg-zinc-50"
								>
									<Sparkle className="size-4 text-link" aria-hidden="true" />
									{t("course.askTutor")}
								</Link>
							</div>
						) : null}
					</div>
					{d.course.coverUrl || resuming ? (
						<div className="flex flex-[1_1_320px] flex-col gap-4">
							{d.course.coverUrl ? (
								<img
									src={d.course.coverUrl}
									alt=""
									className="aspect-video w-full rounded-xl border object-cover"
								/>
							) : null}
							{resuming ? (
								<Link
									to={resumeHref!}
									className="flex flex-col gap-3 rounded-xl border p-5 text-foreground no-underline hover:bg-zinc-50"
								>
									<span className="text-xs text-muted-foreground">
										{resuming.positionSec
											? `${t("course.continue")} · ${formatTime(resuming.positionSec)}`
											: t("course.next")}
									</span>
									<span className="font-semibold">{resuming.title}</span>
									<span className="h-1.5 overflow-hidden rounded-full bg-zinc-100">
										<span
											className="block h-full rounded-full bg-zinc-900"
											style={{ width: `${pct}%` }}
										/>
									</span>
									<span className="text-xs text-muted-foreground">
										{t("course.progress", { percent: pct })}
									</span>
								</Link>
							) : null}
						</div>
					) : null}
				</section>

				<div className="flex flex-wrap items-start gap-10">
					<section
						aria-labelledby="lessons-h"
						className="flex min-w-0 flex-[999_1_560px] flex-col gap-4"
					>
						<div className="flex flex-wrap items-end justify-between gap-3">
							<h2 id="lessons-h" className="m-0 text-xl font-semibold">
								{t("course.lessonsTitle")}
							</h2>
							<span className="flex items-center gap-3 text-xs text-muted-foreground">
								<span className="flex items-center gap-1.5">
									<span className="rounded bg-zinc-900 px-1 font-mono uppercase text-zinc-50">
										{locale}
									</span>
									{t("lesson.legendAudio")}
								</span>
								<span className="flex items-center gap-1.5">
									<span className="rounded border border-zinc-300 px-1 font-mono uppercase">
										{locale}
									</span>
									{t("lesson.legendCaps")}
								</span>
							</span>
						</div>
						{d.lessons.length ? (
							<ol className="m-0 flex list-none flex-col overflow-hidden rounded-xl border p-0">
								{d.lessons.map((l, i) => (
									<li key={l.id} className={cn(i > 0 && "border-t")}>
										<Link
											to={path(`/courses/${d.course.slug}/${l.slug}`)}
											className="flex items-center gap-4 px-4 py-3.5 text-foreground no-underline hover:bg-zinc-50"
										>
											<span
												className={cn(
													"flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
													l.done
														? "border-success-line bg-success-soft text-success"
														: "border-zinc-300 text-zinc-600",
												)}
											>
												{l.done ? (
													<Check
														className="size-3.5"
														aria-hidden="true"
													/>
												) : (
													i + 1
												)}
											</span>
											<span className="flex min-w-0 flex-1 flex-col">
												<span className="font-medium">{l.title}</span>
												<span className="text-xs text-muted-foreground">
													{t("lesson.chapters", { count: l.chapters })}
													{l.positionSec
														? ` · ${t("course.continue")} ${formatTime(l.positionSec)}`
														: ""}
												</span>
											</span>
											<span
												title={t(
													l.lang === "audio"
														? "lesson.legendAudio"
														: l.lang === "captions"
															? "lesson.legendCaps"
															: "lesson.legendNone",
												)}
												className={cn(
													"rounded px-1 font-mono text-[10px] uppercase",
													l.lang === "audio"
														? "bg-zinc-900 text-zinc-50"
														: l.lang === "captions"
															? "border border-zinc-300 text-zinc-600"
															: "text-zinc-300 line-through",
												)}
											>
												{locale}
											</span>
											<span
												dir="ltr"
												className="w-12 text-end font-mono text-xs text-muted-foreground"
											>
												{l.durationSec ? formatTime(l.durationSec) : ""}
											</span>
										</Link>
									</li>
								))}
							</ol>
						) : (
							<p className="m-0 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
								{t("course.noLessons")}
							</p>
						)}
					</section>
					{d.languages.length || d.exam.status !== "no-exam" ? (
						<div className="flex flex-[1_1_280px] flex-col gap-5">
							<ExamCard
								exam={d.exam}
								examHref={path(`/courses/${d.course.slug}/exam`)}
								certificateHref={
									d.exam.certificateId
										? path(`/certificates/${d.exam.certificateId}`)
										: null
								}
							/>
							{d.languages.length ? (
								<aside className="flex flex-col gap-3 rounded-xl border p-5">
									<h2 className="m-0 flex items-center gap-2 text-base font-semibold">
										<Languages className="size-4" aria-hidden="true" />
										{t("course.langTitle")}
									</h2>
									<ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
										{d.languages.map((l) => (
											<li
												key={l.code}
												className="flex items-center justify-between gap-3"
											>
												<span lang={l.code}>
													{localeName(l.code as Locale)}
												</span>
												<span className="text-xs text-muted-foreground">
													{l.code === d.course.originalLocale
														? t("lesson.original")
														: t("course.langCount", {
																audio: l.audio,
																captions: l.captions,
																total: d.lessons.length,
															})}
												</span>
											</li>
										))}
									</ul>
									<p className="m-0 text-xs leading-normal text-muted-foreground">
										{t("course.langNote")}
									</p>
								</aside>
							) : null}
						</div>
					) : null}
				</div>
			</main>
		</>
	);
}
