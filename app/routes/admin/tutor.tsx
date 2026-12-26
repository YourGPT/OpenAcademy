import { captionSyncs, lessons, lessonTranslations, tutorQuestions } from "@db/schema";
import { type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { getSettings } from "@server/lib/settings";
import { translationTable } from "@server/services/translations";
import { desc, eq, inArray } from "drizzle-orm";
import {
	Bot,
	Captions,
	CircleCheck,
	ExternalLink,
	RefreshCw,
	TriangleAlert,
	UserRound,
} from "lucide-react";
import { useState } from "react";
import { data, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass, PageTitle, Pill } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/tutor";

export async function loader({ context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	const role = session?.user.role;
	if (!can(role, "tutor.edit") && !can(role, "tutor.handoffs")) throw data(null, { status: 403 });
	// Editors limited to some courses see only those videos and questions, and can't change
	// the academy-wide chatbot.
	const scope = courseScope(session?.user);
	const [settings, table, syncs, suggested, questions] = await Promise.all([
		getSettings(db, ["tutor", "academy"]),
		translationTable(db),
		db.select().from(captionSyncs).all(),
		db
			.select({
				lessonId: lessonTranslations.lessonId,
				locale: lessonTranslations.locale,
				questions: lessonTranslations.questions,
			})
			.from(lessonTranslations)
			.all(),
		db
			.select({
				question: tutorQuestions.question,
				locale: tutorQuestions.locale,
				handedOff: tutorQuestions.handedOff,
				createdAt: tutorQuestions.createdAt,
				lessonSlug: lessons.slug,
				lessonId: lessons.id,
			})
			.from(tutorQuestions)
			.leftJoin(lessons, eq(lessons.id, tutorQuestions.lessonId))
			.where(scope ? inArray(lessons.courseId, scope.length ? scope : [""]) : undefined)
			.orderBy(desc(tutorQuestions.createdAt))
			.limit(30)
			.all(),
	]);
	const reachable = scope ? table.filter((c) => scope.includes(c.id)) : table;
	const published = reachable.flatMap((c) =>
		c.lessons
			.filter((l) => l.status === "published")
			.map((l) => ({
				id: l.id,
				title: l.titles[l.originalLocale]?.title || l.folder || "Video",
				captions: l.captions,
			})),
	);
	const questionsByLesson: Record<string, Record<string, string[]>> = Object.fromEntries(
		published.map((l) => [l.id, {}]),
	);
	for (const r of suggested) {
		const own = questionsByLesson[r.lessonId];
		if (own) own[r.locale] = r.questions ?? [];
	}
	return {
		tutor: settings.tutor,
		contactEmail: settings.academy.contactEmail,
		hasApiKey: Boolean(env.YOURGPT_API_KEY),
		canEdit: can(role, "tutor.edit"),
		/** The chatbot itself: widget code, project, sync and handoff address. */
		canEditChatbot: can(role, "tutor.edit") && !scope,
		lessons: published,
		syncs: syncs
			.filter((s) => published.some((l) => l.id === s.lessonId))
			.map((s) => ({
				lessonId: s.lessonId,
				locale: s.locale,
				status: s.status,
				error: s.error,
				syncedAt: s.syncedAt?.toISOString() ?? null,
			})),
		questions: questions.map((q) => ({ ...q, createdAt: q.createdAt.toISOString() })),
		questionsByLesson,
		locales: site.locales as string[],
	};
}

export function meta() {
	return [{ title: "Course tutor · Admin" }];
}

export default function TutorAdmin({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [code, setCode] = useState(d.tutor.widgetCode ?? "");
	const [projectUid, setProjectUid] = useState(d.tutor.projectUid ?? "");
	const [handoff, setHandoff] = useState(d.tutor.handoffEmail);
	const [lessonId, setLessonId] = useState(d.lessons[0]?.id ?? "");
	const [qLocale, setQLocale] = useState(d.locales[0] ?? "en");
	const [qs, setQs] = useState<string[]>(() =>
		padded(d.questionsByLesson[d.lessons[0]?.id ?? ""]?.[d.locales[0] ?? "en"]),
	);
	const [saving, setSaving] = useState(false);

	function padded(list: string[] | undefined) {
		const items = [...(list ?? [])];
		while (items.length < 3) items.push("");
		return items.slice(0, 5);
	}

	async function save(body: Record<string, unknown>, message = "Saved") {
		setSaving(true);
		try {
			await api("/admin/tutor", { method: "PUT", body });
			toast.success(message);
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "widget_id_not_found"
					? "We couldn't find a widget ID in that code."
					: error instanceof ApiError && error.code === "invalid_email"
						? "Enter a valid email address."
						: "Couldn't save.",
			);
		} finally {
			setSaving(false);
		}
	}

	async function saveQuestions() {
		try {
			await api("/admin/tutor/questions", {
				method: "PUT",
				body: { lessonId, locale: qLocale, questions: qs },
			});
			toast.success("Suggested questions saved");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't save the questions.");
		}
	}

	async function syncAll() {
		try {
			const res = await api<{ queued: number }>("/admin/tutor/sync", { body: {} });
			toast.success(`Queued ${res.queued} videos for caption sync`);
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "no_api_key"
					? "Set YOURGPT_API_KEY first."
					: error instanceof ApiError && error.code === "no_project_uid"
						? "Add the chatbot's project UID first."
						: "Couldn't start the sync.",
			);
		}
	}

	const syncFor = (id: string) => d.syncs.filter((s) => s.lessonId === id);

	return (
		<>
			<AdminHeader crumbs={[{ label: "Course tutor" }]} />
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title="Course tutor"
					sub="Your YourGPT chatbot, beside every video. Connect it with its widget code. It answers from the video's captions and your docs, and gets the lesson, chapter, time and language with each question."
				/>
				<div className="flex flex-wrap items-start gap-6">
					<div className="flex min-w-0 flex-[999_1_600px] flex-col gap-6">
						<section className="flex flex-col gap-4 rounded-xl border p-5">
							<div className="flex items-start gap-3">
								<span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-blue-50 text-link">
									<Bot className="size-5" aria-hidden="true" />
								</span>
								<span className="flex flex-1 flex-col gap-0.5">
									<span className="flex items-center gap-2 font-semibold">
										Your YourGPT chatbot
										{d.tutor.widgetId ? (
											<Pill tone="ok">Connected</Pill>
										) : (
											<Pill tone="off">Not connected</Pill>
										)}
									</span>
									<span className="text-[13px] text-muted-foreground">
										Its model, tone and limits are set in YourGPT. The academy
										adds the lesson context.
									</span>
								</span>
								<a
									href="https://chatbot.yourgpt.ai/dashboard"
									target="_blank"
									rel="noreferrer"
									className={cn(buttonClass.outline, "h-8 text-[13px]")}
								>
									Open in YourGPT
									<ExternalLink className="size-3.5" aria-hidden="true" />
								</a>
							</div>
							<label className="flex flex-col gap-1.5">
								<span className="font-medium">Widget code</span>
								<Textarea
									value={code}
									onChange={(e) => setCode(e.target.value)}
									disabled={!d.canEditChatbot}
									spellCheck={false}
									placeholder="Paste the widget code from your chatbot's install page in YourGPT"
									className="min-h-24 bg-zinc-50 font-mono text-xs leading-relaxed"
								/>
								{d.tutor.widgetId ? (
									<span className="flex items-center gap-1.5 text-xs text-success">
										<CircleCheck className="size-3.5" aria-hidden="true" />
										Widget found: {d.tutor.widgetId}
									</span>
								) : null}
							</label>
							<div className="flex items-start gap-2.5 rounded-lg border border-warning-line bg-warning-soft px-3 py-2.5 text-[13px] text-warning-ink">
								<TriangleAlert
									className="mt-px size-4 shrink-0 text-warning"
									aria-hidden="true"
								/>
								<span>
									The YourGPT widget SDK has no supported way yet to place the
									chat inside the page or hide its floating button. Learners ask
									from the panel beside the video, and the answer opens in the
									chatbot's own window.
								</span>
							</div>
							{d.canEdit && !d.canEditChatbot ? (
								<p className="m-0 text-[13px] text-muted-foreground">
									The chatbot is shared by every course, so only the Owner, Admins
									and Editors of all courses can change it. You can write the
									suggested questions for your courses' videos.
								</p>
							) : null}
							{d.canEditChatbot ? (
								<div className="flex flex-col gap-3 border-t pt-4">
									<label className="flex items-center justify-between gap-3">
										<span className="flex flex-col">
											<span className="text-sm font-medium">
												Send the video, chapter, time and language with each
												question
											</span>
											<span className="text-xs text-muted-foreground">
												As the chatbot's session data.
											</span>
										</span>
										<Switch
											checked={d.tutor.sendContext}
											onCheckedChange={(v) => save({ sendContext: v })}
										/>
									</label>
									<div className="flex justify-end">
										<button
											type="button"
											className={buttonClass.primary}
											disabled={saving}
											onClick={() => save({ widgetCode: code })}
										>
											Save widget code
										</button>
									</div>
								</div>
							) : null}
						</section>

						<section className="flex flex-col gap-4 rounded-xl border p-5">
							<div className="flex flex-wrap items-end justify-between gap-3">
								<div className="flex flex-col gap-1">
									<h2 className="m-0 text-base font-semibold">What it knows</h2>
									<span className="text-[13px] text-muted-foreground">
										Captions are sent to the chatbot's knowledge when a video is
										published, if YOURGPT_API_KEY is set.
									</span>
								</div>
								{d.canEditChatbot ? (
									<button
										type="button"
										onClick={syncAll}
										className={cn(buttonClass.outline, "h-8 text-[13px]")}
									>
										<RefreshCw className="size-3.5" aria-hidden="true" />
										Sync all captions
									</button>
								) : null}
							</div>
							{!d.hasApiKey ? (
								<p className="m-0 text-[13px] text-muted-foreground">
									YOURGPT_API_KEY isn't set, so captions aren't synced. Add it as
									a Worker secret, or add each video's captions to the chatbot by
									hand.
								</p>
							) : null}
							{d.canEditChatbot ? (
								<div className="flex flex-wrap items-end gap-3">
									<label className="flex flex-[1_1_260px] flex-col gap-1.5">
										<span className="text-sm font-medium">
											Chatbot project UID
										</span>
										<Input
											value={projectUid}
											onChange={(e) => setProjectUid(e.target.value)}
											placeholder="a1b2c3d4-…"
											className="font-mono"
										/>
									</label>
									<label className="flex items-center gap-2 pb-2 text-sm">
										<Switch
											checked={d.tutor.syncCaptions}
											onCheckedChange={(v) => save({ syncCaptions: v })}
										/>
										Sync new captions
									</label>
									<button
										type="button"
										className={buttonClass.outline}
										disabled={saving}
										onClick={() => save({ projectUid })}
									>
										Save
									</button>
								</div>
							) : null}
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr>
										{["Video", "Captions", "Synced"].map((h) => (
											<th
												key={h}
												scope="col"
												className="h-9 border-b text-start font-medium text-muted-foreground"
											>
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{d.lessons.map((l) => {
										const s = syncFor(l.id);
										const failed = s.find((x) => x.status === "failed");
										return (
											<tr key={l.id}>
												<th
													scope="row"
													className="border-b py-2.5 pe-3 text-start font-medium"
												>
													{l.title}
												</th>
												<td className="border-b py-2.5 pe-3">
													<span className="flex items-center gap-1.5 font-mono text-xs uppercase text-zinc-600">
														<Captions
															className="size-3.5"
															aria-hidden="true"
														/>
														{l.captions.join(" ")}
													</span>
												</td>
												<td className="border-b py-2.5 text-xs">
													{failed ? (
														<span
															className="text-red-700"
															title={failed.error ?? ""}
														>
															Failed
														</span>
													) : s.length ? (
														<span className="text-success">
															{
																s.filter(
																	(x) => x.status === "synced",
																).length
															}{" "}
															languages
														</span>
													) : (
														<span className="text-muted-foreground">
															Not yet
														</span>
													)}
												</td>
											</tr>
										);
									})}
									{!d.lessons.length ? (
										<tr>
											<td
												colSpan={3}
												className="py-4 text-center text-muted-foreground"
											>
												No published videos yet.
											</td>
										</tr>
									) : null}
								</tbody>
							</table>
						</section>

						{d.canEdit && d.lessons.length ? (
							<section className="flex flex-col gap-4 rounded-xl border p-5">
								<div className="flex flex-wrap items-end justify-between gap-3">
									<div className="flex flex-col gap-1">
										<h2 className="m-0 text-base font-semibold">
											Suggested questions
										</h2>
										<span className="text-[13px] text-muted-foreground">
											Shown beside each video. Write them in each language,
											like chapter titles.
										</span>
									</div>
									<div
										role="tablist"
										aria-label="Language"
										className="flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
									>
										{d.locales.map((code) => (
											<button
												key={code}
												type="button"
												role="tab"
												aria-selected={qLocale === code}
												onClick={() => {
													setQLocale(code);
													setQs(
														padded(
															d.questionsByLesson[lessonId]?.[code],
														),
													);
												}}
												className={cn(
													"h-7 rounded-md px-2.5 font-mono text-xs uppercase",
													qLocale === code
														? "bg-white shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
														: "text-zinc-500",
												)}
											>
												{code}
											</button>
										))}
									</div>
								</div>
								<select
									value={lessonId}
									onChange={(e) => {
										setLessonId(e.target.value);
										setQs(
											padded(d.questionsByLesson[e.target.value]?.[qLocale]),
										);
									}}
									className="h-9 max-w-md rounded-md border bg-white px-2.5 text-sm"
								>
									{d.lessons.map((l) => (
										<option key={l.id} value={l.id}>
											{l.title}
										</option>
									))}
								</select>
								<div
									className="flex flex-col gap-2"
									dir={localeDir(qLocale as Locale)}
								>
									{qs.map((q, i) => (
										<Input
											// biome-ignore lint/suspicious/noArrayIndexKey: up to five fixed question slots
											key={i}
											aria-label={`Suggested question ${i + 1} in ${localeName(qLocale as Locale)}`}
											value={q}
											onChange={(e) =>
												setQs((prev) =>
													prev.map((x, j) =>
														j === i ? e.target.value : x,
													),
												)
											}
										/>
									))}
								</div>
								<div className="flex justify-end">
									<button
										type="button"
										onClick={saveQuestions}
										className={buttonClass.primary}
									>
										Save questions
									</button>
								</div>
							</section>
						) : null}

						{d.canEditChatbot ? (
							<section className="flex flex-col gap-3 rounded-xl border p-5">
								<h2 className="m-0 text-base font-semibold">How it behaves</h2>
								<label className="flex flex-col gap-1.5">
									<span className="text-sm font-medium">
										“Talk to a person” goes to
									</span>
									<div className="flex gap-2">
										<Input
											type="email"
											dir="ltr"
											value={handoff}
											onChange={(e) => setHandoff(e.target.value)}
											placeholder={d.contactEmail || "support@example.com"}
										/>
										<button
											type="button"
											className={buttonClass.outline}
											disabled={saving}
											onClick={() => save({ handoffEmail: handoff })}
										>
											Save
										</button>
									</div>
									<span className="text-xs text-muted-foreground">
										With the question, the video and the time. Empty uses the
										academy's contact email
										{d.contactEmail ? ` (${d.contactEmail})` : ""}.
									</span>
								</label>
							</section>
						) : null}
					</div>

					<aside className="flex flex-[1_1_300px] flex-col gap-3 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">Asked by learners</h2>
						<span className="text-[13px] text-muted-foreground">
							Questions sent from the panel beside the video. Good topics for the next
							video.
						</span>
						{d.questions.length ? (
							<ul className="m-0 flex list-none flex-col gap-3 p-0">
								{d.questions.map((q, i) => (
									<li
										key={`${q.createdAt}-${q.question.slice(0, 20)}-${q.lessonId ?? i}`}
										className="flex flex-col gap-0.5 text-[13px]"
									>
										<span dir="auto" className="font-medium">
											{q.question}
										</span>
										<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
											{q.handedOff ? (
												<UserRound className="size-3" aria-hidden="true" />
											) : null}
											{[
												q.lessonSlug,
												q.locale?.toUpperCase(),
												// One format on the server and in the browser.
												new Date(q.createdAt).toLocaleDateString("en", {
													timeZone: "UTC",
													month: "short",
													day: "numeric",
												}),
											]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="m-0 text-[13px] text-muted-foreground">
								No questions yet.
							</p>
						)}
					</aside>
				</div>
			</main>
		</>
	);
}
