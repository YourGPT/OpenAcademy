import { examAttempts } from "@db/schema";
import { isLocale, type Locale, localeName } from "@locales/index";
import { attemptResult } from "@server/api/certification";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { getCourse } from "@server/services/catalog";
import { attemptView, examState, getExam, loadBank } from "@server/services/exams";
import { and, count, eq } from "drizzle-orm";
import {
	ArrowLeft,
	ArrowRight,
	Check,
	CircleAlert,
	Flag,
	GraduationCap,
	Lock,
	PlayCircle,
	Save,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, redirect, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { MissedList, type MissedResult } from "@/components/certification/missed-list";
import { SiteHeader } from "@/components/site-header";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useTimeZone } from "@/hooks/use-time-zone";
import { ApiError, api } from "@/lib/api";
import { useDir, useLocale, useRootData, useT } from "@/lib/i18n";
import { courseNotHere } from "@/lib/moved-course";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/exam";

export const handle = { footer: false };

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { env, db, session, site } = ctx;
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const detail = await getCourse(db, { slug: params.courseSlug }, locale);
	if (
		!detail ||
		(detail.course.visibility === "hidden" && !can(session?.user.role, "admin.access"))
	) {
		throw await courseNotHere(ctx, request, params.courseSlug, locale, "/exam");
	}
	if (!session) {
		const next = path(`/courses/${detail.course.slug}/exam`);
		throw redirect(`${path("/sign-in")}?next=${encodeURIComponent(next)}`);
	}
	const exam = await getExam(db, detail.course.id);
	const state = await examState(db, detail.course.id, session.user.id);
	if (state.status === "passed" && state.certificateId) {
		throw redirect(path(`/certificates/${state.certificateId}`));
	}
	let attempt = null;
	let attemptNumber = state.attemptsUsed + 1;
	if (exam && state.status === "in-progress" && state.inProgressId) {
		const row = await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, state.inProgressId))
			.get();
		if (row) {
			attempt = attemptView(row, await loadBank(db, exam.id));
			const [{ n }] = await db
				.select({ n: count() })
				.from(examAttempts)
				.where(
					and(eq(examAttempts.examId, exam.id), eq(examAttempts.userId, session.user.id)),
				);
			attemptNumber = n;
		}
	}
	let last = null;
	if (
		exam &&
		state.lastAttempt &&
		!state.lastAttempt.passed &&
		// "ready" too: with no wait between tries, a failed learner is ready again at once.
		["waiting", "out-of-tries", "ready"].includes(state.status)
	) {
		const row = await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, state.lastAttempt.id))
			.get();
		if (row) last = await attemptResult(env, db, exam, row, detail.course.id, request);
	}
	return {
		locale,
		course: { slug: detail.course.slug, title: detail.title },
		status: state.status,
		watched: state.watched,
		lessons: state.lessons,
		languages: state.languages,
		nextAt: state.nextAt,
		attemptsUsed: state.attemptsUsed,
		rules: {
			questionCount: exam?.questionCount ?? state.questionCount,
			passMark: exam?.passMark ?? state.passMark,
			passPct: exam ? Math.round((exam.passMark / exam.questionCount) * 100) : 80,
			maxAttempts: exam?.maxAttempts ?? state.maxAttempts,
			cooldownHours: exam?.cooldownHours ?? 24,
			bankSize: state.bankSize,
		},
		name: session.user.name ?? "",
		attempt,
		attemptNumber,
		last,
	};
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	return d ? [{ title: `${d.course.title} · Exam` }, { name: "robots", content: "noindex" }] : [];
}

type Data = Route.ComponentProps["loaderData"];

export default function ExamPage({ loaderData: d }: Route.ComponentProps) {
	if (d.status === "in-progress" && d.attempt)
		return <ExamRunner key={d.attempt.id} d={d} attempt={d.attempt} />;
	return (
		<>
			<SiteHeader />
			<main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-8 py-12 max-sm:px-4">
				<ExamIntro d={d} />
			</main>
		</>
	);
}

function usePath() {
	const locale = useLocale();
	const { site } = useRootData();
	return (p: string) => localizedPath(p, locale, site.defaultLocale);
}

function ExamIntro({ d }: { d: Data }) {
	const t = useT();
	const path = usePath();
	// After a failed try: the result first, then the start form when they choose to go again.
	const [tryingAgain, setTryingAgain] = useState(false);
	const back = (
		<Link
			to={path(`/courses/${d.course.slug}`)}
			className="flex items-center gap-1.5 text-sm text-muted-foreground no-underline hover:text-foreground"
		>
			<ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
			{t("exam.backToCourse")}
		</Link>
	);
	const title = (
		<div className="flex flex-col gap-1">
			<span className="text-sm font-medium text-muted-foreground">{t("exam.cardTitle")}</span>
			<h1 className="m-0 text-3xl font-semibold tracking-[-0.02em]">
				{t("exam.heading", { course: d.course.title })}
			</h1>
		</div>
	);
	if (d.status === "no-exam") {
		return (
			<>
				{back}
				{title}
				<p className="m-0 text-muted-foreground">{t("exam.unavailable")}</p>
			</>
		);
	}
	if (d.status === "locked") {
		const pct = d.lessons ? Math.round((d.watched / d.lessons) * 100) : 0;
		return (
			<>
				{back}
				{title}
				<section className="flex flex-col gap-4 rounded-xl border p-6">
					<span className="flex items-center gap-2 font-medium">
						<Lock className="size-4" aria-hidden="true" />
						{t("exam.watchFirst")}
					</span>
					<span className="h-1.5 overflow-hidden rounded-full bg-zinc-100">
						<span
							className="block h-full rounded-full bg-zinc-900"
							style={{ width: `${pct}%` }}
						/>
					</span>
					<span className="text-sm text-muted-foreground">
						{t("lesson.progress", { done: d.watched, total: d.lessons })}
					</span>
					<Link
						to={path(`/courses/${d.course.slug}`)}
						className="flex h-10 items-center gap-2 self-start rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 no-underline hover:bg-zinc-800"
					>
						<PlayCircle className="size-4" aria-hidden="true" />
						{t("course.continue")}
					</Link>
				</section>
			</>
		);
	}
	if (d.last && !tryingAgain) {
		return (
			<>
				{back}
				<FailResult d={d} result={d.last} onTryAgain={() => setTryingAgain(true)} />
			</>
		);
	}
	return (
		<>
			{back}
			{title}
			<StartForm d={d} />
		</>
	);
}

function StartForm({ d }: { d: Data }) {
	const t = useT();
	const locale = useLocale();
	const revalidator = useRevalidator();
	const [name, setName] = useState(d.name);
	const [examLocale, setExamLocale] = useState<Locale>(
		d.languages.includes(locale) ? locale : (d.languages[0] ?? locale),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const otherLanguages = d.languages.filter((l) => l !== locale);
	async function start(event: React.FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await api(`/courses/${d.course.slug}/exam/start`, {
				body: { name, locale: examLocale },
			});
			revalidator.revalidate();
		} catch (e) {
			setError(
				e instanceof ApiError && e.code === "name_required"
					? t("exam.nameHelp")
					: t("errors.generic"),
			);
			setBusy(false);
		}
	}
	return (
		<form onSubmit={start} className="flex flex-col gap-6 rounded-xl border p-6 shadow-xs">
			<h2 className="m-0 text-lg font-semibold">{t("exam.startTitle")}</h2>
			<ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-[15px]">
				{[
					t("exam.ruleDraw", { count: d.rules.questionCount, bank: d.rules.bankSize }),
					t("exam.rulePass", { pass: d.rules.passMark, pct: d.rules.passPct }),
					t("exam.ruleTime"),
					t("exam.ruleTries", {
						tries: d.rules.maxAttempts,
						hours: d.rules.cooldownHours,
					}),
				].map((rule) => (
					<li key={rule} className="flex items-start gap-2.5">
						<Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
						{rule}
					</li>
				))}
			</ul>
			{d.attemptsUsed > 0 ? (
				<p className="m-0 text-sm text-muted-foreground">
					{t("exam.attemptOf", { n: d.attemptsUsed + 1, total: d.rules.maxAttempts })}
				</p>
			) : null}
			{d.languages.length > 1 ? (
				<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
					<legend className="mb-2 p-0 text-sm font-medium">{t("exam.language")}</legend>
					<div className="flex flex-wrap gap-2">
						{d.languages.map((l) => (
							<label
								key={l}
								className={cn(
									"flex h-9 cursor-pointer items-center rounded-lg border px-3 text-sm",
									examLocale === l
										? "border-zinc-900 bg-zinc-900 text-zinc-50"
										: "hover:bg-zinc-50",
								)}
							>
								<input
									type="radio"
									name="examLocale"
									value={l}
									checked={examLocale === l}
									onChange={() => setExamLocale(l)}
									className="sr-only"
								/>
								<span lang={l}>{localeName(l)}</span>
							</label>
						))}
					</div>
				</fieldset>
			) : !d.languages.includes(locale) && d.languages.length ? (
				<p className="m-0 text-sm text-muted-foreground">
					{t("exam.notInLanguage", {
						lang: localeName(locale),
						langs: otherLanguages.map((l) => localeName(l)).join(", "),
					})}
				</p>
			) : null}
			<label className="flex flex-col gap-2">
				<span className="text-sm font-medium">{t("exam.nameLabel")}</span>
				<Input
					value={name}
					onChange={(e) => setName(e.target.value)}
					required
					minLength={2}
					maxLength={80}
					autoComplete="name"
					className="h-10 max-w-md"
				/>
				<span className="text-xs text-muted-foreground">{t("exam.nameHelp")}</span>
			</label>
			{error ? (
				<p role="alert" className="m-0 text-sm text-destructive">
					{error}
				</p>
			) : null}
			<button
				type="submit"
				disabled={busy || name.trim().length < 2}
				className="flex h-11 items-center justify-center gap-2 self-start rounded-lg bg-zinc-900 px-5 font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
			>
				<GraduationCap className="size-4" aria-hidden="true" />
				{t("exam.begin")}
			</button>
		</form>
	);
}

type Result = MissedResult;

function FailResult({
	d,
	result,
	onTryAgain,
}: {
	d: Data;
	result: Result;
	onTryAgain: () => void;
}) {
	const t = useT();
	const locale = useLocale();
	const timeZone = useTimeZone();
	const when = result.nextAt
		? new Intl.DateTimeFormat(locale, {
				dateStyle: "medium",
				timeStyle: "short",
				timeZone,
			}).format(result.nextAt)
		: "";
	return (
		<>
			<section
				role="status"
				className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-6"
			>
				<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
					{t("exam.failTitle", { score: result.score, total: result.total })}
				</h1>
				<p className="m-0 text-[15px]">{t("exam.failNeed", { pass: result.passMark })}</p>
				{d.status === "out-of-tries" ? (
					<p className="m-0 text-sm text-zinc-700">{t("exam.lastTry")}</p>
				) : (
					<p className="m-0 text-sm leading-relaxed text-zinc-700">
						{d.status === "ready"
							? t("exam.failReady")
							: t("exam.failBody", { hours: result.cooldownHours })}{" "}
						{t("exam.triesLeft", { count: result.triesLeft })} {t("exam.nextDraw")}
						{when && d.status === "waiting" ? (
							<span className="mt-1 block font-medium">
								{t("exam.waiting", { when })}
							</span>
						) : null}
					</p>
				)}
				{d.status === "ready" ? (
					<button
						type="button"
						onClick={onTryAgain}
						className="flex h-10 items-center gap-2 self-start rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
					>
						<GraduationCap className="size-4" aria-hidden="true" />
						{t("exam.tryAgain")}
					</button>
				) : null}
			</section>
			<MissedList courseSlug={d.course.slug} result={result} />
			{d.status === "waiting" ? (
				<p className="m-0 text-xs text-muted-foreground">{t("exam.reminder")}</p>
			) : null}
		</>
	);
}

type AttemptData = NonNullable<Data["attempt"]>;

function ExamRunner({ d, attempt }: { d: Data; attempt: AttemptData }) {
	const t = useT();
	const dir = useDir();
	const path = usePath();
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const total = attempt.questions.length;
	const [index, setIndex] = useState(() =>
		Math.max(
			0,
			attempt.questions.findIndex((q) => q.answer === null),
		),
	);
	const [answers, setAnswers] = useState<Record<string, number | null>>(() =>
		Object.fromEntries(attempt.questions.map((q) => [q.id, q.answer])),
	);
	const [flags, setFlags] = useState<Set<string>>(
		() => new Set(attempt.questions.filter((q) => q.flagged).map((q) => q.id)),
	);
	const [confirming, setConfirming] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const pending = useRef(new Map<string, Promise<unknown>>());
	const question = attempt.questions[index];
	const answered = Object.values(answers).filter((a) => a !== null).length;

	const save = useCallback(
		(questionId: string, body: { answer?: number | null; flagged?: boolean }) => {
			const before = pending.current.get(questionId) ?? Promise.resolve();
			const next = before
				.catch(() => undefined)
				.then(() =>
					api(`/exam-attempts/${attempt.id}/answer`, {
						method: "PUT",
						body: { questionId, ...body },
					}),
				)
				.catch(() => toast.error(t("errors.generic")));
			pending.current.set(questionId, next);
			return next;
		},
		[attempt.id, t],
	);

	const pick = useCallback(
		(choice: number) => {
			setAnswers((a) => ({ ...a, [question.id]: choice }));
			void save(question.id, { answer: choice });
		},
		[question.id, save],
	);

	const toggleFlag = () => {
		const on = !flags.has(question.id);
		setFlags((f) => {
			const n = new Set(f);
			if (on) n.add(question.id);
			else n.delete(question.id);
			return n;
		});
		void save(question.id, { flagged: on });
	};

	const go = useCallback((i: number) => setIndex(Math.min(total - 1, Math.max(0, i))), [total]);

	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			if (e.metaKey || e.ctrlKey || e.altKey || confirming) return;
			const target = e.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
			const key = e.key.toLowerCase();
			const letter = "abcd".indexOf(key);
			const digit = "1234".indexOf(key);
			if (letter >= 0 || digit >= 0) {
				const choice = letter >= 0 ? letter : digit;
				if (choice < question.options.length) {
					e.preventDefault();
					pick(choice);
				}
			} else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
				const forward = (e.key === "ArrowRight") === (dir === "ltr");
				e.preventDefault();
				go(index + (forward ? 1 : -1));
			}
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [confirming, dir, go, index, pick, question.options.length]);

	async function submit() {
		setSubmitting(true);
		try {
			await Promise.all(pending.current.values());
			const res = await api<{ result: { passed: boolean; certificateId: string | null } }>(
				`/exam-attempts/${attempt.id}/submit`,
				{ body: {} },
			);
			if (res.result.passed && res.result.certificateId) {
				navigate(path(`/certificates/${res.result.certificateId}`));
			} else {
				setConfirming(false);
				revalidator.revalidate();
			}
		} catch (error) {
			toast.error(t("errors.generic"));
			setSubmitting(false);
			// Handed in elsewhere, or out of tries: show where they stand now.
			if (error instanceof ApiError && error.status === 409) revalidator.revalidate();
		}
	}

	const unanswered = total - answered;
	const Prev = dir === "rtl" ? ArrowRight : ArrowLeft;
	const Next = dir === "rtl" ? ArrowLeft : ArrowRight;

	return (
		<div className="flex min-h-dvh flex-col bg-zinc-50">
			<header className="border-b bg-white">
				<div className="mx-auto flex min-h-16 max-w-[1120px] flex-wrap items-center gap-x-4 gap-y-2 px-8 max-sm:px-4">
					<span className="flex size-8 items-center justify-center rounded-lg bg-zinc-900 text-white">
						<GraduationCap className="size-4" aria-hidden="true" />
					</span>
					<span className="flex min-w-0 flex-[1_1_200px] flex-col leading-tight">
						<span className="font-semibold">
							{t("exam.heading", { course: d.course.title })}
						</span>
						<span className="text-xs text-muted-foreground">
							{t("exam.attemptOf", {
								n: d.attemptNumber,
								total: d.rules.maxAttempts,
							})}
						</span>
					</span>
					<Link
						to={path(`/courses/${d.course.slug}`)}
						className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-zinc-600 no-underline hover:bg-zinc-100"
					>
						<Save className="size-3.5" aria-hidden="true" />
						{t("exam.saveExit")}
					</Link>
				</div>
				<div className="h-[3px] bg-zinc-100">
					<div
						className="h-[3px] bg-zinc-900 transition-[width]"
						style={{ width: `${Math.round((answered / total) * 100)}%` }}
					/>
				</div>
			</header>
			<main className="mx-auto flex w-full max-w-[1120px] flex-1 flex-wrap items-start gap-8 px-8 pt-10 pb-16 max-sm:px-4">
				<section className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
					<div className="flex items-center justify-between gap-3">
						<span className="text-[13px] font-medium text-zinc-600">
							{t("exam.questionOf", { n: index + 1, total })}
						</span>
						<button
							type="button"
							onClick={toggleFlag}
							aria-pressed={flags.has(question.id)}
							className={cn(
								"flex h-[30px] items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium",
								flags.has(question.id)
									? "border-amber-300 bg-amber-50 text-amber-800"
									: "bg-white hover:bg-zinc-50",
							)}
						>
							<Flag className="size-3.5" aria-hidden="true" />
							{flags.has(question.id) ? t("exam.flagged") : t("exam.flag")}
						</button>
					</div>
					<div className="flex flex-col gap-5 rounded-xl border bg-white p-7 shadow-xs max-sm:p-5">
						<h1
							id="q"
							lang={attempt.locale}
							className="m-0 text-[22px] font-semibold leading-snug tracking-[-0.015em]"
						>
							{question.prompt}
						</h1>
						<div
							role="radiogroup"
							aria-labelledby="q"
							className="flex flex-col gap-2.5"
							lang={attempt.locale}
						>
							{question.options.map((option, i) => {
								const selected = answers[question.id] === i;
								return (
									// biome-ignore lint/a11y/useSemanticElements: big answer cards with their A–D keys; the group handles arrows.
									<button
										// biome-ignore lint/suspicious/noArrayIndexKey: answers keep their order within a question.
										key={i}
										type="button"
										role="radio"
										aria-checked={selected}
										onClick={() => pick(i)}
										className={cn(
											"flex min-h-[52px] items-center gap-3.5 rounded-[10px] border px-4 py-3 text-start text-[15px] leading-normal",
											selected
												? "border-zinc-900 bg-zinc-50 shadow-[0_0_0_1px_#18181B]"
												: "bg-white hover:bg-zinc-50",
										)}
									>
										<span
											className={cn(
												"flex size-7 shrink-0 items-center justify-center rounded-lg border text-[13px] font-semibold",
												selected
													? "border-zinc-900 bg-zinc-900 text-white"
													: "text-zinc-600",
											)}
										>
											{"ABCD"[i]}
										</span>
										<span className="flex-1">{option}</span>
									</button>
								);
							})}
						</div>
					</div>
					<div className="flex items-center justify-between gap-3">
						<button
							type="button"
							onClick={() => go(index - 1)}
							disabled={index === 0}
							className="flex h-10 items-center gap-1.5 rounded-lg border bg-white px-3.5 text-sm font-medium hover:bg-zinc-50 disabled:opacity-40"
						>
							<Prev className="size-4" aria-hidden="true" />
							{t("exam.prev")}
						</button>
						<span className="text-xs text-muted-foreground max-sm:hidden">
							{t("exam.keys")}
						</span>
						{index < total - 1 ? (
							<button
								type="button"
								onClick={() => go(index + 1)}
								className="flex h-10 items-center gap-1.5 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
							>
								{t("exam.next")}
								<Next className="size-4" aria-hidden="true" />
							</button>
						) : (
							<button
								type="button"
								onClick={() => setConfirming(true)}
								className="flex h-10 items-center gap-1.5 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
							>
								{t("exam.submit")}
							</button>
						)}
					</div>
					<span className="flex items-center gap-2 text-[13px] text-muted-foreground">
						<Check className="size-4" aria-hidden="true" />
						{t("exam.saved")}
					</span>
				</section>
				<aside className="flex flex-[1_1_280px] flex-col gap-4">
					<section className="flex flex-col gap-3.5 rounded-xl border bg-white p-5">
						<h2 className="m-0 text-[15px] font-semibold">{t("exam.questions")}</h2>
						<div className="grid grid-cols-5 gap-2">
							{attempt.questions.map((q, i) => {
								const isAnswered =
									answers[q.id] !== null && answers[q.id] !== undefined;
								const current = i === index;
								return (
									<button
										key={q.id}
										type="button"
										onClick={() => go(i)}
										aria-current={current ? "step" : undefined}
										aria-label={`${t("exam.questionOf", { n: i + 1, total })}, ${isAnswered ? t("exam.answered") : t("exam.notAnswered")}${flags.has(q.id) ? `, ${t("exam.flagged")}` : ""}`}
										className={cn(
											"relative h-9 rounded-lg border text-[13px] font-medium",
											isAnswered
												? "border-zinc-900 bg-zinc-900 text-white"
												: "bg-white text-zinc-700 hover:bg-zinc-50",
											current && "ring-2 ring-link ring-offset-1",
										)}
									>
										{i + 1}
										{flags.has(q.id) ? (
											<span className="absolute -top-1 -right-1 size-2.5 rounded-full border-2 border-white bg-amber-500" />
										) : null}
									</button>
								);
							})}
						</div>
						<div className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-xs text-zinc-600">
							<span className="flex items-center gap-1.5">
								<span className="size-2.5 rounded-[3px] bg-zinc-900" />
								{t("exam.answered")}
							</span>
							<span className="flex items-center gap-1.5">
								<span className="size-2.5 rounded-[3px] border border-zinc-300" />
								{t("exam.notAnswered")}
							</span>
							<span className="flex items-center gap-1.5">
								<span className="size-2.5 rounded-full bg-amber-500" />
								{t("exam.flaggedLegend")}
							</span>
						</div>
					</section>
					<section className="flex flex-col gap-3 rounded-xl border bg-white p-5">
						<span className="text-sm">
							{t("exam.answeredOf", { n: answered, total, pass: d.rules.passMark })}
						</span>
						<button
							type="button"
							onClick={() => setConfirming(true)}
							className="flex h-10 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
						>
							{t("exam.submit")}
						</button>
						<span className="text-xs leading-normal text-muted-foreground">
							{t("exam.submitNote")}
						</span>
					</section>
				</aside>
			</main>
			<Dialog open={confirming} onOpenChange={(open) => !submitting && setConfirming(open)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>{t("exam.confirmTitle")}</DialogTitle>
						<DialogDescription>{t("exam.confirmBody")}</DialogDescription>
					</DialogHeader>
					{unanswered > 0 ? (
						<p className="m-0 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
							<CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{t("exam.confirmUnanswered", { count: unanswered })}
						</p>
					) : null}
					<DialogFooter>
						<button
							type="button"
							onClick={() => setConfirming(false)}
							disabled={submitting}
							className="flex h-9 items-center rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
						>
							{t("exam.keepGoing")}
						</button>
						<button
							type="button"
							onClick={submit}
							disabled={submitting}
							className="flex h-9 items-center rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
						>
							{t("exam.submit")}
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
