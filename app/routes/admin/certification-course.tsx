import { type Locale, localeName } from "@locales/index";
import { courseExamDetail, issuedPage, issuedView } from "@server/api/certification-admin";
import { normalizeDesign } from "@server/certificates/design";
import { getAppContext } from "@server/context";
import { canReachCourse, courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { loadDesign } from "@server/services/certificates";
import { getExam } from "@server/services/exams";
import { Download, FileUp, MoreHorizontal, Plus, Search, Trash2, Upload } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { data, useRevalidator, useSearchParams } from "react-router";
import { toast } from "sonner";
import { buttonClass, EmptyState, PageTitle, Pill } from "@/components/admin/bits";
import { CertificateDesigner } from "@/components/admin/certificate-designer";
import { AdminHeader } from "@/components/admin/shell";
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
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/certification-course";
import { sharedLabel } from "./certification";

export async function loader({ params, context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	const role = session?.user.role;
	if (!can(role, "certification.edit") && !can(role, "certificates.revoke"))
		throw data(null, { status: 403 });
	if (!canReachCourse(session?.user, params.courseId)) throw data(null, { status: 403 });
	const detail = await courseExamDetail(db, params.courseId);
	if (!detail) throw data(null, { status: 404 });
	const exam = await getExam(db, params.courseId);
	const [academyDesign, issued] = await Promise.all([
		loadDesign(db, null),
		issuedPage(db, { courseId: params.courseId, scope: courseScope(session?.user) }),
	]);
	return {
		...detail,
		academyDesign,
		courseDesign: exam?.design ? normalizeDesign(exam.design) : null,
		issued: {
			certificates: issued.rows.map(issuedView),
			total: issued.total,
			page: issued.page,
			pages: issued.pages,
		},
		locales: site.locales as Locale[],
		canEdit: can(role, "certification.edit"),
		canRevoke: can(role, "certificates.revoke"),
		canExport: can(role, "exports.download"),
	};
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	return [{ title: `${d?.course.title ?? "Course"} · Certification · Admin` }];
}

type Data = Route.ComponentProps["loaderData"];
type Tab = "exam" | "certificate" | "issued";

export default function CourseCertification({ loaderData: d }: Route.ComponentProps) {
	const [params, setParams] = useSearchParams();
	const tab = (
		["exam", "certificate", "issued"].includes(params.get("tab") ?? "")
			? params.get("tab")
			: "exam"
	) as Tab;
	const setTab = (t: Tab) =>
		setParams(t === "exam" ? {} : { tab: t }, { replace: true, preventScrollReset: true });
	const live = d.exam?.enabled;
	const s = d.stats;
	const kpis = [
		[
			"Certificates issued",
			String(s.issued),
			s.takers ? `${s.takers} took the exam` : "Nobody has taken it yet",
		],
		[
			"Pass rate",
			s.passRate === null ? "—" : `${s.passRate}%`,
			s.firstTry === null ? "No attempts yet" : `${s.firstTry}% on the first try`,
		],
		[
			"Average score",
			s.averageScore === null ? "—" : `${s.averageScore}%`,
			`Pass mark ${d.exam ? Math.round((d.exam.passMark / d.exam.questionCount) * 100) : 80}%`,
		],
		[
			"Shared",
			String(s.shared),
			`${s.verifyViews.toLocaleString("en")} visits to verify pages`,
		],
	];
	return (
		<>
			<AdminHeader
				crumbs={[
					{ label: "Certification", to: "/admin/certification" },
					{ label: d.course.title },
				]}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Certification"
					badge={
						<Pill tone={live ? "ok" : d.exam ? "warn" : "off"}>
							{live ? "Exam live" : d.exam ? "Draft" : "No exam yet"}
						</Pill>
					}
					sub="One multiple-choice exam per course. Learners who pass get a certificate made for them, with its own link anyone can check."
				/>
				<dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
					{kpis.map(([t, v, sub]) => (
						<div key={t} className="flex flex-col gap-1 rounded-xl border p-4">
							<dt className="text-sm text-muted-foreground">{t}</dt>
							<dd className="m-0 text-2xl font-semibold tracking-[-0.02em]">{v}</dd>
							<span className="text-xs text-muted-foreground">{sub}</span>
						</div>
					))}
				</dl>
				<div
					role="tablist"
					aria-label="Certification"
					className="inline-flex self-start rounded-lg bg-zinc-100 p-1"
				>
					{(
						[
							["exam", "Exam"],
							["certificate", "Certificate"],
							["issued", `Issued · ${d.issued.total.toLocaleString("en")}`],
						] as [Tab, string][]
					).map(([key, label]) => (
						<button
							key={key}
							type="button"
							role="tab"
							aria-selected={tab === key}
							onClick={() => setTab(key)}
							className={cn(
								"h-8 rounded-md px-3.5 text-sm font-medium",
								tab === key
									? "bg-white text-foreground shadow-xs"
									: "text-zinc-500 hover:text-foreground",
							)}
						>
							{label}
						</button>
					))}
				</div>
				{tab === "exam" ? (
					<ExamTab d={d} />
				) : tab === "certificate" ? (
					<CertificateTab d={d} />
				) : (
					<IssuedTab d={d} />
				)}
			</main>
		</>
	);
}

// --- Exam ------------------------------------------------------------------------------------------

function ExamTab({ d }: { d: Data }) {
	const revalidator = useRevalidator();
	const exam = d.exam;
	const [rules, setRules] = useState({
		questionCount: exam?.questionCount ?? 15,
		passMark: exam?.passMark ?? 12,
		maxAttempts: exam?.maxAttempts ?? 3,
		cooldownHours: exam?.cooldownHours ?? 24,
		shuffle: exam?.shuffle ?? true,
		reviewAfterPass: exam?.reviewAfterPass ?? true,
		answersAfterFail: exam?.answersAfterFail ?? false,
	});
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const [importing, setImporting] = useState(false);
	const [saving, setSaving] = useState(false);
	const editingLocale = (d.course.originalLocale as Locale) ?? "en";
	const bank = d.questions;
	const missing = d.locales.filter((l) => (d.counts[l] ?? 0) < bank.length && bank.length > 0);
	const lessonById = new Map(d.lessons.map((l) => [l.id, l]));

	async function saveRules(extra: Record<string, unknown> = {}) {
		setSaving(true);
		try {
			await api(`/admin/courses/${d.course.id}/exam`, {
				method: "PUT",
				body: { ...rules, ...extra },
			});
			toast.success("Exam saved");
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "cannot_enable"
					? String(error.data.message ?? "The exam can't go live yet.")
					: error instanceof ApiError && error.code === "pass_mark_too_high"
						? "The pass mark can't be more than the number of questions."
						: "Couldn't save the exam.",
			);
		} finally {
			setSaving(false);
		}
	}

	const num = (key: keyof typeof rules, min: number, max: number) => (
		<Input
			type="number"
			min={min}
			max={max}
			value={rules[key] as number}
			disabled={!d.canEdit}
			onChange={(e) => setRules((r) => ({ ...r, [key]: Number(e.target.value) }))}
			className="h-8 w-20"
		/>
	);
	const pct = rules.questionCount ? Math.round((rules.passMark / rules.questionCount) * 100) : 0;
	const rows: [string, React.ReactNode, string][] = [
		[
			"Unlocks after",
			<span key="u" className="font-medium">
				{d.course.publishedLessons === 1
					? "The lesson watched"
					: `All ${d.course.publishedLessons} lessons watched`}
			</span>,
			"Watched to at least 90%",
		],
		[
			"Questions per attempt",
			num("questionCount", 1, 100),
			`Drawn from ${bank.length} in the bank`,
		],
		[
			"Pass mark",
			<span key="p" className="flex items-center gap-2">
				{num("passMark", 1, 100)}{" "}
				<span className="text-sm text-muted-foreground">right · {pct}%</span>
			</span>,
			`${rules.passMark} of ${rules.questionCount} right`,
		],
		["Tries", num("maxAttempts", 1, 20), "Then contact support"],
		[
			"Wait between tries",
			<span key="w" className="flex items-center gap-2">
				{num("cooldownHours", 0, 720)}{" "}
				<span className="text-sm text-muted-foreground">hours</span>
			</span>,
			"Reminder email if opted in",
		],
	];
	const switches: [keyof typeof rules, string][] = [
		["shuffle", "Shuffle questions and answers"],
		["reviewAfterPass", "Show missed questions after passing"],
		["answersAfterFail", "Show right answers to people who fail"],
	];

	return (
		<div className="flex flex-col gap-6">
			<section className="flex flex-col gap-4 rounded-xl border p-5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<h2 className="m-0 text-base font-semibold">Exam rules</h2>
					{d.canEdit ? (
						<label className="flex items-center gap-2.5 text-sm">
							<span className="font-medium">{exam?.enabled ? "Live" : "Draft"}</span>
							<Switch
								checked={!!exam?.enabled}
								disabled={saving}
								onCheckedChange={(on) => saveRules({ enabled: on })}
								aria-label="Exam live"
							/>
						</label>
					) : null}
				</div>
				{d.enableProblem ? (
					<p className="m-0 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
						{exam?.enabled ? "Learners can't see this exam. " : null}
						{d.enableProblem}
					</p>
				) : null}
				<dl className="m-0 flex flex-col">
					{rows.map(([t, v, sub]) => (
						<div
							key={t}
							className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t py-3 first:border-t-0"
						>
							<dt className="w-48 text-sm text-muted-foreground">{t}</dt>
							<dd className="m-0 flex flex-1 flex-wrap items-center gap-x-4 gap-y-1">
								{v}
								<span className="text-xs text-muted-foreground">{sub}</span>
							</dd>
						</div>
					))}
				</dl>
				<div className="flex flex-col gap-2.5 border-t pt-4">
					{switches.map(([key, label]) => (
						<label key={key} className="flex items-center gap-3 text-sm">
							<Switch
								checked={rules[key] as boolean}
								disabled={!d.canEdit}
								onCheckedChange={(on) => setRules((r) => ({ ...r, [key]: on }))}
							/>
							{label}
						</label>
					))}
				</div>
				{d.canEdit ? (
					<button
						type="button"
						onClick={() => saveRules()}
						disabled={saving}
						className={cn(buttonClass.primary, "self-start")}
					>
						Save rules
					</button>
				) : null}
			</section>

			<section className="flex flex-col gap-3">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div className="flex flex-col gap-0.5">
						<h2 className="m-0 text-base font-semibold">Question bank</h2>
						<p className="m-0 text-sm text-muted-foreground">
							{bank.length} question{bank.length === 1 ? "" : "s"}. Each attempt draws{" "}
							{rules.questionCount}.
						</p>
					</div>
					{d.canEdit ? (
						<div className="flex flex-wrap gap-2">
							<button
								type="button"
								onClick={() => setImporting(true)}
								className={buttonClass.outline}
							>
								<FileUp className="size-4" aria-hidden="true" />
								Import CSV
							</button>
							<button
								type="button"
								onClick={() => setEditing("new")}
								className={buttonClass.primary}
							>
								<Plus className="size-4" aria-hidden="true" />
								Add question
							</button>
						</div>
					) : null}
				</div>
				{missing.map((l) => (
					<p
						key={l}
						className="m-0 rounded-lg border border-info-line bg-info-soft px-3 py-2 text-sm text-info"
					>
						The exam shows in <span lang={l}>{localeName(l)}</span> once all{" "}
						{bank.length} questions have it. {d.counts[l] ?? 0} of {bank.length} done.{" "}
						<a
							href={`/api/admin/courses/${d.course.id}/exam/questions.csv?locale=${l}`}
							className="font-medium"
						>
							Export for translation
						</a>
					</p>
				))}
				{editing === "new" ? (
					<QuestionEditor
						d={d}
						question={null}
						defaultLocale={editingLocale}
						onClose={() => setEditing(null)}
					/>
				) : null}
				{bank.length ? (
					<div className="overflow-x-auto rounded-xl border">
						<table className="w-full border-separate border-spacing-0 text-sm">
							<thead>
								<tr className="text-left text-muted-foreground">
									{["#", "Question", "Lesson", "Languages", "Got it right"].map(
										(h) => (
											<th
												key={h}
												className="h-10 border-b px-4 font-medium whitespace-nowrap"
											>
												{h}
											</th>
										),
									)}
								</tr>
							</thead>
							<tbody>
								{bank.map((q, i) => {
									const t =
										q.translations[editingLocale] ??
										Object.values(q.translations)[0];
									const lesson = q.lessonId
										? lessonById.get(q.lessonId)
										: undefined;
									const open = editing === q.id;
									return (
										<Fragment key={q.id}>
											<tr className={cn(open && "bg-zinc-50")}>
												<td className="border-b px-4 py-3 text-muted-foreground">
													{i + 1}
												</td>
												<th
													scope="row"
													className="border-b px-4 py-3 text-left font-normal"
												>
													<button
														type="button"
														onClick={() =>
															setEditing(open ? null : q.id)
														}
														className="text-left font-medium hover:underline"
													>
														{t?.prompt || (
															<span className="text-muted-foreground italic">
																No text yet
															</span>
														)}
													</button>
												</th>
												<td className="border-b px-4 py-3 whitespace-nowrap text-zinc-600">
													{lesson ? `Lesson ${lesson.n}` : "—"}
												</td>
												<td className="border-b px-4 py-3">
													<span className="flex flex-wrap gap-1">
														{d.locales.map((l) => {
															const done =
																q.translations[l]?.complete;
															return (
																<span
																	key={l}
																	className={cn(
																		"rounded px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase",
																		done
																			? "bg-zinc-900 text-zinc-50"
																			: "border border-zinc-200 text-zinc-400 line-through",
																	)}
																>
																	{l}
																</span>
															);
														})}
													</span>
												</td>
												<td className="border-b px-4 py-3">
													{q.rate === null ? "—" : `${q.rate}%`}
												</td>
											</tr>
											{open ? (
												<tr>
													<td
														colSpan={5}
														className="border-b bg-zinc-50 p-4"
													>
														<QuestionEditor
															d={d}
															question={q}
															number={i + 1}
															defaultLocale={editingLocale}
															onClose={() => setEditing(null)}
														/>
													</td>
												</tr>
											) : null}
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
				) : (
					<EmptyState title="No questions yet">
						Add questions one by one, or import a CSV with the columns question,
						answer_a to answer_d, correct (A–D), why and lesson.
					</EmptyState>
				)}
			</section>
			{importing ? <ImportDialog d={d} onClose={() => setImporting(false)} /> : null}
		</div>
	);
}

type Question = Data["questions"][number];

function QuestionEditor({
	d,
	question,
	number,
	defaultLocale,
	onClose,
}: {
	d: Data;
	question: Question | null;
	number?: number;
	defaultLocale: Locale;
	onClose: () => void;
}) {
	const revalidator = useRevalidator();
	const [locale, setLocale] = useState<Locale>(defaultLocale);
	const empty = { prompt: "", options: ["", "", "", ""], explanation: "" };
	const textFor = (l: Locale) => {
		const t = question?.translations[l];
		return t
			? {
					prompt: t.prompt,
					options: [...t.options, "", "", "", ""].slice(0, 4),
					explanation: t.explanation ?? "",
				}
			: { ...empty, options: [...empty.options] };
	};
	const [texts, setTexts] = useState<Record<string, ReturnType<typeof textFor>>>(() =>
		Object.fromEntries(d.locales.map((l) => [l, textFor(l)])),
	);
	const [correct, setCorrect] = useState(question?.correctOption ?? 0);
	const [lessonId, setLessonId] = useState(question?.lessonId ?? "");
	const [chapterId, setChapterId] = useState(question?.chapterId ?? "");
	const [busy, setBusy] = useState(false);
	const text = texts[locale];
	const lesson = d.lessons.find((l) => l.id === lessonId);
	const setText = (patch: Partial<typeof text>) =>
		setTexts((all) => ({ ...all, [locale]: { ...all[locale], ...patch } }));

	async function save() {
		setBusy(true);
		try {
			// Every language that was typed in, not only the tab that's open.
			const changed = d.locales.filter(
				(l) => JSON.stringify(texts[l]) !== JSON.stringify(textFor(l)),
			);
			const body = {
				texts: Object.fromEntries(changed.map((l) => [l, texts[l]])),
				correctOption: correct,
				lessonId: lessonId || null,
				chapterId: chapterId || null,
			};
			if (question)
				await api(`/admin/exam-questions/${question.id}`, { method: "PUT", body });
			else await api(`/admin/courses/${d.course.id}/exam/questions`, { body });
			toast.success("Question saved");
			await revalidator.revalidate();
			if (!question) onClose();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "prompt_required"
					? "Write the question first."
					: "Couldn't save the question.",
			);
		} finally {
			setBusy(false);
		}
	}

	async function remove() {
		if (!question || !window.confirm("Delete this question in every language?")) return;
		try {
			await api(`/admin/exam-questions/${question.id}`, { method: "DELETE" });
			toast.success("Question deleted");
			onClose();
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't delete the question.");
		}
	}

	return (
		<div className="flex flex-col gap-4 rounded-xl border bg-white p-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h3 className="m-0 text-base font-semibold">
					{question ? `Question ${number}` : "New question"}
				</h3>
				<div
					role="tablist"
					aria-label="Language"
					className="inline-flex rounded-lg bg-zinc-100 p-0.5"
				>
					{d.locales.map((l) => (
						<button
							key={l}
							type="button"
							role="tab"
							aria-selected={locale === l}
							onClick={() => setLocale(l)}
							className={cn(
								"h-7 rounded-md px-2.5 font-mono text-xs font-medium uppercase",
								locale === l ? "bg-white shadow-xs" : "text-zinc-500",
							)}
						>
							{l}
						</button>
					))}
				</div>
			</div>
			<label className="flex flex-col gap-1.5">
				<span className="text-xs font-medium text-zinc-600">Question</span>
				<Textarea
					lang={locale}
					dir={locale === "he" ? "rtl" : undefined}
					value={text.prompt}
					onChange={(e) => setText({ prompt: e.target.value })}
					rows={2}
				/>
			</label>
			<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
				<legend className="mb-1.5 p-0 text-xs font-medium text-zinc-600">
					Answers · pick the right one
				</legend>
				{text.options.map((o, i) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: always four answers, A to D.
						key={i}
						className={cn(
							"flex items-center gap-2.5 rounded-lg border p-2",
							correct === i ? "border-success-line bg-success-soft" : "bg-white",
						)}
					>
						<input
							type="radio"
							name={`correct-${question?.id ?? "new"}`}
							checked={correct === i}
							onChange={() => setCorrect(i)}
							aria-label={`Answer ${"ABCD"[i]} is right`}
							className="size-4 accent-emerald-700"
						/>
						<span className="w-4 text-xs font-semibold text-zinc-500">{"ABCD"[i]}</span>
						<Input
							lang={locale}
							dir={locale === "he" ? "rtl" : undefined}
							value={o}
							onChange={(e) =>
								setText({
									options: text.options.map((x, j) =>
										j === i ? e.target.value : x,
									),
								})
							}
							className="h-8 flex-1 bg-white"
						/>
					</div>
				))}
			</fieldset>
			<label className="flex flex-col gap-1.5">
				<span className="text-xs font-medium text-zinc-600">Why it's right</span>
				<Textarea
					lang={locale}
					dir={locale === "he" ? "rtl" : undefined}
					value={text.explanation}
					onChange={(e) => setText({ explanation: e.target.value })}
					rows={2}
				/>
				<span className="text-xs text-muted-foreground">
					Shown with the link to the chapter after the exam.
				</span>
			</label>
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex flex-col gap-1.5">
					<span className="text-xs font-medium text-zinc-600">Rewatch link</span>
					<select
						value={lessonId}
						onChange={(e) => {
							setLessonId(e.target.value);
							setChapterId("");
						}}
						className="h-9 rounded-lg border bg-white px-2 text-sm"
					>
						<option value="">No lesson</option>
						{d.lessons.map((l) => (
							<option key={l.id} value={l.id}>
								Lesson {l.n} · {l.title}
							</option>
						))}
					</select>
				</label>
				{lesson?.chapters.length ? (
					<label className="flex flex-col gap-1.5">
						<span className="text-xs font-medium text-zinc-600">Chapter</span>
						<select
							value={chapterId}
							onChange={(e) => setChapterId(e.target.value)}
							className="h-9 rounded-lg border bg-white px-2 text-sm"
						>
							<option value="">Start of the lesson</option>
							{lesson.chapters.map((ch) => (
								<option key={ch.id} value={ch.id}>
									{ch.n} · {ch.title}
								</option>
							))}
						</select>
					</label>
				) : null}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={save}
					disabled={busy}
					className={buttonClass.primary}
				>
					Save question
				</button>
				<button type="button" onClick={onClose} className={buttonClass.ghost}>
					Close
				</button>
				{question ? (
					<button
						type="button"
						onClick={remove}
						className={cn(buttonClass.ghost, "ms-auto text-red-700 hover:bg-red-50")}
					>
						<Trash2 className="size-4" aria-hidden="true" />
						Delete
					</button>
				) : null}
			</div>
		</div>
	);
}

function ImportDialog({ d, onClose }: { d: Data; onClose: () => void }) {
	const revalidator = useRevalidator();
	const [locale, setLocale] = useState<Locale>((d.course.originalLocale as Locale) ?? "en");
	const [csv, setCsv] = useState("");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<{
		added: number;
		updated: number;
		errors: string[];
	} | null>(null);
	async function run() {
		setBusy(true);
		try {
			const res = await api<{ added: number; updated: number; errors: string[] }>(
				`/admin/courses/${d.course.id}/exam/import`,
				{ body: { locale, csv } },
			);
			setResult(res);
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "bad_header"
					? "The first row needs the column names: id, question, answer_a … answer_d, correct, why, lesson, chapter."
					: "Couldn't import the file.",
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Import questions</DialogTitle>
					<DialogDescription>
						A CSV with the columns question, answer_a, answer_b, answer_c, answer_d,
						correct (A–D), why, lesson and chapter (numbers). To add a language to
						existing questions, export the bank, fill in the text and keep the id
						column.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<label className="flex items-center gap-3 text-sm">
						Language
						<select
							value={locale}
							onChange={(e) => setLocale(e.target.value as Locale)}
							className="h-9 rounded-lg border bg-white px-2"
						>
							{d.locales.map((l) => (
								<option key={l} value={l}>
									{localeName(l)}
								</option>
							))}
						</select>
						<a
							href={`/api/admin/courses/${d.course.id}/exam/questions.csv?locale=${locale}`}
							className="ms-auto inline-flex items-center gap-1 text-sm font-medium"
						>
							<Download className="size-3.5" aria-hidden="true" />
							Export this language
						</a>
					</label>
					<label className={cn(buttonClass.outline, "cursor-pointer self-start")}>
						<Upload className="size-4" aria-hidden="true" />
						Choose a CSV file
						<input
							type="file"
							accept=".csv,text/csv"
							className="sr-only"
							onChange={async (e) =>
								setCsv(await (e.target.files?.[0]?.text() ?? Promise.resolve("")))
							}
						/>
					</label>
					<Textarea
						value={csv}
						onChange={(e) => setCsv(e.target.value)}
						rows={6}
						placeholder="…or paste the CSV here"
						className="field-sizing-fixed h-40 resize-y font-mono text-xs whitespace-pre"
					/>
					{result ? (
						<div className="rounded-lg border p-3 text-sm">
							Added {result.added}, updated {result.updated}.
							{result.errors.length ? (
								<ul className="m-0 mt-2 list-disc ps-5 text-red-700">
									{result.errors.slice(0, 8).map((e) => (
										<li key={e}>{e}</li>
									))}
								</ul>
							) : null}
						</div>
					) : null}
				</div>
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						{result ? "Done" : "Cancel"}
					</button>
					<button
						type="button"
						onClick={run}
						disabled={busy || !csv.trim()}
						className={buttonClass.primary}
					>
						Import
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// --- Certificate ------------------------------------------------------------------------------------

function CertificateTab({ d }: { d: Data }) {
	const revalidator = useRevalidator();
	if (!d.canEdit)
		return (
			<p className="m-0 text-sm text-muted-foreground">
				Your role can't change certificate designs.
			</p>
		);
	return (
		<CertificateDesigner
			key={JSON.stringify(d.courseDesign ?? d.academyDesign)}
			initial={d.courseDesign ?? d.academyDesign}
			courseId={d.course.id}
			locales={d.locales}
			scope={{ value: d.courseDesign ? "course" : "all", courseTitle: d.course.title }}
			onSave={async (design, scope) => {
				await api("/admin/certificate-design", {
					method: "PUT",
					body: { scope, courseId: d.course.id, design },
				});
				await revalidator.revalidate();
			}}
		/>
	);
}

// --- Issued -----------------------------------------------------------------------------------------

type IssuedList = Data["issued"];
type Issued = IssuedList["certificates"][number];

function IssuedTab({ d }: { d: Data }) {
	const revalidator = useRevalidator();
	const [q, setQ] = useState("");
	const [page, setPage] = useState(1);
	const [found, setFound] = useState<IssuedList>(d.issued);
	const [loading, setLoading] = useState(false);
	const rows = found.certificates;
	const [revoking, setRevoking] = useState<Issued | null>(null);
	const [reason, setReason] = useState("");
	useEffect(() => {
		// The first page comes with the page itself.
		if (!q.trim() && page === 1) {
			setFound(d.issued);
			return;
		}
		// An answer that comes after the next search or page is dropped.
		let current = true;
		const timer = setTimeout(async () => {
			setLoading(true);
			try {
				const res = await api<IssuedList>(
					`/admin/certificates?courseId=${d.course.id}&q=${encodeURIComponent(q.trim())}&page=${page}`,
				);
				if (current) setFound(res);
			} catch {
				if (current) toast.error("Couldn't load the certificates.");
			} finally {
				if (current) setLoading(false);
			}
		}, 250);
		return () => {
			clearTimeout(timer);
			current = false;
			setLoading(false);
		};
	}, [q, page, d.course.id, d.issued]);
	const date = useMemo(
		() => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }),
		[],
	);

	async function act(
		row: Issued,
		action: "revoke" | "restore" | "redraw",
		body: Record<string, unknown> = {},
	) {
		try {
			await api(`/admin/certificates/${row.id}/${action}`, { body });
			toast.success(
				action === "revoke"
					? "Certificate revoked. The learner gets an email."
					: action === "restore"
						? "Certificate restored"
						: "It will be drawn again with the current design",
			);
			setRevoking(null);
			setReason("");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't do that.");
		}
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<label className="relative flex-[1_1_280px]">
					<span className="sr-only">Search certificates</span>
					<Search
						className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
						aria-hidden="true"
					/>
					<Input
						value={q}
						onChange={(e) => {
							setQ(e.target.value);
							setPage(1);
						}}
						placeholder="Search by name, email or ID"
						className="h-9 ps-9"
					/>
				</label>
				{d.canExport ? (
					<a
						href={`/api/admin/certificates.csv?courseId=${d.course.id}`}
						className={buttonClass.outline}
					>
						<Download className="size-4" aria-hidden="true" />
						Export CSV
					</a>
				) : null}
			</div>
			{rows.length ? (
				<div className={cn("overflow-x-auto rounded-xl border", loading && "opacity-70")}>
					<table className="w-full border-separate border-spacing-0 text-sm">
						<thead>
							<tr className="text-left text-muted-foreground">
								{[
									"Learner",
									"Score",
									"Issued",
									"Credential ID",
									"Shared",
									"Status",
									"",
								].map((h) => (
									<th
										key={h}
										className="h-10 border-b px-4 font-medium whitespace-nowrap"
									>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((r, i) => {
								const cell = cn(
									"px-4 py-3 align-middle",
									i < rows.length - 1 && "border-b",
								);
								return (
									<tr key={r.id}>
										<th
											scope="row"
											className={cn(cell, "text-left font-normal")}
										>
											<span className="flex flex-col">
												<span className="font-medium">{r.name}</span>
												<span className="text-xs text-muted-foreground">
													{r.email}
												</span>
											</span>
										</th>
										<td className={cell}>
											{r.pct === null ? "—" : `${r.pct}%`}
										</td>
										<td className={cn(cell, "whitespace-nowrap")}>
											{date.format(r.issuedAt)}
										</td>
										<td className={cell}>
											<a
												href={`/verify/${r.id}`}
												target="_blank"
												rel="noreferrer"
												className="font-mono text-xs whitespace-nowrap"
											>
												{r.id}
											</a>
										</td>
										<td
											className={cn(
												cell,
												!r.sharedVia?.length && "text-muted-foreground",
											)}
										>
											{r.sharedVia?.length
												? sharedLabel(r.sharedVia)
												: "Not yet"}
										</td>
										<td className={cell}>
											<Pill
												tone={
													r.status === "valid"
														? "ok"
														: r.status === "revoked"
															? "error"
															: "off"
												}
											>
												{r.status === "valid"
													? "Valid"
													: r.status === "revoked"
														? "Revoked"
														: "Expired"}
											</Pill>
										</td>
										<td className={cn(cell, "text-right")}>
											{d.canRevoke || d.canEdit ? (
												<DropdownMenu>
													<DropdownMenuTrigger
														aria-label={`Actions for ${r.name}`}
														className={buttonClass.ghost}
													>
														<MoreHorizontal
															className="size-4"
															aria-hidden="true"
														/>
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end">
														<DropdownMenuItem asChild>
															<a
																href={`/files/certificates/${r.id}/certificate.pdf`}
																target="_blank"
																rel="noreferrer"
															>
																Open the PDF
															</a>
														</DropdownMenuItem>
														{d.canEdit ? (
															<DropdownMenuItem
																onSelect={() => act(r, "redraw")}
															>
																Draw again with the current design
															</DropdownMenuItem>
														) : null}
														{d.canRevoke ? (
															r.status === "revoked" ? (
																<DropdownMenuItem
																	onSelect={() =>
																		act(r, "restore")
																	}
																>
																	Restore
																</DropdownMenuItem>
															) : (
																<DropdownMenuItem
																	className="text-red-700"
																	onSelect={() => setRevoking(r)}
																>
																	Revoke…
																</DropdownMenuItem>
															)
														) : null}
													</DropdownMenuContent>
												</DropdownMenu>
											) : null}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			) : (
				<EmptyState title={q ? "No certificates match" : "No certificates yet"}>
					{q
						? "Try another name, email or ID."
						: "They show here as learners pass the exam."}
				</EmptyState>
			)}
			<div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
				<span>
					Showing {rows.length} of {found.total.toLocaleString("en")}
				</span>
				<span className="flex gap-2">
					<button
						type="button"
						disabled={loading || found.page <= 1}
						onClick={() => setPage(found.page - 1)}
						className={buttonClass.outline}
					>
						Previous
					</button>
					<button
						type="button"
						disabled={loading || found.page >= found.pages}
						onClick={() => setPage(found.page + 1)}
						className={buttonClass.outline}
					>
						Next
					</button>
				</span>
			</div>
			<p className="m-0 text-xs text-muted-foreground">
				Revoking keeps the record and turns the public page red. The learner gets an email.
			</p>
			<Dialog open={!!revoking} onOpenChange={(open) => !open && setRevoking(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Revoke {revoking?.name}'s certificate?</DialogTitle>
						<DialogDescription>
							<span className="font-mono">{revoking?.id}</span> stays on record, its
							public page turns red, and {revoking?.email} gets an email with the
							reason.
						</DialogDescription>
					</DialogHeader>
					<label className="flex flex-col gap-1.5">
						<span className="text-sm font-medium">Reason</span>
						<Textarea
							value={reason}
							onChange={(e) => setReason(e.target.value)}
							rows={3}
							maxLength={300}
							placeholder="For example: answers were shared in a group chat."
						/>
					</label>
					<DialogFooter>
						<button
							type="button"
							onClick={() => setRevoking(null)}
							className={buttonClass.ghost}
						>
							Cancel
						</button>
						<button
							type="button"
							onClick={() => revoking && act(revoking, "revoke", { reason })}
							className="inline-flex h-9 items-center rounded-lg bg-red-700 px-3.5 text-sm font-medium text-white hover:bg-red-800"
						>
							Revoke
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
