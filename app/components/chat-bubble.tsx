import { MessageCircle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import { useIsPhone } from "@/hooks/use-media-query";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import type { TutorPage } from "@/lib/tutor-actions";
import { useTutorChat } from "@/lib/tutor-chat";
import { useTutorCourses } from "@/lib/tutor-courses";
import { cn } from "@/lib/utils";
import { TutorStatus } from "./player/tutor-panel";

/**
 * The tutor on the pages without a video: a bubble in the corner that opens the same chat as the
 * lesson page's panel, so a conversation goes on from one to the other. The chatbot loads when the
 * bubble is first opened. As beside a video, learners sign in to chat.
 */
export function ChatBubble() {
	const t = useT();
	const { site, preview } = useRootData();
	const [open, setOpen] = useState(false);
	/** Stays drawn once opened, so closing it keeps the chat where it was. */
	const [used, setUsed] = useState(false);
	const button = useRef<HTMLButtonElement>(null);
	const close = useCallback(() => {
		setOpen(false);
		button.current?.focus();
	}, []);

	useEffect(() => {
		if (!open) return;
		// A dialog over the chat, such as search or sign-in, closes first.
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented) close();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, close]);

	// On phones the chat covers the page, so make way for the one a link in it opened.
	const isPhone = useIsPhone();
	const { pathname } = useLocation();
	// biome-ignore lint/correctness/useExhaustiveDependencies: only when the page changes
	useEffect(() => {
		if (isPhone) setOpen(false);
	}, [pathname]);

	const { widgetId } = site.tutor;
	if (!widgetId || preview) return null;
	return (
		<div className="site-chat print:hidden">
			{used ? <ChatPopup widgetId={widgetId} open={open} onClose={close} /> : null}
			<button
				ref={button}
				type="button"
				aria-expanded={open}
				aria-label={t(open ? "tutor.close" : "tutor.open")}
				onClick={() => {
					setUsed(true);
					setOpen(!open);
				}}
				className={cn(
					"fixed end-5 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-40 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:hover:scale-100",
					open && "max-sm:hidden",
				)}
			>
				{open ? (
					<X className="size-6" aria-hidden="true" />
				) : (
					<MessageCircle className="size-6" aria-hidden="true" />
				)}
			</button>
		</div>
	);
}

function ChatPopup({
	widgetId,
	open,
	onClose,
}: {
	widgetId: string;
	open: boolean;
	onClose: () => void;
}) {
	const t = useT();
	const locale = useLocale();
	const { user, site } = useRootData();
	const { openSignIn } = useSignIn();
	const { pathname } = useLocation();
	const slot = useRef<HTMLDivElement>(null);

	const courses = useTutorCourses();
	const email = user?.email;
	const page = useMemo<TutorPage>(
		() => ({
			courses,
			content: () => {
				const main = document.querySelector("main") ?? document.body;
				/** Only what the learner can see, line by line, without their own address. */
				const textOf = (el: HTMLElement) =>
					// biome-ignore lint/performance/useDomNodeTextContent: textContent has the hidden text too
					(email ? el.innerText.replaceAll(email, "") : el.innerText).replace(
						/\n{2,}/g,
						"\n",
					);
				return {
					title: document.title,
					url: window.location.href,
					text: textOf(main),
					links: [...main.querySelectorAll<HTMLAnchorElement>("a[href]")]
						.filter((a) => a.getClientRects().length)
						.map((a) => ({ text: textOf(a), url: a.href })),
				};
			},
		}),
		[courses, email],
	);

	/** Keeps what the learner asked for the admin's "Asked by learners". */
	const onLearnerMessage = useCallback(
		(question: string) => {
			void api("/tutor/questions", { body: { locale, question } }).catch(() => {});
		},
		[locale],
	);
	const live = Boolean(user);
	const status = useTutorChat({
		widgetId: live ? widgetId : null,
		slot,
		onLearnerMessage,
		open: page,
		place: pathname,
		sendContext: site.tutor.sendContext,
	});

	return (
		<div
			role="dialog"
			aria-label={t("tutor.title")}
			className={cn(
				"fixed z-40 flex flex-col overflow-hidden overscroll-contain border bg-background shadow-2xl sm:end-5 sm:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] sm:w-[400px] sm:rounded-xl",
				// On phones the chat takes the whole screen, and the sign-in prompt a card.
				live
					? "max-sm:inset-0 max-sm:border-0 sm:h-[min(640px,calc(100svh-7rem))]"
					: "max-sm:inset-x-4 max-sm:bottom-[calc(1.25rem+env(safe-area-inset-bottom))] max-sm:rounded-xl",
				!open && "hidden",
			)}
		>
			<div
				className={cn(
					"flex shrink-0 items-center justify-between gap-3 ps-4 pe-2 pt-2",
					// Wider screens close it with the bubble, and the chat has its own title.
					live ? "border-b pb-2 sm:hidden" : "sm:pt-4",
				)}
			>
				<span className="font-semibold">{t("tutor.title")}</span>
				<button
					type="button"
					aria-label={t("tutor.close")}
					onClick={onClose}
					className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted sm:hidden"
				>
					<X className="size-5" aria-hidden="true" />
				</button>
			</div>
			{live ? (
				<div className="relative min-h-0 flex-1">
					<TutorStatus status={status} />
					{/* The chatbot's own chat goes in here. */}
					<div ref={slot} className="absolute inset-0 isolate overflow-hidden" />
				</div>
			) : (
				<>
					<p className="m-4 mb-0 rounded-[12px_12px_12px_4px] bg-zinc-100 px-3 py-2.5 text-[13px] leading-normal rtl:rounded-[12px_12px_4px_12px]">
						{t("tutor.greetSite")}
					</p>
					<button
						type="button"
						onClick={() => openSignIn("tutor")}
						className="m-4 flex h-10 items-center justify-center rounded-[var(--button-radius)] bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
					>
						{t("tutor.signIn")}
					</button>
				</>
			)}
		</div>
	);
}
