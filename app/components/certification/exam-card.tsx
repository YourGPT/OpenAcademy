import { Award, CircleHelp, Lock, Share2, Target } from "lucide-react";
import { Link } from "react-router";
import { useTimeZone } from "@/hooks/use-time-zone";
import { useLocale, useT } from "@/lib/i18n";

export interface ExamCardData {
	status: "no-exam" | "locked" | "ready" | "in-progress" | "waiting" | "out-of-tries" | "passed";
	watched: number;
	lessons: number;
	nextAt: number | null;
	maxAttempts: number;
	questionCount: number;
	passPct: number;
	certificateId: string | null;
	signedIn: boolean;
}

/** "Get certified" on the course page: what the exam is, and the next step. */
export function ExamCard({
	exam,
	examHref,
	certificateHref,
}: {
	exam: ExamCardData;
	examHref: string;
	certificateHref: string | null;
}) {
	const t = useT();
	const locale = useLocale();
	const timeZone = useTimeZone();
	if (exam.status === "no-exam") return null;
	const left = Math.max(0, exam.lessons - exam.watched);
	const when = exam.nextAt
		? new Intl.DateTimeFormat(locale, {
				weekday: "short",
				hour: "numeric",
				minute: "2-digit",
				timeZone,
			}).format(exam.nextAt)
		: "";
	const button =
		"flex h-9 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium no-underline";
	let action: React.ReactNode;
	if (exam.status === "passed" && certificateHref) {
		action = (
			<Link
				to={certificateHref}
				className={`${button} bg-zinc-900 text-zinc-50 hover:bg-zinc-800`}
			>
				<Award className="size-4" aria-hidden="true" />
				{t("exam.viewCertificate")}
			</Link>
		);
	} else if (!exam.signedIn) {
		action = (
			<Link
				to={examHref}
				className={`${button} border bg-white text-foreground hover:bg-zinc-50`}
			>
				{t("exam.signIn")}
			</Link>
		);
	} else if (exam.status === "locked") {
		action = (
			<span
				aria-disabled="true"
				className={`${button} border bg-white text-muted-foreground`}
			>
				<Lock className="size-4" aria-hidden="true" />
				{t("exam.locked", { count: left })}
			</span>
		);
	} else if (exam.status === "waiting") {
		action = (
			<Link
				to={examHref}
				className={`${button} border bg-white text-foreground hover:bg-zinc-50`}
			>
				{t("exam.waiting", { when })}
			</Link>
		);
	} else if (exam.status === "out-of-tries") {
		action = (
			<span className="text-center text-sm text-muted-foreground">
				{t("exam.outOfTries", { count: exam.maxAttempts })}
			</span>
		);
	} else {
		action = (
			<Link to={examHref} className={`${button} bg-zinc-900 text-zinc-50 hover:bg-zinc-800`}>
				{exam.status === "in-progress" ? t("exam.resume") : t("exam.start")}
			</Link>
		);
	}
	return (
		<section aria-labelledby="cert-h" className="overflow-hidden rounded-xl border shadow-xs">
			<div className="flex flex-col gap-3 p-5">
				<span className="flex items-center gap-2.5">
					<span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-amber-50 text-amber-700">
						<Award className="size-[18px]" aria-hidden="true" />
					</span>
					<h2 id="cert-h" className="m-0 text-base font-semibold">
						{t("exam.cardTitle")}
					</h2>
				</span>
				<p className="m-0 text-sm leading-relaxed text-zinc-600">
					{t("exam.cardBody", { count: exam.lessons })}
				</p>
				<ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
					<li className="flex items-center gap-2">
						<CircleHelp className="size-3.5 text-muted-foreground" aria-hidden="true" />
						{t("exam.cardQuestions", {
							count: exam.questionCount,
							min: Math.max(5, Math.round(exam.questionCount * 1.3)),
						})}
					</li>
					<li className="flex items-center gap-2">
						<Target className="size-3.5 text-muted-foreground" aria-hidden="true" />
						{t("exam.cardPass", { pct: exam.passPct, tries: exam.maxAttempts })}
					</li>
					<li className="flex items-center gap-2">
						<Share2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
						{t("exam.cardShare")}
					</li>
				</ul>
			</div>
			<div className="flex flex-col gap-2 border-t bg-zinc-50 px-5 py-3.5">{action}</div>
		</section>
	);
}
