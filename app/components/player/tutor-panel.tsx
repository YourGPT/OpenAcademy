import { Loader2, Sparkle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import { api } from "@/lib/api";
import { useRootData, useT } from "@/lib/i18n";
import type { TutorPage, TutorVideo } from "@/lib/tutor-actions";
import { type ChatStatus, useTutorChat } from "@/lib/tutor-chat";
import { useTutorCourses } from "@/lib/tutor-courses";

export interface TutorContext extends TutorVideo {
	lessonId: string;
	chapterId: string | null;
	locale: string;
}

/**
 * On wide screens the panel fills the window under the site header and stays there as the page
 * scrolls. The header's height depends on the template and the announcement, so it's measured.
 */
function useHeaderSize() {
	const ref = useRef<HTMLElement>(null);
	useEffect(() => {
		const header = document.querySelector<HTMLElement>("[data-site-header]");
		if (!header) return;
		const measure = () => {
			const height = `${header.offsetHeight}px`;
			const sticky = getComputedStyle(header).position === "sticky";
			ref.current?.style.setProperty("--header-height", height);
			ref.current?.style.setProperty("--under-header", sticky ? height : "0px");
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(header);
		return () => observer.disconnect();
	}, []);
	return ref;
}

/** What shows where the chat will be, until it's there. */
export function TutorStatus({ status }: { status: ChatStatus }) {
	const t = useT();
	if (status === "ready") return null;
	return (
		<div
			role="status"
			className="absolute inset-0 flex items-center justify-center gap-2 p-6 text-center text-[13px] text-muted-foreground"
		>
			{status === "loading" ? (
				<Loader2 className="size-4 animate-spin" aria-hidden="true" />
			) : null}
			{t(status === "loading" ? "tutor.loading" : "tutor.failed")}
		</div>
	);
}

/**
 * The tutor beside the video: the admin's YourGPT chatbot, filling the panel under its own title
 * bar. The academy tells it the lesson, chapter and time (lib/tutor-chat.ts), and answers its actions
 * (lib/tutor-actions.ts) with the open video. Learners sign in to chat, so the chat loads
 * only for them; everyone else gets a sign-in button.
 */
export function TutorPanel({
	widgetId,
	sendContext,
	context,
	getTime,
	onSeek,
}: {
	widgetId: string | null;
	sendContext: boolean;
	context: TutorContext;
	/** Where the video is now. The context's own time is a moment behind after a jump. */
	getTime: () => number;
	/** Plays the video from a moment. False when it can't play here. */
	onSeek: (seconds: number) => boolean;
}) {
	const t = useT();
	const { user } = useRootData();
	const { openSignIn } = useSignIn();
	const slot = useRef<HTMLDivElement>(null);
	const panel = useHeaderSize();
	const contextRef = useRef(context);
	contextRef.current = context;
	const player = useRef({ getTime, onSeek });
	player.current = { getTime, onSeek };
	const courses = useTutorCourses();
	const lesson = useMemo<TutorPage>(
		() => ({
			courses,
			video: () => ({
				...contextRef.current,
				timeSec: player.current.getTime(),
				lessons: contextRef.current.lessons.map((l) => ({
					...l,
					url: new URL(l.url, window.location.href).href,
				})),
			}),
			seek: (s) => player.current.onSeek(s),
		}),
		[courses],
	);

	/** Keeps what the learner asked for the admin's "Asked by learners". */
	const onLearnerMessage = useCallback((question: string) => {
		const c = contextRef.current;
		void api("/tutor/questions", {
			body: {
				lessonId: c.lessonId,
				chapterId: c.chapterId,
				atSec: c.timeSec,
				locale: c.locale,
				question,
			},
		}).catch(() => {});
	}, []);
	const live = Boolean(widgetId && user);
	const status = useTutorChat({
		widgetId: live ? widgetId : null,
		slot,
		onLearnerMessage,
		open: lesson,
		place: `${context.lessonId}:${context.chapterId}:${context.locale}`,
		sendContext,
	});

	return (
		<aside
			ref={panel}
			aria-label={t("tutor.title")}
			className="flex flex-col lg:sticky lg:top-[var(--under-header,0px)] lg:h-[calc(100svh-var(--header-height,4rem))] lg:min-h-[480px]"
		>
			{live ? null : (
				<div className="flex items-center gap-2.5 px-4 pt-4">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-link">
						<Sparkle className="size-4" aria-hidden="true" />
					</span>
					<span className="flex min-w-0 flex-col">
						<span className="font-semibold">{t("tutor.title")}</span>
						<span className="text-xs leading-snug text-muted-foreground">
							{t("tutor.sub")}
						</span>
					</span>
				</div>
			)}
			{!widgetId ? (
				<p className="m-0 p-4 text-[13px] text-muted-foreground">{t("tutor.notSetUp")}</p>
			) : null}
			{widgetId && !user ? (
				<p className="m-4 mb-0 rounded-[12px_12px_12px_4px] bg-zinc-100 px-3 py-2.5 text-[13px] leading-normal rtl:rounded-[12px_12px_4px_12px]">
					{t("tutor.greet")}
				</p>
			) : null}
			{widgetId && !user ? (
				<button
					type="button"
					onClick={() => openSignIn("tutor")}
					className="m-4 flex h-10 items-center justify-center rounded-[var(--button-radius)] bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
				>
					{t("tutor.signIn")}
				</button>
			) : null}

			{live ? (
				<div className="relative h-[80svh] min-h-[480px] max-lg:border-t lg:h-auto lg:min-h-0 lg:flex-1">
					<TutorStatus status={status} />
					{/* The chatbot's own chat goes in here. */}
					<div ref={slot} className="absolute inset-0 isolate overflow-hidden" />
				</div>
			) : null}
		</aside>
	);
}
