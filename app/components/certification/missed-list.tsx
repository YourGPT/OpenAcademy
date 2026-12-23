import type { MissedItem } from "@server/api/certification";
import { PlayCircle } from "lucide-react";
import { Link } from "react-router";
import { formatTime } from "@/components/player/video-player";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";

export interface MissedResult {
	score: number;
	total: number;
	passMark: number;
	withAnswers: boolean;
	missed: MissedItem[];
	triesLeft: number;
	cooldownHours: number;
	nextAt: number | null;
}

/** Questions the learner got wrong, with the right answer (when shown) and a rewatch link. */
export function MissedList({
	courseSlug,
	result,
	title,
}: {
	courseSlug: string;
	result: MissedResult;
	title?: string;
}) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	if (!result.missed.length) return null;
	return (
		<section aria-labelledby="missed-h" className="flex flex-col gap-3">
			<h2 id="missed-h" className="m-0 text-lg font-semibold">
				{title ?? t("certPage.missedTitle", { count: result.missed.length })}
			</h2>
			<ol className="m-0 flex list-none flex-col gap-3 p-0">
				{result.missed.map((m) => {
					const href = m.watch
						? path(
								`/courses/${courseSlug}/${m.watch.lessonSlug}${m.watch.startSec !== null ? `?t=${Math.floor(m.watch.startSec)}` : ""}`,
							)
						: null;
					const where = m.watch
						? [
								t("certPage.lessonN", { n: m.watch.lessonNumber }),
								m.watch.chapterNumber
									? t("certPage.chapterN", { n: m.watch.chapterNumber })
									: null,
								m.watch.startSec !== null ? formatTime(m.watch.startSec) : null,
							]
								.filter(Boolean)
								.join(" · ")
						: "";
					return (
						<li key={m.id} className="flex flex-col gap-2 rounded-xl border p-4">
							<span className="font-medium">{m.prompt}</span>
							{result.withAnswers ? (
								<>
									<span className="text-sm text-zinc-600">
										{m.yourAnswer
											? t("certPage.yourAnswer", { answer: m.yourAnswer })
											: t("certPage.noAnswer")}
									</span>
									{m.rightAnswer ? (
										<span className="text-sm font-medium text-success">
											{t("certPage.rightAnswer", { answer: m.rightAnswer })}
										</span>
									) : null}
									{m.explanation ? (
										<span className="text-sm text-zinc-600">
											{m.explanation}
										</span>
									) : null}
								</>
							) : null}
							{href ? (
								<Link
									to={href}
									className="flex items-center gap-1.5 self-start text-sm font-medium text-link no-underline hover:underline"
								>
									<PlayCircle className="size-4" aria-hidden="true" />
									{t("certPage.rewatch")}: {where}
								</Link>
							) : null}
						</li>
					);
				})}
			</ol>
		</section>
	);
}
