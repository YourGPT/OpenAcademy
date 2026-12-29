import { LOCALES, type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { canReachCourse, inScope } from "@server/lib/course-access";
import { chapterTitleFromFile } from "@server/lib/folder";
import { signMediaUrl } from "@server/lib/media";
import { can } from "@server/lib/permissions";
import { formatClock, parseClock } from "@server/lib/vtt";
import { captionProgress } from "@server/services/captions";
import { getCourse, getLesson, listCourses } from "@server/services/catalog";
import { fileKey, getUpload, isRetired, lessonUpload, readDetails } from "@server/services/uploads";
import {
	ArrowDown,
	ArrowUp,
	CircleAlert,
	CircleCheck,
	Film,
	Folder,
	Loader2,
	Plus,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { data, Link, redirect, useNavigate } from "react-router";
import { toast } from "sonner";
import { buttonClass, PageTitle, Pill } from "@/components/admin/bits";
import { CaptionEditor, useCaptions } from "@/components/admin/caption-editor";
import { CoanimatorCard } from "@/components/admin/coanimator-card";
import { LeaveDialog, useLeaveGuard } from "@/components/admin/leave-guard";
import { PlayerBar, usePreviewPlayer, useSteadyUrl } from "@/components/admin/preview-player";
import { AdminHeader } from "@/components/admin/shell";
import {
	LanguagesCard,
	LanguageTabs,
	PictureMenu,
	useVideoFiles,
} from "@/components/admin/video-files";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { findChapterTimes } from "@/lib/chapter-times";
import { languageName } from "@/lib/coanimator-prompt";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/review";
import { Steps } from "./upload";

const PUBLISH_ERRORS: Record<string, string> = {
	captions_needed: "Add the captions first, or say that nobody speaks in this video.",
	chapter_after_end: "A chapter starts after the video ends. Check the start times.",
	upload_replaced:
		"This video was replaced or deleted in the meantime, so nothing was saved. Open it again from its course.",
	lesson_changed:
		"The video you're replacing changed in the meantime, so nothing was saved. Reload the page and try again.",
};

/** How long the links in a copied prompt work. */
const PROMPT_HOURS = 24;

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "videos.publish")) throw data(null, { status: 403 });
	const upload = await getUpload(db, params.uploadId);
	if (!upload || (upload.status !== "ready" && upload.status !== "published"))
		throw data(null, { status: 404 });
	const m = upload.manifest;
	if (upload.courseId && !canReachCourse(session?.user, upload.courseId))
		throw data(null, { status: 403 });
	// An old link to a video that was replaced opens the one the lesson has now.
	if (await isRetired(db, upload.id)) {
		const now = upload.lessonId ? await lessonUpload(db, upload.lessonId) : null;
		throw now ? redirect(`/admin/uploads/${now}`) : data(null, { status: 404 });
	}
	const courses = inScope(session?.user, await listCourses(db, "en"), (c) => c.id);
	const replaceId = new URL(request.url).searchParams.get("replace");
	const course = upload.courseId ? await getCourse(db, { id: upload.courseId }, "en") : null;
	// Without a video to replace, a lesson already made from this upload is edited in place.
	const lessonId = replaceId ?? upload.lessonId ?? m.replaces;
	const replacing = lessonId ? course?.lessons.find((l) => l.id === lessonId) : null;
	const previous = replacing ? await getLesson(db, replacing.id, upload.originalLocale) : null;
	const own = previous?.lesson.uploadId === upload.id;
	const details = own ? null : await readDetails(env, upload);

	const sign = (path: string | null, hours?: number) =>
		path ? signMediaUrl(env, db, fileKey(upload.id, path), hours) : null;
	const chapterThumbs = await Promise.all(
		m.chapters.map(async (p) => ({ file: p, url: await sign(p) })),
	);
	const captionUrls = Object.fromEntries(
		await Promise.all(
			Object.entries(m.captions).map(async ([l, p]) => [l, await sign(p)] as const),
		),
	);
	const audioUrls = Object.fromEntries(
		await Promise.all(
			Object.entries(m.audio).map(async ([l, p]) => [l, await sign(p)] as const),
		),
	);
	const duration = upload.durationSec ?? 0;
	// CoAnimator downloads the video and its captions from these, in the prompt the admin copies.
	// The address this page was opened at works, also when SITE_URL doesn't yet.
	const { origin } = new URL(request.url);
	const share = async (path: string) => `${origin}${await sign(path, PROMPT_HOURS)}`;
	const prompt = {
		videoUrl: m.video ? await share(m.video) : "",
		captions: Object.fromEntries(
			await Promise.all(
				Object.entries(m.captions).map(async ([l, p]) => [l, await share(p)] as const),
			),
		),
		audio: Object.fromEntries(
			await Promise.all(
				Object.entries(m.audio).map(async ([l, p]) => [l, await share(p)] as const),
			),
		),
		expiresAt: Date.now() + PROMPT_HOURS * 3_600_000,
		checkerUrl: `${origin}/tools/check-video-folder.mjs`,
		reviewUrl: `${origin}/admin/uploads/${upload.id}`,
	};

	// Start with the chapters in lesson.json, or those of the video being replaced, else one per
	// thumbnail, spread evenly until the browser finds them in the video.
	const known = details?.chapters.length
		? details.chapters.map((ch) => ({
				file: ch.image && m.chapters.includes(ch.image) ? ch.image : null,
				startSec: ch.startSec,
				titles: ch.titles,
			}))
		: previous?.chapters.map((ch, i) => ({
				id: ch.id,
				file: own
					? (m.chapters.find((file) => fileKey(upload.id, file) === ch.imageKey) ?? null)
					: (m.chapters[i] ?? null),
				startSec: ch.startSec,
				titles: ch.titles,
			}));
	const initialChapters = known?.length
		? known
		: (own ? [] : m.chapters).map((file, i) => ({
				file,
				startSec: i === 0 ? 0 : Math.round((duration / Math.max(1, m.chapters.length)) * i),
				titles: { [upload.originalLocale]: chapterTitleFromFile(file) } as Record<
					string,
					string
				>,
			}));

	// Texts in other languages: what the lesson has, and what lesson.json brings.
	const translations: Record<string, { title: string; description: string }> = {};
	const text = (locale: string) => {
		translations[locale] ??= { title: "", description: "" };
		return translations[locale];
	};
	for (const t of previous?.translations ?? [])
		if (t.title || t.description)
			Object.assign(text(t.locale), { title: t.title, description: t.description ?? "" });
	for (const [l, t] of Object.entries(details?.title ?? {})) text(l).title = t;
	for (const [l, t] of Object.entries(details?.description ?? {})) text(l).description = t;
	for (const ch of initialChapters) for (const l of Object.keys(ch.titles)) text(l);
	delete translations[upload.originalLocale];

	return {
		upload: {
			id: upload.id,
			folder: upload.folder,
			status: upload.status,
			originalLocale: upload.originalLocale,
			durationSec: duration,
		},
		manifest: m,
		courses: courses.map((c) => ({ id: c.id, title: c.title })),
		courseId: upload.courseId,
		courseTitle: course?.title ?? null,
		replace: replacing ? { id: replacing.id, title: replacing.title } : null,
		own,
		/** Learners can watch it now. */
		live: own && previous?.lesson.status === "published",
		/** Languages the video being replaced has files for, and this upload doesn't. */
		losing:
			previous && !own
				? LOCALES.filter(
						(l) =>
							l !== upload.originalLocale &&
							((previous.audio[l] && !m.audio[l]) ||
								(previous.captions[l] && !m.captions[l])),
					)
				: [],
		initial: {
			title:
				previous?.title ??
				details?.title[upload.originalLocale] ??
				(upload.folder ? chapterTitleFromFile(`${upload.folder}.x`) : "Untitled video"),
			description: previous?.description || details?.description[upload.originalLocale] || "",
			translations,
			chapters: initialChapters as ((typeof initialChapters)[number] & { id?: string })[],
			estimated: !own && !known?.length && m.chapters.length > 0,
		},
		captionProgress: captionProgress(m),
		prompt,
		enabledLocales: site.locales as string[],
		posterUrl: await sign(m.poster),
		storyboardUrl: await sign(m.storyboard),
		videoUrl: await sign(m.video),
		chapterThumbs,
		captionUrls,
		audioUrls,
		canEditLanguages: can(session?.user.role, "languages.edit"),
	};
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	return [{ title: `${d?.own ? "Edit" : "Review"} the video · Admin` }];
}

/** Tracks start hidden. The preview's is there to be read. */
function showTrack(track: HTMLTrackElement | null) {
	if (track) track.track.mode = "showing";
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const list = (codes: string[]) => new Intl.ListFormat("en").format(codes.map(languageName));

interface ChapterRow {
	key: string;
	/** Set for a chapter the lesson has already. */
	id: string | null;
	file: string | null;
	start: string;
	titles: Record<string, string>;
	/** Its start is only a guess: not found in the video, and not set by the admin. */
	estimated: boolean;
}

export default function Review({ loaderData: d }: Route.ComponentProps) {
	const navigate = useNavigate();
	const m = d.manifest;
	const original = d.upload.originalLocale;
	/** Title and description, per language. */
	const [texts, setTexts] = useState<Record<string, { title: string; description: string }>>({
		...d.initial.translations,
		[original]: { title: d.initial.title, description: d.initial.description ?? "" },
	});
	const title = texts[original].title;
	const languageCodes = [
		original,
		...LOCALES.filter((l) => l !== original && (texts[l] || m.audio[l] || m.captions[l])),
	];
	const [courseId, setCourseId] = useState(d.courseId ?? d.courses[0]?.id ?? "");
	const [position, setPosition] = useState<"first" | "last">("last");
	/** The language of everything on the page: its texts, its captions, and what the video plays. */
	const [lang, setLang] = useState(original);
	const [busy, setBusy] = useState(false);
	const videoRef = useRef<HTMLVideoElement>(null);
	const screenRef = useRef<HTMLDivElement>(null);
	const videoUrl = useSteadyUrl(d.videoUrl);
	const player = usePreviewPlayer(videoRef, d.audioUrls[lang] ?? null);
	// Not known when the browser that uploaded it couldn't read it.
	const durationSec = d.upload.durationSec || player.length;
	const captions = useCaptions({
		uploadId: d.upload.id,
		original,
		locale: lang,
		available: Object.keys(m.captions),
		initial: d.captionProgress,
	});
	const [noSpeech, setNoSpeech] = useState(m.noSpeech ?? false);
	const hasCaptions = Boolean(m.captions[original]) || (captions.written && !captions.making);
	const files = useVideoFiles(d.upload.id);
	const leaving = useRef(false);
	const [rows, setRows] = useState<ChapterRow[]>(
		d.initial.chapters.map((ch, i) => ({
			key: `${i}-${ch.file ?? "none"}`,
			id: ch.id ?? null,
			file: ch.file,
			start: formatClock(ch.startSec),
			titles: ch.titles,
			estimated: d.initial.estimated && i > 0,
		})),
	);
	const estimated = rows.some((r) => r.estimated);
	/** What only Save changes saves. A new upload is no lesson yet, whatever was typed. */
	const written = Object.entries(texts).filter(([, t]) => t.title.trim() || t.description.trim());
	const unsaved = JSON.stringify([written, rows]);
	const saved = useRef(unsaved);
	const blocker = useLeaveGuard(
		() =>
			!leaving.current &&
			(!d.own || captions.dirty.length > 0 || files.busy || saved.current !== unsaved),
	);
	const showCaptions = (code: string) => {
		setLang(code);
		document.getElementById("captions")?.scrollIntoView({ behavior: "smooth" });
	};
	/** Lists a language, also without a file or a title of its own. */
	const keepLanguage = (code: string) =>
		setTexts((all) => ({ ...all, [code]: all[code] ?? { title: "", description: "" } }));
	function addLanguage(code: string) {
		keepLanguage(code);
		setLang(code);
	}
	function playLanguage(code: string) {
		if (player.playing && lang === code) return player.toggle();
		setLang(code);
		player.play();
	}
	/** The server has removed it: take it off the page too, or saving would bring it back. */
	function forgetLanguage(code: string) {
		captions.forget(code);
		if (lang === code) setLang(original);
		const without = <T,>({ [code]: _gone, ...rest }: Record<string, T>) => rest;
		setTexts(without);
		setRows((prev) => prev.map((r) => ({ ...r, titles: without(r.titles) })));
	}
	const setText = (change: Partial<{ title: string; description: string }>) =>
		setTexts((all) => ({ ...all, [lang]: { ...all[lang], ...change } }));
	// Without known times, look for the chapter images in the video. Editing a chapter stops it.
	const [finding, setFinding] = useState(d.initial.estimated);
	const search = useRef<AbortController | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per upload; a refresh only brings new links to the same files
	useEffect(() => {
		if (!d.initial.estimated) return;
		const chapters = d.chapterThumbs.flatMap((c) =>
			c.url ? [{ file: c.file, url: c.url, title: chapterTitleFromFile(c.file) }] : [],
		);
		if (!d.videoUrl || chapters.length !== d.chapterThumbs.length) {
			setFinding(false);
			return;
		}
		const controller = new AbortController();
		search.current = controller;
		void findChapterTimes({
			videoUrl: d.videoUrl,
			captionsUrl: d.captionUrls[original] ?? null,
			chapters,
			signal: controller.signal,
		}).then((found) => {
			if (controller.signal.aborted) return;
			setFinding(false);
			if (!found) return;
			setRows((prev) =>
				found.flatMap(({ file, startSec }) => {
					const row = prev.find((r) => r.file === file);
					return row ? [{ ...row, start: formatClock(startSec), estimated: false }] : [];
				}),
			);
		});
		return () => controller.abort();
	}, [d.upload.id]);
	/** The admin's own changes to the chapters: they win over the search. */
	function editRows(change: (prev: ChapterRow[]) => ChapterRow[]) {
		search.current?.abort();
		setFinding(false);
		setRows(change);
	}
	const setFile = (key: string, file: string | null) =>
		setRows((prev) => prev.map((r) => (r.key === key ? { ...r, file } : r)));
	/** The chapter just added, to write its title at once. */
	const newChapter = useRef<string | null>(null);
	const thumb = (file: string | null) =>
		d.chapterThumbs.find((t) => t.file === file)?.url ?? null;

	const times = rows.map((r) => parseClock(r.start));
	const badTimes = times.some(
		(t) => t === null || (d.upload.durationSec > 0 && t >= d.upload.durationSec),
	);
	const missingTitles = rows.some((r) => !r.titles[original]?.trim());
	const offLanguages = languageCodes.filter(
		(l) => !d.enabledLocales.includes(l) && (l === original || m.audio[l] || m.captions[l]),
	);
	const audioWithoutCaptions = Object.keys(m.audio).filter((l) => !m.captions[l]);

	/** A new chapter where the video is, or in the longest stretch without one. */
	function addChapter() {
		const end = durationSec;
		const taken = times.map((t) => t ?? 0).sort((a, b) => a - b);
		// Before the end, also when the video has just finished.
		const last = end ? Math.max(0, Math.ceil(end) - 1) : Number.POSITIVE_INFINITY;
		let start = Math.min(last, Math.floor(videoRef.current?.currentTime ?? 0));
		if (taken.some((t) => Math.abs(t - start) < 1)) {
			const gaps = taken.map((t, i) => ({ t, long: (taken[i + 1] ?? end) - t }));
			const { t, long } = gaps.reduce((a, b) => (b.long > a.long ? b : a));
			start = Math.floor(t + Math.max(0, long) / 2);
		}
		const key = `new-${Date.now()}`;
		newChapter.current = key;
		editRows((prev) => {
			const at = prev.findIndex((r) => (parseClock(r.start) ?? 0) > start);
			const row: ChapterRow = {
				key,
				id: null,
				estimated: false,
				file: null,
				start: formatClock(start),
				titles: { [original]: "" },
			};
			return at < 0 ? [...prev, row] : prev.toSpliced(at, 0, row);
		});
	}

	function move(i: number, by: -1 | 1) {
		editRows((prev) => {
			const next = [...prev];
			const j = i + by;
			if (j < 0 || j >= next.length) return prev;
			[next[i], next[j]] = [next[j], next[i]];
			return next;
		});
	}

	async function publish(status: "published" | "review" | "same") {
		if (!title.trim()) {
			setLang(original);
			toast.error("Give the video a title.");
			return;
		}
		if (badTimes) {
			toast.error("Check the chapter start times, such as 1:40, before the video ends.");
			return;
		}
		if (!hasCaptions && !noSpeech) {
			toast.error("Add the captions first, or say that nobody speaks in this video.");
			return;
		}
		setBusy(true);
		if (captions.dirty.length && !(await captions.save())) {
			setBusy(false);
			return;
		}
		try {
			const { [original]: own, ...translations } = texts;
			const res = await api<{ lessonId: string }>(`/admin/uploads/${d.upload.id}/publish`, {
				body: {
					title: own.title,
					description: own.description,
					translations,
					courseId,
					position,
					status,
					replaceLessonId: d.replace?.id ?? null,
					noSpeech,
					chapters: rows.map((r, i) => ({
						id: r.id,
						file: r.file,
						startSec: times[i] ?? 0,
						titles: r.titles,
					})),
				},
			});
			toast.success(
				status === "published"
					? "Published"
					: status === "same"
						? "Changes saved"
						: "Saved for review",
			);
			leaving.current = true;
			navigate(`/admin/courses/${courseId}?saved=${res.lessonId}`);
		} catch (error) {
			toast.error(
				error instanceof ApiError
					? (PUBLISH_ERRORS[error.code] ?? `Couldn't publish (${error.code}).`)
					: "Couldn't publish.",
			);
			setBusy(false);
		}
	}

	async function discard() {
		if (!confirm("Discard this upload and delete its files?")) return;
		leaving.current = true;
		await api(`/admin/uploads/${d.upload.id}`, { method: "DELETE" }).catch(() => {});
		navigate(d.courseId ? `/admin/courses/${d.courseId}` : "/admin/courses");
	}

	const checks = [
		{ ok: Boolean(m.video), title: "Video", detail: m.video ?? "Missing" },
		{
			ok: hasCaptions || noSpeech,
			warn: captions.making,
			title: "Captions for the original language",
			detail:
				m.captions[original] ??
				(captions.making
					? "The academy is making them"
					: noSpeech
						? "Not needed: nobody speaks"
						: hasCaptions
							? "Saved when you publish"
							: `captions/${original}.vtt missing`),
		},
		{
			ok: audioWithoutCaptions.length === 0,
			warn: true,
			title: "Every audio track has captions",
			detail: audioWithoutCaptions.length
				? `Missing for ${list(audioWithoutCaptions)}`
				: Object.keys(m.audio).map(languageName).join(", ") || "No extra audio",
		},
		...(d.losing.length
			? [
					{
						ok: false,
						warn: true,
						title: `${list(d.losing)} files are missing here`,
						detail: "The video you're replacing has them, and they're deleted when you publish. To keep them, add them under Languages first.",
					},
				]
			: []),
		{
			ok: !badTimes && !missingTitles && !estimated,
			warn: true,
			title: rows.length ? count(rows.length, "chapter") : "No chapters",
			detail: !rows.length
				? "Optional"
				: badTimes
					? "Check the start times"
					: finding
						? "Finding the start times in the video…"
						: missingTitles
							? "Some chapters have no title"
							: estimated
								? "Some start times are estimates. Check them."
								: "Start times set",
		},
		{
			ok: Boolean(m.poster && m.storyboard),
			warn: true,
			title: "Cover and scrub pictures",
			detail:
				[m.poster && "Cover", m.storyboard && "Scrub pictures"]
					.filter(Boolean)
					.join(", ") || "Not included (optional)",
		},
	];

	const waiting = busy || finding || captions.making || files.busy;
	const plainVideo =
		m.video && !m.chapters.length && !Object.keys(m.audio).length && m.speech ? m.video : null;

	return (
		<>
			<LeaveDialog blocker={blocker}>
				{files.busy
					? "A file is still uploading. It stops if you leave."
					: d.own
						? "Your changes will be lost."
						: "This video isn't published or saved for review yet, so learners don't see it. You can go on with it later from its course, but what you typed here is lost."}
			</LeaveDialog>
			<AdminHeader
				sticky
				crumbs={[
					{ label: "Courses", to: "/admin/courses" },
					...(d.courseId && d.courseTitle
						? [{ label: d.courseTitle, to: `/admin/courses/${d.courseId}` }]
						: []),
					{ label: d.own ? "Edit video" : d.replace ? "Replace video" : "Add video" },
				]}
				actions={
					<span className="flex items-center gap-2">
						{d.upload.status !== "published" ? (
							<button
								type="button"
								onClick={discard}
								className={cn(buttonClass.ghost, "h-8 text-[13px]")}
							>
								Discard
							</button>
						) : null}
						{d.live ? null : (
							<button
								type="button"
								disabled={waiting}
								onClick={() => publish(d.own ? "same" : "review")}
								className={cn(buttonClass.outline, "h-8 text-[13px]")}
							>
								{d.own ? "Save changes" : "Save for review"}
							</button>
						)}
						<button
							type="button"
							disabled={waiting}
							onClick={() => publish(d.live ? "same" : "published")}
							className={cn(buttonClass.primary, "h-8 text-[13px]")}
						>
							{busy ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : null}
							{d.live ? "Save changes" : "Publish"}
						</button>
					</span>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<div className="flex flex-wrap items-end justify-between gap-4">
					<PageTitle
						title={d.own ? "Edit the video" : "Review the video"}
						sub={
							d.live
								? "Learners can watch this now. New audio and pictures reach them once they're uploaded, captions with Save captions, and titles and chapters with Save changes."
								: d.own
									? "Change anything here, then save it or publish it."
									: "Check the captions, add languages and chapters if you have them, then publish."
						}
					/>
					{d.own ? null : <Steps current={2} />}
				</div>

				<div className="flex flex-wrap items-center gap-3 rounded-xl border bg-zinc-50 px-4 py-3">
					{plainVideo ? (
						<Film className="size-5 text-zinc-500" aria-hidden="true" />
					) : (
						<Folder className="size-5 text-zinc-500" aria-hidden="true" />
					)}
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="truncate font-semibold">
							{plainVideo ?? `${d.upload.folder || "Folder"}/`}
						</span>
						<span className="text-xs text-muted-foreground">
							{plainVideo
								? "One video, without a folder"
								: [
										count(m.fileCount, "file"),
										"1 video",
										count(Object.keys(m.audio).length, "audio track"),
										count(Object.keys(m.captions).length, "caption file"),
										count(rows.length, "chapter"),
									].join(" · ")}
						</span>
					</span>
					<Link
						to={`/admin/upload?course=${courseId}${d.replace ? `&replace=${d.replace.id}` : ""}`}
						className="text-[13px] font-medium text-foreground"
					>
						Replace video
					</Link>
				</div>

				<div className="flex flex-col gap-6 xl:flex-row xl:items-start">
					<div className="flex min-w-0 flex-col gap-6 max-xl:contents xl:flex-1">
						<section className="flex flex-col gap-4 rounded-xl border p-5">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<h2 className="m-0 text-base font-semibold">Details</h2>
								<LanguageTabs
									label="Title and description language"
									codes={languageCodes}
									value={lang}
									onChange={setLang}
								/>
							</div>
							<label className="flex flex-col gap-1.5">
								<span className="font-medium">Title</span>
								<Input
									value={texts[lang]?.title ?? ""}
									dir={localeDir(lang as Locale)}
									placeholder={lang === original ? undefined : title}
									onChange={(e) => setText({ title: e.target.value })}
									maxLength={140}
								/>
							</label>
							<div className="flex flex-wrap gap-4">
								<label className="flex flex-[1_1_240px] flex-col gap-1.5">
									<span className="font-medium">Course</span>
									<select
										value={courseId}
										disabled={Boolean(d.replace)}
										onChange={(e) => setCourseId(e.target.value)}
										className="h-9 rounded-md border bg-white px-2.5 text-sm"
									>
										{d.courses.map((c) => (
											<option key={c.id} value={c.id}>
												{c.title}
											</option>
										))}
									</select>
								</label>
								{!d.replace ? (
									<label className="flex flex-[1_1_200px] flex-col gap-1.5">
										<span className="font-medium">Position</span>
										<select
											value={position}
											onChange={(e) =>
												setPosition(e.target.value as "first" | "last")
											}
											className="h-9 rounded-md border bg-white px-2.5 text-sm"
										>
											<option value="last">Last</option>
											<option value="first">First (newest)</option>
										</select>
									</label>
								) : null}
							</div>
							<label className="flex flex-col gap-1.5">
								<span className="font-medium">Description</span>
								<Textarea
									rows={2}
									value={texts[lang]?.description ?? ""}
									dir={localeDir(lang as Locale)}
									placeholder={
										lang === original ? undefined : texts[original].description
									}
									onChange={(e) => setText({ description: e.target.value })}
								/>
							</label>
							{lang === original ? null : (
								<span className="text-xs text-muted-foreground">
									Left empty, learners see the {languageName(original)} text.
								</span>
							)}
						</section>

						<LanguagesCard
							files={files}
							codes={languageCodes}
							original={original}
							audio={m.audio}
							captions={m.captions}
							details={m.files}
							playing={player.playing ? lang : null}
							onPlay={playLanguage}
							onTouch={setLang}
							originalPending={
								captions.making ? "Being made" : noSpeech ? "Nobody speaks" : null
							}
							enabled={d.enabledLocales}
							live={d.live}
							durationSec={durationSec}
							canEditLanguages={d.canEditLanguages}
							onAdd={addLanguage}
							onRemoved={forgetLanguage}
							onEditCaptions={showCaptions}
							onFileRemoved={(code, kind) => {
								if (kind === "captions") captions.forget(code);
								keepLanguage(code);
							}}
						/>

						<CaptionEditor
							captions={captions}
							locale={lang}
							original={original}
							codes={languageCodes}
							onLocale={setLang}
							player={player}
							durationSec={durationSec}
							noSpeech={noSpeech}
							onNoSpeech={setNoSpeech}
						/>

						<section className="overflow-hidden rounded-xl border">
							<div className="flex flex-wrap items-end justify-between gap-3 px-5 pb-3 pt-5">
								<div className="flex flex-col gap-1">
									<h2 className="m-0 text-base font-semibold">Chapters</h2>
									<span className="text-[13px] text-muted-foreground">
										Optional. Give each topic a title and the time it starts.
										Click its picture to change it.
									</span>
									<span role="status" className="text-[13px] text-amber-800">
										{finding
											? "Finding the start times in the video. This can take a minute."
											: estimated
												? "We couldn't find every chapter in the video, so some start times are estimates. Check the order and times."
												: null}
									</span>
								</div>
								<LanguageTabs
									label="Chapter titles language"
									codes={languageCodes}
									value={lang}
									onChange={setLang}
								/>
							</div>
							<div className="relative overflow-x-auto">
								<table className="w-full border-separate border-spacing-0 text-sm">
									<thead>
										<tr>
											{["Order", "Picture", "Title", "Starts at", ""].map(
												(h, i) => (
													<th
														key={h || i}
														scope="col"
														className="h-10 border-y px-3 text-start font-medium text-muted-foreground first:ps-5"
													>
														{h ? (
															h
														) : (
															<span className="sr-only">Remove</span>
														)}
													</th>
												),
											)}
										</tr>
									</thead>
									<tbody>
										{rows.map((r, i) => (
											<tr key={r.key}>
												<td className="border-b px-3 py-2 ps-5">
													<span className="flex">
														<button
															type="button"
															aria-label={`Move chapter ${i + 1} up`}
															disabled={i === 0}
															onClick={() => move(i, -1)}
															className="rounded p-1 hover:bg-zinc-100 disabled:opacity-30"
														>
															<ArrowUp
																className="size-3.5"
																aria-hidden="true"
															/>
														</button>
														<button
															type="button"
															aria-label={`Move chapter ${i + 1} down`}
															disabled={i === rows.length - 1}
															onClick={() => move(i, 1)}
															className="rounded p-1 hover:bg-zinc-100 disabled:opacity-30"
														>
															<ArrowDown
																className="size-3.5"
																aria-hidden="true"
															/>
														</button>
													</span>
												</td>
												<td className="border-b px-3 py-2">
													<PictureMenu
														label={`Picture of chapter ${i + 1}`}
														files={files}
														name={`chapter:${r.key}`}
														kind="chapter"
														title={r.titles[original]}
														url={thumb(r.file)}
														video={videoRef}
														at={times[i]}
														frameLabel="Use the video at its start time"
														className="h-9 w-16"
														onAdded={(file) => setFile(r.key, file)}
														onRemove={() => setFile(r.key, null)}
													/>
												</td>
												<td className="min-w-56 border-b px-3 py-2">
													<Input
														ref={(el) => {
															if (!el || newChapter.current !== r.key)
																return;
															newChapter.current = null;
															el.focus({ preventScroll: true });
														}}
														aria-label={`Chapter ${i + 1} title`}
														dir={localeDir((lang as Locale) ?? "en")}
														value={r.titles[lang] ?? ""}
														placeholder={r.titles[original] ?? ""}
														onChange={(e) =>
															setRows((prev) =>
																prev.map((x, j) =>
																	j === i
																		? {
																				...x,
																				titles: {
																					...x.titles,
																					[lang]: e.target
																						.value,
																				},
																			}
																		: x,
																),
															)
														}
														className="h-8"
													/>
												</td>
												<td className="border-b px-3 py-2">
													<Input
														aria-label={`Chapter ${i + 1} start`}
														value={r.start}
														inputMode="numeric"
														aria-invalid={
															times[i] === null || undefined
														}
														onChange={(e) => {
															editRows((prev) =>
																prev.map((x, j) =>
																	j === i
																		? {
																				...x,
																				start: e.target
																					.value,
																				estimated: false,
																			}
																		: x,
																),
															);
														}}
														className="h-8 w-20 font-mono"
													/>
												</td>
												<td className="border-b px-3 py-2">
													<button
														type="button"
														aria-label={`Remove chapter ${i + 1}`}
														onClick={() =>
															editRows((prev) =>
																prev.filter((_, j) => j !== i),
															)
														}
														className="rounded p-1 text-zinc-500 hover:bg-zinc-100"
													>
														<Trash2
															className="size-3.5"
															aria-hidden="true"
														/>
													</button>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							<div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs text-muted-foreground">
								<span>
									A title left empty in a language shows the{" "}
									{localeName((original as Locale) ?? "en")} title.
								</span>
								<button
									type="button"
									className={cn(buttonClass.ghost, "h-8 text-[13px]")}
									onClick={addChapter}
								>
									<Plus className="size-3.5" aria-hidden="true" />
									Add chapter
								</button>
							</div>
						</section>
					</div>

					{/* Beside the rest, and in view while it scrolls. In a narrow window the video comes first. */}
					<aside className="flex flex-col gap-6 max-xl:contents xl:sticky xl:top-20 xl:max-h-[calc(100dvh-6rem)] xl:w-[340px] xl:shrink-0 xl:overflow-y-auto">
						<section
							aria-label="Preview"
							className="flex flex-col gap-3 rounded-xl border p-4 max-xl:order-first max-xl:w-full max-xl:max-w-xl"
						>
							<div
								ref={screenRef}
								className="flex flex-col gap-1 [&:fullscreen]:bg-white [&:fullscreen]:p-3"
							>
								<div className="min-h-0 flex-1 overflow-hidden rounded-lg bg-zinc-900">
									{videoUrl ? (
										// biome-ignore lint/a11y/useMediaCaption: caption tracks are added below
										<video
											ref={videoRef}
											preload="metadata"
											playsInline
											poster={d.posterUrl ?? undefined}
											src={videoUrl}
											onClick={player.toggle}
											className="aspect-video size-full cursor-pointer"
											crossOrigin="anonymous"
										>
											{captions.trackUrl ? (
												<track
													key={captions.trackUrl}
													ref={showTrack}
													kind="subtitles"
													srcLang={lang}
													src={captions.trackUrl}
													label={lang}
												/>
											) : null}
										</video>
									) : null}
								</div>
								<PlayerBar
									player={player}
									durationSec={durationSec}
									fullscreen={screenRef}
								/>
							</div>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span role="status" className="flex flex-col text-xs">
									{player.failed ? (
										<span className="font-medium text-red-700">
											This browser can't play the {languageName(lang)} audio
										</span>
									) : (
										<span className="font-medium">
											{m.audio[lang]
												? `Plays the ${languageName(lang)} audio`
												: lang === original
													? "Plays the video's own sound"
													: `No ${languageName(lang)} audio: plays the ${languageName(original)} sound`}
										</span>
									)}
									<span className="text-muted-foreground">
										{captions.lines?.length
											? `Shows ${languageName(lang)} captions`
											: `No ${languageName(lang)} captions`}
									</span>
								</span>
								<LanguageTabs
									label="Preview language"
									codes={languageCodes}
									value={lang}
									onChange={setLang}
								/>
							</div>
							<div className="flex items-center gap-3 border-t pt-3">
								<PictureMenu
									label="Cover"
									files={files}
									name="poster"
									kind="poster"
									url={d.posterUrl}
									video={videoRef}
									frameLabel="Use the picture on screen"
									className="h-11 w-20"
									onRemove={async () => {
										if (
											!confirm(
												`Remove the cover?${d.live ? " Learners stop seeing it straight away." : ""}`,
											)
										)
											return;
										if (await files.remove("poster"))
											toast.success("Cover removed");
									}}
								/>
								<span className="flex flex-col text-xs">
									<span className="font-medium">Cover</span>
									<span className="text-muted-foreground">
										{d.posterUrl
											? "Click it to use an image or a moment of the video."
											: "Click to add one: an image or a moment of the video."}
									</span>
								</span>
							</div>
							{d.storyboardUrl ? (
								<div className="flex flex-col gap-1.5">
									<span className="text-xs text-muted-foreground">
										Scrub pictures, shown when learners move along the video
									</span>
									<img
										src={d.storyboardUrl}
										alt=""
										className="h-10 w-full rounded object-cover object-left"
									/>
								</div>
							) : null}
						</section>

						<section className="flex flex-col gap-3 rounded-xl border p-5">
							<div className="flex items-center justify-between">
								<h2 className="m-0 text-base font-semibold">Checks</h2>
								{checks.every((c) => c.ok) && !offLanguages.length ? (
									<Pill tone="ok">All good</Pill>
								) : (
									<Pill tone="warn">
										{checks.filter((c) => !c.ok).length +
											(offLanguages.length ? 1 : 0)}{" "}
										to check
									</Pill>
								)}
							</div>
							{checks.map((c) => (
								<span key={c.title} className="flex gap-2.5 text-[13px]">
									{c.ok ? (
										<CircleCheck
											className="mt-px size-4 shrink-0 text-success"
											aria-hidden="true"
										/>
									) : c.warn ? (
										<TriangleAlert
											className="mt-px size-4 shrink-0 text-warning"
											aria-hidden="true"
										/>
									) : (
										<CircleAlert
											className="mt-px size-4 shrink-0 text-red-700"
											aria-hidden="true"
										/>
									)}
									<span className="flex min-w-0 flex-col">
										<span className="font-medium">{c.title}</span>
										<span className="text-muted-foreground [overflow-wrap:anywhere]">
											{c.detail}
										</span>
									</span>
								</span>
							))}
							{offLanguages.length ? (
								<span className="flex gap-2.5 text-[13px]">
									<TriangleAlert
										className="mt-px size-4 shrink-0 text-warning"
										aria-hidden="true"
									/>
									<span className="flex flex-col">
										<span className="font-medium">
											{offLanguages
												.map((l) =>
													LOCALES.includes(l as Locale)
														? localeName(l as Locale)
														: l,
												)
												.join(", ")}{" "}
											off for learners
										</span>
										<span className="text-muted-foreground">
											The files are fine. Turn the language on in Languages so
											learners can choose it.
										</span>
									</span>
								</span>
							) : null}
							<span className="flex items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
								<Film className="size-3.5" aria-hidden="true" />
								{d.upload.durationSec
									? formatClock(d.upload.durationSec)
									: "Length unknown"}
							</span>
						</section>

						<CoanimatorCard
							languages={LOCALES.filter((l) => l !== original && !m.captions[l]).map(
								(code) => ({ code, enabled: d.enabledLocales.includes(code) }),
							)}
							missing={{
								chapters: !rows.length,
								pictures: !m.poster || !m.storyboard,
							}}
							waiting={captions.making}
							input={{
								...d.prompt,
								title,
								titles: Object.fromEntries(
									languageCodes
										.filter((l) => l !== original && texts[l]?.title.trim())
										.map((l) => [l, texts[l].title.trim()]),
								),
								folder: d.upload.folder,
								durationSec: d.upload.durationSec,
								original,
								chapters: rows.flatMap((r, i) =>
									r.titles[original]?.trim()
										? [{ startSec: times[i] ?? 0, title: r.titles[original] }]
										: [],
								),
							}}
						/>
					</aside>
				</div>
			</main>
		</>
	);
}
