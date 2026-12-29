import { isLocale, type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { signMediaUrl } from "@server/lib/media";
import { can } from "@server/lib/permissions";
import { getSettings } from "@server/lib/settings";
import { guestUserId } from "@server/lib/visitor";
import { watchGate } from "@server/services/access";
import { getCourse, getLesson, lessonProgress, resolveLanguages } from "@server/services/catalog";
import { lessonStreamUrl } from "@server/services/video-delivery";
import { ArrowLeft, ArrowRight, Check, CircleDashed, Info, Lock, PlayCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { data, Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { LinkedText } from "@/components/linked-text";
import { TutorPanel } from "@/components/player/tutor-panel";
import {
	chapterAt,
	formatTime,
	type PlayerHandle,
	VideoPlayer,
} from "@/components/player/video-player";
import { useSignIn } from "@/components/sign-in/sign-in-provider";
import { SiteHeader } from "@/components/site-header";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { courseNotHere } from "@/lib/moved-course";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/lesson";

export const handle = { footer: false };

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { env, db, session, site } = ctx;
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	if (!site.locales.includes(locale)) throw data(null, { status: 404 });
	const offered = new Set<string>(site.locales);
	const staff = can(session?.user.role, "admin.access");
	const detail = await getCourse(db, { slug: params.courseSlug }, locale);
	if (!detail || (detail.course.visibility === "hidden" && !staff)) {
		const lessonPath = `/${encodeURIComponent(params.lessonSlug)}`;
		throw await courseNotHere(ctx, request, params.courseSlug, locale, lessonPath);
	}
	const summary = detail.lessons.find((l) => l.slug === params.lessonSlug);
	if (!summary || (summary.status !== "published" && !staff)) throw data(null, { status: 404 });

	const [settings, gate] = await Promise.all([
		getSettings(db, ["languages.fallback", "tutor"]),
		watchGate(db, session?.user ?? null),
	]);
	const lesson = await getLesson(db, summary.id, locale);
	if (!lesson?.lesson.videoKey) throw data(null, { status: 404 });
	// The MP4 always contains its original audio. Only enabled tracks can be
	// chosen, used as caption fallbacks or sent to the learner's browser.
	const resolved = resolveLanguages(
		{
			originalLocale: summary.originalLocale,
			languages: {
				audio: summary.languages.audio.filter((code) => offered.has(code)),
				captions: summary.languages.captions.filter((code) => offered.has(code)),
			},
		},
		locale,
		settings["languages.fallback"],
	);

	// Lessons a learner can see in this language.
	const visible = detail.lessons.filter(
		(l) =>
			(l.status === "published" || (staff && l.id === summary.id)) &&
			!resolveLanguages(l, locale, settings["languages.fallback"]).hidden,
	);
	const index = visible.findIndex((l) => l.id === summary.id);
	// Signed in, or watching from a personal pre-call link (a guest cookie).
	const viewerId = session?.user.id ?? (await guestUserId(env, db, request));
	const progressMap = viewerId
		? await lessonProgress(
				db,
				viewerId,
				visible.map((l) => l.id),
			)
		: new Map();
	const mine = progressMap.get(summary.id);
	const tValue = new URL(request.url).searchParams.get("t");
	const startParam =
		tValue !== null && Number.isFinite(Number(tValue)) && Number(tValue) >= 0
			? Number(tValue)
			: null;

	const sign = (key: string | null) => (key ? signMediaUrl(env, db, key) : Promise.resolve(null));
	const entries = async (map: Record<string, string>) =>
		Object.fromEntries(
			await Promise.all(
				Object.entries(map)
					.filter(([code]) => offered.has(code))
					.map(async ([k, v]) => [k, (await sign(v))!] as const),
			),
		);
	const [videoUrl, posterUrl, storyboardUrl, audioUrls, captionUrls, chapterImages] =
		await Promise.all([
			sign(lesson.lesson.videoKey),
			sign(lesson.lesson.posterKey),
			sign(lesson.lesson.storyboardKey),
			entries(lesson.audio),
			entries(lesson.captions),
			Promise.all(lesson.chapters.map((c) => sign(c.imageKey))),
		]);

	const origin = siteOrigin(env, request);
	// With Stream chosen and this video ready there, adaptive HLS; the R2 MP4 stays the fallback.
	const hlsUrl = gate ? null : await lessonStreamUrl(env, db, lesson.lesson);
	return {
		canSave: !!viewerId,
		locale,
		gate,
		preview: summary.status !== "published",
		course: {
			slug: detail.course.slug,
			title: detail.title,
			id: detail.course.id,
			visibility: detail.course.visibility,
		},
		lesson: {
			id: summary.id,
			slug: summary.slug,
			title: lesson.title,
			description: lesson.description,
			durationSec: lesson.lesson.durationSec,
			originalLocale: lesson.lesson.originalLocale,
			publishedAt: lesson.lesson.publishedAt?.toISOString() ?? null,
		},
		media: gate
			? null
			: { videoUrl: videoUrl!, hlsUrl, posterUrl, storyboardUrl, audioUrls, captionUrls },
		posterUrl,
		chapters: lesson.chapters.map((c, i) => ({
			id: c.id,
			startSec: c.startSec,
			title: c.title,
			imageUrl: gate ? null : chapterImages[i],
		})),
		// The transcript is the lesson in words, so it's held back like the video.
		transcripts: gate
			? {}
			: Object.fromEntries(
					Object.entries(lesson.transcripts).filter(([code]) => offered.has(code)),
				),
		resolved,
		// ?t=40 starts at 0:40 (rewatch links after the exam); otherwise resume where they left off.
		position: startParam ?? (mine && !mine.completedAt ? mine.positionSec : 0),
		lessons: visible.map((l) => {
			const p = progressMap.get(l.id);
			return {
				id: l.id,
				slug: l.slug,
				title: l.title,
				durationSec: l.durationSec,
				done: Boolean(p?.completedAt),
				started: Boolean(p) && !p?.completedAt,
				lang:
					l.originalLocale === locale || l.languages.audio.includes(locale)
						? "audio"
						: l.languages.captions.includes(locale)
							? "captions"
							: "none",
			};
		}),
		index,
		tutor: {
			widgetId: settings.tutor.widgetId,
			sendContext: settings.tutor.sendContext,
		},
		url: `${origin}${localizedPath(`/courses/${detail.course.slug}/${summary.slug}`, locale, site.defaultLocale)}`,
		origin,
	};
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	if (!d) return [];
	const description = d.lesson.description ?? `${d.course.title}: ${d.lesson.title}`;
	const iso = (s: number | null) =>
		s ? `PT${Math.floor(s / 60)}M${Math.round(s % 60)}S` : undefined;
	return [
		{ title: `${d.lesson.title} · ${d.course.title}` },
		{ name: "description", content: description },
		{ property: "og:title", content: d.lesson.title },
		{ property: "og:description", content: description },
		{ property: "og:type", content: "video.other" },
		{ property: "og:url", content: d.url },
		...(d.posterUrl ? [{ property: "og:image", content: `${d.origin}${d.posterUrl}` }] : []),
		...(d.preview || d.course.visibility !== "public"
			? [{ name: "robots", content: "noindex" }]
			: []),
		{
			"script:ld+json": {
				"@context": "https://schema.org",
				"@type": "VideoObject",
				name: d.lesson.title,
				description,
				thumbnailUrl: d.posterUrl ? [`${d.origin}${d.posterUrl}`] : undefined,
				uploadDate: d.lesson.publishedAt ?? undefined,
				duration: iso(d.lesson.durationSec),
				inLanguage: d.lesson.originalLocale,
				isPartOf: { "@type": "Course", name: d.course.title },
			},
		},
	];
}

export default function LessonPage({ loaderData }: Route.ComponentProps) {
	// Reset track choices on lesson changes and when a language is switched off.
	const { site } = useRootData();
	return <Lesson key={`${loaderData.lesson.id}:${site.locales.join(",")}`} d={loaderData} />;
}

/** How long a paused player waits before it sends seconds that weren't counted yet. */
const RETRY_MS = 5_000;

function Lesson({ d }: { d: Route.ComponentProps["loaderData"] }) {
	const t = useT();
	const locale = useLocale();
	const navigate = useNavigate();
	const { site, user } = useRootData();
	const { openSignIn } = useSignIn();
	const playerRef = useRef<PlayerHandle>(null);
	const [audio, setAudio] = useState(d.resolved.audio);
	const [captions, setCaptions] = useState<string | null>(d.resolved.captions);
	const [time, setTime] = useState(d.position);
	const [tab, setTab] = useState<"chapters" | "transcript">(
		d.chapters.length || d.gate ? "chapters" : "transcript",
	);
	const playing = useRef(false);
	const lastTime = useRef(d.position);
	/** Seconds played that the academy hasn't counted yet. */
	const unsaved = useRef(0);
	/** The save on its way, with its seconds. One at a time, so they're counted in order. */
	const sending = useRef<{ seconds: number; stop: AbortController } | null>(null);
	const saveAgain = useRef(false);
	const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
	const started = useRef(false);
	const savedAt = useRef(Date.now());
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);

	useEffect(() => {
		setAudio(d.resolved.audio);
		setCaptions(d.resolved.captions);
		setTime(d.position);
		lastTime.current = d.position;
	}, [d.resolved.audio, d.resolved.captions, d.position]);

	const languages = Object.fromEntries(
		site.locales.map((code) => [code, { code, name: localeName(code), dir: localeDir(code) }]),
	);

	const save = useCallback(
		(leaving = false) => {
			if (!d.canSave || !d.media) return;
			clearTimeout(retry.current);
			if (sending.current) {
				if (!leaving) {
					saveAgain.current = true;
					return;
				}
				// It may never arrive, so its seconds go with the last one. The server doesn't count
				// more time than has passed, so they can't count twice.
				unsaved.current += sending.current.seconds;
				sending.current.stop.abort();
				sending.current = null;
			}
			saveAgain.current = false;
			const seconds = Math.round(unsaved.current * 10) / 10;
			const body = JSON.stringify({
				lessonId: d.lesson.id,
				positionSec: Math.round(lastTime.current * 10) / 10,
				watchedSec: seconds,
				locale: audio === d.lesson.originalLocale && captions ? captions : audio,
			});
			unsaved.current = Math.max(0, unsaved.current - seconds);
			savedAt.current = Date.now();
			if (
				leaving &&
				navigator.sendBeacon?.(
					"/api/progress",
					new Blob([body], { type: "application/json" }),
				)
			)
				return;
			const sent = { seconds, stop: new AbortController() };
			sending.current = sent;
			void fetch("/api/progress", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body,
				signal: sent.stop.signal,
			})
				.then(async (res) => {
					if (res.ok) return ((await res.json()) as { counted: number }).counted;
					// Signed out, or the lesson was taken down: sending it again won't help.
					return [401, 403, 404].includes(res.status) ? seconds : 0;
				})
				.catch(() => 0)
				.then((counted) => {
					if (sending.current !== sent) return;
					sending.current = null;
					unsaved.current += Math.max(0, seconds - counted);
					if (saveAgain.current) save();
					// While it plays, the next save takes the rest. Paused or at the end, this does.
					else if (!playing.current && unsaved.current >= 0.1)
						retry.current = setTimeout(save, RETRY_MS);
				});
		},
		[d.canSave, d.media, d.lesson.id, d.lesson.originalLocale, audio, captions],
	);

	useEffect(() => {
		const leave = () => {
			if (unsaved.current > 0 || sending.current) save(true);
		};
		const hide = () => {
			if (document.visibilityState === "hidden") leave();
		};
		document.addEventListener("visibilitychange", hide);
		window.addEventListener("pagehide", leave);
		return () => {
			document.removeEventListener("visibilitychange", hide);
			window.removeEventListener("pagehide", leave);
			leave();
			clearTimeout(retry.current);
		};
	}, [save]);

	// Once per lesson: say where playback picks up. Deferred so the page's toaster is listening.
	const resumeNoticeFor = useRef<string | null>(null);
	const resumedText = t("lesson.resumed", { time: formatTime(d.position) });
	const startOverText = t("lesson.startOver");
	useEffect(() => {
		if (d.position <= 3 || !d.media || resumeNoticeFor.current === d.lesson.id) return;
		const timer = setTimeout(() => {
			resumeNoticeFor.current = d.lesson.id;
			toast(resumedText, {
				action: { label: startOverText, onClick: () => playerRef.current?.seek(0, true) },
			});
		}, 250);
		return () => clearTimeout(timer);
	}, [d.lesson.id, d.position, d.media, resumedText, startOverText]);

	function onTime(seconds: number) {
		const delta = seconds - lastTime.current;
		if (playing.current && delta > 0 && delta < 2) unsaved.current += delta;
		lastTime.current = seconds;
		setTime(seconds);
		if (playing.current && Date.now() - savedAt.current > 10_000) save();
	}

	const current = chapterAt(d.chapters, time);
	const transcript =
		(captions && d.transcripts[captions]) || d.transcripts[d.lesson.originalLocale] || [];
	const transcriptLang = captions && d.transcripts[captions] ? captions : d.lesson.originalLocale;
	const prev = d.lessons[d.index - 1];
	const next = d.lessons[d.index + 1];
	const done = d.lessons.filter((l) => l.done).length;
	const L = localeName(locale);
	const O = localeName((d.lesson.originalLocale as Locale) ?? "en");

	function goNext() {
		if (!next) return;
		const href = path(`/courses/${d.course.slug}/${next.slug}`);
		navigate(href);
		if (!user) openSignIn("video");
	}

	return (
		<>
			<SiteHeader wide />
			{/* Phones: video, lessons, tutor. Laptops: the tutor beside the video, lessons under it.
			    Wide screens: lessons, video, tutor in three columns. */}
			<div className="mx-auto grid max-w-[1600px] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[260px_minmax(0,1fr)_360px] 2xl:grid-cols-[260px_minmax(0,1fr)_400px]">
				<nav
					aria-label={d.course.title}
					className="order-2 border-e px-3 py-4 lg:order-none lg:col-start-1 lg:row-start-2 lg:border-e-0 lg:border-t xl:col-start-auto xl:row-start-auto xl:min-h-[calc(100svh-4rem)] xl:border-t-0 xl:border-e"
				>
					<Link
						to={path(`/courses/${d.course.slug}`)}
						className="block px-2 pb-1 text-[13px] font-semibold text-foreground no-underline"
					>
						{d.course.title}
					</Link>
					<span className="block px-2 pb-3 text-xs text-muted-foreground">
						{t("lesson.progress", { done, total: d.lessons.length })}
					</span>
					<ol className="m-0 flex list-none flex-col gap-0.5 p-0">
						{d.lessons.map((l, i) => {
							const isCurrent = l.id === d.lesson.id;
							return (
								<li key={l.id}>
									<Link
										to={path(`/courses/${d.course.slug}/${l.slug}`)}
										aria-current={isCurrent ? "page" : undefined}
										className={cn(
											"flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] text-foreground no-underline",
											isCurrent
												? "bg-zinc-100 font-semibold"
												: "hover:bg-zinc-50",
										)}
									>
										<span
											className={cn(
												"flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold",
												l.done
													? "border-success-line bg-success-soft text-success"
													: isCurrent
														? "border-zinc-900 bg-zinc-900 text-zinc-50"
														: "border-zinc-300 text-zinc-600",
											)}
										>
											{l.done ? (
												<Check className="size-3" aria-hidden="true" />
											) : (
												i + 1
											)}
										</span>
										<span className="min-w-0 flex-1 leading-snug">
											{l.title}
										</span>
										<span
											title={t(
												l.lang === "audio"
													? "lesson.legendAudio"
													: l.lang === "captions"
														? "lesson.legendCaps"
														: "lesson.legendNone",
											)}
											className={cn(
												"rounded px-1 font-mono text-[10px] uppercase",
												l.lang === "audio"
													? "bg-zinc-900 text-zinc-50"
													: l.lang === "captions"
														? "border border-zinc-300 text-zinc-600"
														: "text-zinc-300 line-through",
											)}
										>
											{locale}
										</span>
									</Link>
								</li>
							);
						})}
					</ol>
					<div className="mt-4 flex flex-col gap-1.5 px-2 text-[11px] text-muted-foreground">
						<span className="flex items-center gap-1.5">
							<span className="rounded bg-zinc-900 px-1 font-mono uppercase text-zinc-50">
								{locale}
							</span>
							{t("lesson.legendAudio")}
						</span>
						<span className="flex items-center gap-1.5">
							<span className="rounded border border-zinc-300 px-1 font-mono uppercase">
								{locale}
							</span>
							{t("lesson.legendCaps")}
						</span>
					</div>
				</nav>

				<main className="order-1 flex min-w-0 flex-col gap-4 px-6 py-5 max-sm:px-3 lg:order-none lg:col-start-1 lg:row-start-1 xl:col-start-auto xl:row-start-auto">
					{d.preview ? (
						<p className="m-0 flex items-center gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-[13px] text-warning-ink">
							<Info className="size-4" aria-hidden="true" />
							{t("lesson.preview")}
						</p>
					) : null}
					{d.media ? (
						<VideoPlayer
							key={d.lesson.id}
							ref={playerRef}
							{...d.media}
							durationSec={d.lesson.durationSec}
							chapters={d.chapters}
							languages={languages}
							originalLocale={d.lesson.originalLocale}
							audio={audio}
							captions={captions}
							onAudioChange={setAudio}
							onCaptionsChange={setCaptions}
							startAt={d.position}
							onTime={onTime}
							onPlayState={(p) => {
								playing.current = p;
								// The first one says when watching started: time counts from there.
								if (p ? !started.current : unsaved.current > 0) save();
								if (p) started.current = true;
							}}
							onEnded={() => save()}
							labels={{
								play: t("lesson.play"),
								pause: t("lesson.pause"),
								mute: t("lesson.mute"),
								unmute: t("lesson.unmute"),
								fullscreen: t("lesson.fullscreen"),
								audio: t("lesson.audio"),
								audioFor: t("lesson.audioFor"),
								captions: t("lesson.captions"),
								off: t("lesson.off"),
								original: t("lesson.original"),
								seek: t("lesson.seek"),
							}}
						/>
					) : (
						<div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-xl bg-zinc-900 p-6 text-center text-zinc-50">
							<Lock className="size-6" aria-hidden="true" />
							<span className="text-lg font-semibold">
								{t(
									d.gate === "not-invited"
										? "lesson.inviteRequired"
										: "lesson.signInRequired",
								)}
							</span>
							<span className="max-w-sm text-sm text-zinc-300">
								{d.gate === "not-invited"
									? t("lesson.inviteRequiredSub", { email: user?.email ?? "" })
									: t("lesson.signInRequiredSub")}
							</span>
							{d.gate === "sign-in" ? (
								<button
									type="button"
									onClick={() => openSignIn("video")}
									className="h-10 rounded-lg bg-white px-4 font-medium text-zinc-950"
								>
									{t("common.signIn")}
								</button>
							) : null}
						</div>
					)}

					{d.resolved.fallback !== "none" &&
					audio === d.lesson.originalLocale &&
					locale !== d.lesson.originalLocale ? (
						<div
							role="status"
							className="flex gap-2.5 rounded-lg border border-info-line bg-info-soft px-3.5 py-2.5 text-[13px] text-info-ink"
						>
							<Info className="mt-px size-4 shrink-0 text-info" aria-hidden="true" />
							<span className="flex flex-col">
								<span className="font-semibold">{t("lesson.fbTitle", { O })}</span>
								{captions === locale
									? t("lesson.fbCaps", { L, O })
									: captions === d.lesson.originalLocale
										? t("lesson.fbNone", { L, O })
										: null}
							</span>
						</div>
					) : null}

					<div className="flex flex-col gap-1.5">
						<span className="text-[13px] text-muted-foreground">
							{t("lesson.meta", {
								n: d.index + 1,
								total: d.lessons.length,
								chapters: t("lesson.chapters", { count: d.chapters.length }),
								duration: formatTime(d.lesson.durationSec ?? 0),
							})}
						</span>
						<h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">
							{d.lesson.title}
						</h1>
						{d.lesson.description ? (
							<p className="m-0 whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-600 [overflow-wrap:anywhere]">
								<LinkedText text={d.lesson.description} />
							</p>
						) : null}
					</div>

					<div role="tablist" aria-label={d.lesson.title} className="flex gap-1 border-b">
						{(d.gate
							? (["chapters"] as const)
							: (["chapters", "transcript"] as const)
						).map((key) => (
							<button
								key={key}
								type="button"
								role="tab"
								id={`tab-${key}`}
								aria-controls={`panel-${key}`}
								aria-selected={tab === key}
								onClick={() => setTab(key)}
								className={cn(
									"-mb-px border-b-2 px-3 py-2 text-sm font-medium",
									tab === key
										? "border-zinc-900"
										: "border-transparent text-muted-foreground hover:text-foreground",
								)}
							>
								{t(
									key === "chapters"
										? "lesson.tabChapters"
										: "lesson.tabTranscript",
								)}
							</button>
						))}
					</div>
					<section
						id="panel-chapters"
						role="tabpanel"
						aria-labelledby="tab-chapters"
						hidden={tab !== "chapters"}
					>
						{d.chapters.length ? (
							<ol className="m-0 grid list-none grid-cols-1 gap-1 p-0 sm:grid-cols-2">
								{d.chapters.map((ch, i) => {
									const isCurrent = current?.id === ch.id;
									const end =
										d.chapters[i + 1]?.startSec ??
										d.lesson.durationSec ??
										Number.POSITIVE_INFINITY;
									const watched = time >= end;
									return (
										<li key={ch.id}>
											<button
												type="button"
												aria-current={isCurrent ? "true" : undefined}
												onClick={() =>
													playerRef.current?.seek(ch.startSec, true)
												}
												className={cn(
													"flex w-full items-center gap-3 rounded-lg p-2 text-start hover:bg-zinc-50",
													isCurrent && "bg-zinc-100",
												)}
											>
												{ch.imageUrl ? (
													<img
														src={ch.imageUrl}
														alt=""
														className="h-10 w-[72px] shrink-0 rounded object-cover"
													/>
												) : (
													<span className="flex h-10 w-[72px] shrink-0 items-center justify-center rounded bg-zinc-100 text-xs text-muted-foreground">
														{i + 1}
													</span>
												)}
												<span className="flex min-w-0 flex-1 flex-col">
													<span className="text-xs text-muted-foreground">
														{t("lesson.chapterN", { n: i + 1 })}
													</span>
													<span className="truncate text-[13px] font-medium">
														{ch.title}
													</span>
												</span>
												<span
													dir="ltr"
													className="font-mono text-xs text-muted-foreground"
												>
													{formatTime(ch.startSec)}
												</span>
												{watched ? (
													<Check
														className="size-3.5 text-success"
														aria-hidden="true"
													/>
												) : isCurrent ? (
													<PlayCircle
														className="size-3.5"
														aria-hidden="true"
													/>
												) : (
													<CircleDashed
														className="size-3.5 text-zinc-300"
														aria-hidden="true"
													/>
												)}
											</button>
										</li>
									);
								})}
							</ol>
						) : (
							<p className="m-0 text-sm text-muted-foreground">
								{t("lesson.noChapters")}
							</p>
						)}
					</section>
					<section
						id="panel-transcript"
						role="tabpanel"
						aria-labelledby="tab-transcript"
						hidden={tab !== "transcript"}
						lang={transcriptLang}
						dir={localeDir((transcriptLang as Locale) ?? "en")}
					>
						{transcript.length ? (
							<ol className="m-0 flex max-h-96 list-none flex-col gap-0.5 overflow-y-auto p-0">
								{transcript.map((line, i) => {
									const nextStart =
										transcript[i + 1]?.s ?? Number.POSITIVE_INFINITY;
									const active = time >= line.s && time < nextStart;
									return (
										<li key={line.s}>
											<button
												type="button"
												onClick={() =>
													playerRef.current?.seek(line.s, true)
												}
												className={cn(
													"flex w-full gap-3 rounded-md px-2 py-1.5 text-start text-[14px] leading-relaxed hover:bg-zinc-50",
													active && "bg-zinc-100",
												)}
											>
												<span
													dir="ltr"
													className="w-10 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground"
												>
													{formatTime(line.s)}
												</span>
												<span>{line.t}</span>
											</button>
										</li>
									);
								})}
							</ol>
						) : (
							<p className="m-0 text-sm text-muted-foreground">
								{t("lesson.noTranscript")}
							</p>
						)}
					</section>

					<div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
						{prev ? (
							<Link
								to={path(`/courses/${d.course.slug}/${prev.slug}`)}
								className="flex h-10 items-center gap-2 rounded-lg border px-3.5 text-sm font-medium text-foreground no-underline hover:bg-zinc-50"
							>
								<ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
								{t("lesson.prev")}
							</Link>
						) : (
							<span />
						)}
						{next ? (
							<button
								type="button"
								onClick={goNext}
								className="flex h-10 max-w-full items-center gap-2 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
							>
								<span className="truncate">
									{t("lesson.next")}: {next.title}
								</span>
								<ArrowRight
									className="size-4 shrink-0 rtl:rotate-180"
									aria-hidden="true"
								/>
							</button>
						) : (
							<span className="text-sm text-muted-foreground">
								{t("lesson.upToDate")}
							</span>
						)}
					</div>
				</main>

				<div className="order-3 border-s lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:min-h-[calc(100svh-4rem)] xl:col-start-auto xl:row-span-1 xl:row-start-auto">
					<TutorPanel
						widgetId={d.tutor.widgetId}
						sendContext={d.tutor.sendContext}
						context={{
							courseTitle: d.course.title,
							lessonId: d.lesson.id,
							lessonTitle: d.lesson.title,
							description: d.lesson.description,
							durationSec: d.lesson.durationSec,
							chapters: d.chapters,
							transcript,
							lessons: d.lessons.map((l) => ({
								title: l.title,
								url: path(`/courses/${d.course.slug}/${l.slug}`),
								watched: l.done,
								open: l.id === d.lesson.id,
							})),
							chapterId: current?.id ?? null,
							timeSec: time,
							locale,
						}}
						getTime={() => playerRef.current?.currentTime() ?? time}
						onSeek={(seconds) => {
							playerRef.current?.seek(seconds, true);
							return Boolean(playerRef.current);
						}}
					/>
				</div>
			</div>
		</>
	);
}
