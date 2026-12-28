import { lessons, tutorQuestions } from "@db/schema";
import { getAppContext } from "@server/context";
import { courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { getSetting } from "@server/lib/settings";
import { desc, eq, inArray } from "drizzle-orm";
import { Bot, ExternalLink } from "lucide-react";
import { useState } from "react";
import { data, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass, CopyButton, PageTitle, Pill } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import { Switch } from "@/components/ui/switch";
import { WidgetIdField } from "@/components/widget-id-field";
import { ApiError, api } from "@/lib/api";
import { TUTOR_ACTIONS, TUTOR_RESTRICTIONS, tutorPersona } from "@/lib/tutor-actions";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/tutor";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	const role = session?.user.role;
	if (!can(role, "tutor.view")) throw data(null, { status: 403 });
	// Editors limited to some courses see only those courses' questions, and can't change the
	// academy-wide chatbot.
	const scope = courseScope(session?.user);
	const [tutor, questions] = await Promise.all([
		getSetting(db, "tutor"),
		db
			.select({
				question: tutorQuestions.question,
				locale: tutorQuestions.locale,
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
	return {
		tutor,
		academyName: site.academyName,
		canEdit: can(role, "tutor.edit"),
		/** The chatbot itself. */
		canEditChatbot: can(role, "tutor.edit") && !scope,
		questions: questions.map((q) => ({ ...q, createdAt: q.createdAt.toISOString() })),
	};
}

export function meta() {
	return [{ title: "Course tutor · Admin" }];
}

export default function TutorAdmin({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [widgetId, setWidgetId] = useState(d.tutor.widgetId ?? "");
	const [widgetError, setWidgetError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	async function save(body: Record<string, unknown>, message = "Saved") {
		setSaving(true);
		try {
			await api("/admin/tutor", { method: "PUT", body });
			toast.success(message);
			await revalidator.revalidate();
		} catch (error) {
			if (error instanceof ApiError && error.code === "widget_id_not_found") {
				setWidgetError(
					"That isn't a widget ID. Copy it from your chatbot's Integrations page.",
				);
				return;
			}
			toast.error("Couldn't save.");
		} finally {
			setSaving(false);
		}
	}

	return (
		<>
			<AdminHeader crumbs={[{ label: "Course tutor" }]} />
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title="Course tutor"
					sub="Your YourGPT chatbot, beside every video. Connect it with its widget ID, and its chat opens inside the lesson page, and from a chat bubble on the other pages. It reads the page or video the learner has open, so there's nothing to train."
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
										How it behaves is set in YourGPT: its tone, suggested
										questions, look and handing over to a person. The academy
										adds what the learner has open.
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
							<WidgetIdField
								value={widgetId}
								onChange={(v) => {
									setWidgetId(v);
									setWidgetError(null);
								}}
								error={widgetError}
								disabled={!d.canEditChatbot}
							/>
							{d.canEdit && !d.canEditChatbot ? (
								<p className="m-0 text-[13px] text-muted-foreground">
									The chatbot is shared by every course, so only the Owner, Admins
									and Editors of all courses can change it.
								</p>
							) : null}
							{d.canEditChatbot ? (
								<div className="flex flex-col gap-3 border-t pt-4">
									<label className="flex items-center justify-between gap-3">
										<span className="flex flex-col">
											<span className="text-sm font-medium">
												Send the page, video, chapter, time and language
												with each question
											</span>
											<span className="text-xs text-muted-foreground">
												It isn't saved in the learner's YourGPT profile. The
												Agent Persona below tells the chatbot how to use it.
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
											onClick={() => save({ widgetId })}
										>
											Save widget ID
										</button>
									</div>
								</div>
							) : null}
						</section>

						{d.canEditChatbot ? <TutorSetup academyName={d.academyName} /> : null}
					</div>

					<aside className="flex flex-[1_1_300px] flex-col gap-3 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">Asked by learners</h2>
						<span className="text-[13px] text-muted-foreground">
							Questions sent from the chat, beside a video or on another page. Good
							topics for the next video.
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

const step = "text-sm marker:text-muted-foreground";
const code =
	"m-0 whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-mono text-xs leading-relaxed text-zinc-700";

/** What to add in YourGPT, so the chatbot can read the open page and move its video. */
function TutorSetup({ academyName }: { academyName: string }) {
	const persona = tutorPersona(academyName);
	return (
		<section className="flex flex-col gap-4 rounded-xl border p-5">
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-base font-semibold">Make it the tutor</h2>
				<span className="text-[13px] text-muted-foreground">
					Set this up once in YourGPT, for all your videos and pages. The chatbot then
					knows which page or video is open with every message, and can read the rest of
					it: a video's chapters and transcript, or a page, and all your courses.
				</span>
			</div>
			<ol className="m-0 flex list-decimal flex-col gap-5 ps-5">
				<li className={step}>
					<div className="flex flex-col gap-2.5">
						<span>
							Use a chatbot that's only for the academy, because these settings apply
							everywhere the chatbot is used. Turn on its <b>Agent Mode</b>.
						</span>
					</div>
				</li>
				<li className={step}>
					<div className="flex flex-col gap-2.5">
						<span>
							Open <b>Widget › AI Copilot Actions</b>, choose <b>Add New Action</b>,
							and add these two. Use the names exactly as they are here.
						</span>
						{TUTOR_ACTIONS.map((action) => {
							const parameters = JSON.stringify(action.parameters, null, 2);
							return (
								<div
									key={action.name}
									className="flex flex-col gap-2.5 rounded-lg border p-3.5"
								>
									<Copyable title="Name" of={action.name} text={action.name}>
										<code className="font-mono text-[13px]">{action.name}</code>
									</Copyable>
									<Copyable
										title="Description"
										of={action.name}
										text={action.description}
									>
										<span className="text-[13px] text-zinc-700">
											{action.description}
										</span>
									</Copyable>
									<Copyable title="Parameters" of={action.name} text={parameters}>
										<pre className={code}>{parameters}</pre>
									</Copyable>
								</div>
							);
						})}
					</div>
				</li>
				<li className={step}>
					<div className="flex flex-col gap-2.5">
						<span>
							Under <b>Settings › AI Agent</b>, replace the whole <b>Agent Persona</b>{" "}
							and <b>Restrictions</b> with these. Text left over from a support
							chatbot makes it turn down questions about the video.
						</span>
						<Copyable title="Agent Persona" text={persona}>
							<pre className={code}>{persona}</pre>
						</Copyable>
						<Copyable title="Restrictions" text={TUTOR_RESTRICTIONS}>
							<pre className={code}>{TUTOR_RESTRICTIONS}</pre>
						</Copyable>
					</div>
				</li>
				<li className={step}>
					<div className="flex flex-col gap-2.5">
						<span>
							Open a video and ask “What is this video about?”, then ask “Which course
							should I start with?” on your home page. If the answers don't fit, check
							the names of the actions and that the old persona is gone.
						</span>
					</div>
				</li>
			</ol>
		</section>
	);
}

function Copyable({
	title,
	of,
	text,
	children,
}: {
	title: string;
	/** Which action it's for, for screen readers. */
	of?: string;
	text: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex items-start gap-3">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="text-xs font-medium text-muted-foreground">{title}</span>
				{children}
			</div>
			<CopyButton text={text} name={of ? `${title}: ${of}` : title} />
		</div>
	);
}
