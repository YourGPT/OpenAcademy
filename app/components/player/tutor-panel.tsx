import { Send, Sparkle, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import { ApiError, api } from "@/lib/api";
import { useRootData, useT } from "@/lib/i18n";
import { waitText } from "@/lib/wait";

declare global {
	interface Window {
		$yourgptChatbot?: {
			execute: (command: string, payload?: unknown) => void;
			set: (type: string, data: Record<string, unknown>) => void;
			on: (event: string, cb: (...args: unknown[]) => void) => void;
		};
	}
}

const WIDGET_SCRIPT = "https://widget.yourgpt.ai/script.js";

/** Loads the YourGPT widget once per page. */
function useWidget(widgetId: string | null) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		if (!widgetId) return;
		if (!document.getElementById("yourgpt-chatbot")) {
			const s = document.createElement("script");
			s.id = "yourgpt-chatbot";
			s.src = WIDGET_SCRIPT;
			s.async = true;
			s.setAttribute("data-widget", widgetId);
			document.body.appendChild(s);
		}
		let tries = 0;
		const timer = setInterval(() => {
			tries++;
			if (window.$yourgptChatbot) {
				clearInterval(timer);
				setReady(true);
			} else if (tries > 60) {
				clearInterval(timer);
			}
		}, 500);
		return () => clearInterval(timer);
	}, [widgetId]);
	return ready;
}

export interface TutorContext {
	courseTitle: string;
	lessonId: string;
	lessonTitle: string;
	chapterId: string | null;
	chapterTitle: string | null;
	timeSec: number;
	locale: string;
	url: string;
}

/**
 * The tutor beside the video: the admin's YourGPT chatbot. The academy sends it the lesson,
 * chapter, time and language as session data. Its answers show in the chatbot's own window:
 * the widget SDK has no supported way to dock it inside the page yet.
 */
export function TutorPanel({
	widgetId,
	sendContext,
	questions,
	context,
}: {
	widgetId: string | null;
	sendContext: boolean;
	questions: string[];
	context: TutorContext;
}) {
	const t = useT();
	const { user } = useRootData();
	const { openSignIn } = useSignIn();
	const ready = useWidget(widgetId);
	const [draft, setDraft] = useState("");
	const [notice, setNotice] = useState<string | null>(null);
	const lastQuestion = useRef("");
	const contextRef = useRef(context);
	contextRef.current = context;

	// Keep the chatbot's session data current: on load, on chapter change, and every 15 seconds.
	const chapterKey = `${context.lessonId}:${context.chapterId}:${context.locale}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: re-send when the chapter or language changes
	useEffect(() => {
		if (!ready || !sendContext) return;
		const send = () => {
			const c = contextRef.current;
			window.$yourgptChatbot?.set("session:data", {
				academy_course: c.courseTitle,
				academy_lesson: c.lessonTitle,
				academy_chapter: c.chapterTitle ?? "",
				academy_time_sec: Math.round(c.timeSec),
				academy_language: c.locale,
				academy_url: c.url,
			});
		};
		send();
		const timer = setInterval(send, 15_000);
		return () => clearInterval(timer);
	}, [ready, sendContext, chapterKey]);

	async function ask(text: string) {
		const question = text.trim();
		if (!question) return;
		if (!user) {
			openSignIn("tutor", () => void ask(question));
			return;
		}
		lastQuestion.current = question;
		setDraft("");
		void api("/tutor/questions", {
			body: {
				lessonId: context.lessonId,
				chapterId: context.chapterId,
				atSec: context.timeSec,
				locale: context.locale,
				question,
			},
		}).catch(() => {});
		if (window.$yourgptChatbot) {
			window.$yourgptChatbot.execute("message:send", { text: question, send: true });
			setNotice(t("tutor.opensWindow"));
		} else {
			setNotice(t("tutor.loading"));
		}
	}

	async function handoff() {
		if (!user) {
			openSignIn("tutor");
			return;
		}
		const question = draft.trim() || lastQuestion.current;
		if (!question) {
			setNotice(t("tutor.humanNeedsQuestion"));
			return;
		}
		try {
			const { delivered } = await api<{ delivered: boolean }>("/tutor/handoff", {
				body: {
					lessonId: context.lessonId,
					chapterId: context.chapterId,
					atSec: context.timeSec,
					locale: context.locale,
					question,
				},
			});
			setDraft("");
			// Without an email, the question is still in the admin: no promise of a reply.
			setNotice(t(delivered ? "tutor.humanSent" : "tutor.humanSaved"));
		} catch (error) {
			setNotice(
				error instanceof ApiError && error.code === "rate_limited"
					? t("signIn.errors.rateLimited", {
							when: waitText(Number(error.data.retryAfter ?? 3600), context.locale),
						})
					: t("tutor.humanFailed"),
			);
		}
	}

	return (
		<aside aria-label={t("tutor.title")} className="flex min-h-0 flex-col gap-3 p-4">
			<div className="flex items-start gap-2.5">
				<span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-link">
					<Sparkle className="size-4" aria-hidden="true" />
				</span>
				<span className="flex min-w-0 flex-col">
					<span className="font-semibold">{t("tutor.title")}</span>
					<span className="text-xs leading-snug text-muted-foreground">
						{t("tutor.sub")}
					</span>
				</span>
			</div>
			{context.chapterTitle ? (
				<span className="self-start rounded-full bg-zinc-100 px-2.5 py-1 text-xs text-zinc-600">
					{t("lesson.watching")}: {context.chapterTitle}
				</span>
			) : null}

			{widgetId ? (
				<>
					<p className="m-0 rounded-[12px_12px_12px_4px] bg-zinc-100 px-3 py-2.5 text-[13px] leading-normal rtl:rounded-[12px_12px_4px_12px]">
						{t("tutor.greet")}
					</p>
					{questions.length ? (
						<div className="flex flex-col gap-1.5">
							<span className="text-xs font-medium text-muted-foreground">
								{t("tutor.asked")}
							</span>
							{questions.map((q) => (
								<button
									key={q}
									type="button"
									onClick={() => void ask(q)}
									className="rounded-lg border px-3 py-2 text-start text-[13px] leading-snug hover:bg-zinc-50"
								>
									{q}
								</button>
							))}
						</div>
					) : null}
					<span className="flex-1" />
					{notice ? (
						<p role="status" className="m-0 text-xs text-muted-foreground">
							{notice}
						</p>
					) : null}
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void ask(draft);
						}}
						className="flex flex-col gap-2"
					>
						<label htmlFor="tutor-q" className="sr-only">
							{t("tutor.placeholder")}
						</label>
						<div className="flex items-end gap-1.5 rounded-[10px] border bg-white p-1 ps-3 focus-within:border-zinc-900">
							{/* Grows with the question (and a long placeholder) instead of cutting it off.
							    Enter sends; Shift+Enter starts a new line. */}
							<textarea
								id="tutor-q"
								rows={1}
								value={draft}
								onChange={(e) => setDraft(e.target.value)}
								onKeyDown={(e) => {
									if (
										e.key === "Enter" &&
										!e.shiftKey &&
										!e.nativeEvent.isComposing
									) {
										e.preventDefault();
										void ask(draft);
									}
								}}
								placeholder={t("tutor.placeholder")}
								className="field-sizing-content max-h-28 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[13px] leading-5 outline-none"
							/>
							<button
								type="submit"
								aria-label={t("tutor.send")}
								className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white disabled:opacity-40"
								disabled={!draft.trim()}
							>
								<Send className="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
							</button>
						</div>
						<button
							type="button"
							onClick={() => void handoff()}
							className="flex items-center gap-1.5 self-start text-xs font-medium text-zinc-600 hover:text-zinc-900"
						>
							<UserRound className="size-3.5" aria-hidden="true" />
							{t("tutor.human")}
						</button>
					</form>
				</>
			) : (
				<p className="m-0 text-[13px] text-muted-foreground">{t("tutor.notSetUp")}</p>
			)}
		</aside>
	);
}
