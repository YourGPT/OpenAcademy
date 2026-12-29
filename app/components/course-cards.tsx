import type { BaseTemplate } from "@server/lib/theme";
import type { CourseCard } from "@server/services/page-render";
import { Award, BookOpen, Clock, Languages, PlaySquare } from "lucide-react";
import { Link } from "react-router";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";

const GRADIENTS = [
	"linear-gradient(135deg, var(--primary), var(--link))",
	"linear-gradient(135deg, #172554, #2563EB)",
	"linear-gradient(135deg, #18181B, #52525B)",
	"linear-gradient(135deg, #78350F, #D97706)",
	"linear-gradient(135deg, #1E3A8A, #0E7490)",
];

/** Course cards in the template's style: Classic, Editorial or Studio. */
export function CourseCards({
	courses,
	base,
	emptyText,
}: {
	courses: CourseCard[];
	base: BaseTemplate;
	emptyText?: string;
}) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	if (!courses.length)
		return (
			<p className="m-0 rounded-xl border border-dashed p-8 text-center text-muted-foreground">
				{emptyText ?? t("site.noCourses")}
			</p>
		);
	const minutes = (sec: number) =>
		t("home.minutes", { count: Math.max(1, Math.round(sec / 60)) });
	if (base === "editorial" || base === "studio") {
		const editorial = base === "editorial";
		return (
			<div
				className={cn(
					"grid gap-5",
					editorial
						? "grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))]"
						: "grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] gap-4",
				)}
			>
				{courses.map((c, i) => (
					<Link
						key={c.slug}
						to={path(`/courses/${c.slug}`)}
						className={cn(
							"flex flex-col overflow-hidden border bg-card text-foreground no-underline transition-shadow hover:shadow-md",
							editorial ? "rounded-3xl" : "rounded-[14px]",
						)}
					>
						<span
							className={cn(
								"relative flex items-end bg-cover bg-center p-4",
								editorial ? "h-[132px]" : "aspect-video",
							)}
							style={{
								backgroundImage: c.posterUrl
									? `url(${c.posterUrl})`
									: GRADIENTS[i % GRADIENTS.length],
							}}
						>
							{editorial && c.label ? (
								<span className="rounded-full bg-media/90 px-2.5 py-1 text-xs font-semibold text-[var(--primary)]">
									{c.label}
								</span>
							) : null}
							{!editorial ? (
								<span className="absolute bottom-2.5 end-2.5 rounded-md bg-media-shade/70 px-2 py-0.5 text-xs font-medium text-media">
									{t("home.lessonsCount", { count: c.lessons })}
								</span>
							) : null}
						</span>
						<span
							className={cn(
								"flex flex-col gap-2",
								editorial ? "px-5 pb-5 pt-[18px]" : "p-4",
							)}
						>
							<span
								data-heading={editorial ? "" : undefined}
								className={cn(
									"leading-tight",
									editorial ? "text-2xl" : "text-base font-semibold",
								)}
							>
								{c.title}
							</span>
							{c.summary ? (
								<span className="text-sm leading-normal text-muted-foreground">
									{c.summary}
								</span>
							) : null}
							{editorial ? (
								<span className="mt-1 flex items-center gap-3 text-[13px] text-muted-foreground">
									<span>
										{t("home.lessonsCount", { count: c.lessons })}
										{c.durationSec ? ` · ${minutes(c.durationSec)}` : ""}
									</span>
									{c.hasExam ? (
										<span className="flex items-center gap-1 text-link">
											<Award className="size-3.5" aria-hidden="true" />
											{t("site.certificate")}
										</span>
									) : null}
								</span>
							) : null}
						</span>
					</Link>
				))}
			</div>
		);
	}
	return (
		<div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-4">
			{courses.map((c) => (
				<Link
					key={c.slug}
					to={path(`/courses/${c.slug}`)}
					className="flex flex-col overflow-hidden rounded-[14px] border bg-card text-foreground no-underline shadow-[0_1px_2px_rgba(0,0,0,0.05)] hover:shadow-md"
				>
					{/* The course's cover, or its first lesson's, or the course's mark on a plain band. */}
					<span
						className="relative flex h-[148px] items-center justify-center bg-zinc-100 bg-cover bg-center"
						style={c.posterUrl ? { backgroundImage: `url(${c.posterUrl})` } : undefined}
					>
						{c.posterUrl ? null : (
							<span className="flex size-14 items-center justify-center rounded-[14px] bg-zinc-900 text-white shadow-[0_8px_20px_-8px_rgba(0,0,0,0.35)]">
								<BookOpen className="size-6" aria-hidden="true" />
							</span>
						)}
						{c.label ? (
							<span className="absolute start-3.5 top-3.5 rounded-md bg-zinc-900 px-2 py-0.5 text-xs font-medium text-zinc-50">
								{c.label}
							</span>
						) : null}
					</span>
					<span className="flex flex-1 flex-col gap-1.5 px-5 py-[18px]">
						<span className="text-base font-semibold leading-snug">{c.title}</span>
						{c.summary ? (
							<span className="text-sm leading-[1.55] text-muted-foreground">
								{c.summary}
							</span>
						) : null}
					</span>
					<span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-5 py-3 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5">
							<PlaySquare className="size-3.5" aria-hidden="true" />
							{t("home.lessonsCount", { count: c.lessons })}
						</span>
						{c.durationSec ? (
							<span className="flex items-center gap-1.5">
								<Clock className="size-3.5" aria-hidden="true" />
								{minutes(c.durationSec)}
							</span>
						) : null}
						<span className="flex items-center gap-1.5 font-mono uppercase">
							<Languages className="size-3.5" aria-hidden="true" />
							{c.languages.join(" · ")}
						</span>
					</span>
				</Link>
			))}
		</div>
	);
}
