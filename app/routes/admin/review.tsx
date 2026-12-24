import { LOCALES, type Locale, localeDir, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { canReachCourse, inScope } from "@server/lib/course-access";
import { chapterTitleFromFile } from "@server/lib/folder";
import { signMediaUrl } from "@server/lib/media";
import { can } from "@server/lib/permissions";
import { formatClock, parseClock } from "@server/lib/vtt";
import { getCourse, getLesson, listCourses } from "@server/services/catalog";
import { fileKey, getUpload } from "@server/services/uploads";
import {
	ArrowDown,
	ArrowUp,
	AudioLines,
	Captions,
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
import { data, Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { buttonClass, PageTitle, Pill } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { findChapterTimes } from "@/lib/chapter-times";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/review";
import { Steps } from "./upload";

const ENGLISH_NAMES: Record<string, string> = {
	en: "English",
	es: "Spanish",
	hi: "Hindi",
	he: "Hebrew",
};

export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "videos.publish")) throw data(null, { status: 403 });
	const upload = await getUpload(db, params.uploadId);
	if (!upload || (upload.status !== "ready" && upload.status !== "published"))
		throw data(null, { status: 404 });
	const m = upload.manifest;
	if (upload.courseId && !canReachCourse(session?.user, upload.courseId))
		throw data(null, { status: 403 });
	const courses = inScope(session?.user, await listCourses(db, "en"), (c) => c.id);
	const replaceId = new URL(request.url).searchParams.get("replace");
	const course = upload.courseId ? await getCourse(db, { id: upload.courseId }, "en") : null;
	const replacing = replaceId ? course?.lessons.find((l) => l.id === replaceId) : null;
	const previous = replacing ? await getLesson(db, replacing.id, "en") : null;

	const sign = (path: string | null) =>
		path ? signMediaUrl(env, db, fileKey(upload.id, path)) : null;
	const chapterThumbs = await Promise.all(
		m.chapters.map(async (p) => ({ file: p, url: await sign(p) })),
	);
	const captionUrls = Object.fromEntries(
		await Promise.all(
			Object.entries(m.captions).map(async ([l, p]) => [l, await sign(p)] as const),
		),
	);
	const duration = upload.durationSec ?? 0;

	// Start with the chapters of the video being replaced, else one per thumbnail, spread evenly
	// until the browser finds them in the video.
	const initialChapters = previous?.chapters.length
		? previous.chapters.map((ch, i) => ({
				file: m.chapters[i] ?? null,
				startSec: ch.startSec,
				titles: ch.titles,
			}))
		: m.chapters.map((file, i) => ({
				file,
				startSec: i === 0 ? 0 : Math.round((duration / Math.max(1, m.chapters.length)) * i),
				titles: { [upload.originalLocale]: chapterTitleFromFile(file) } as Record<
					string,
					string
				>,
			}));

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
		initial: {
			title:
				previous?.title ??
				(upload.folder ? chapterTitleFromFile(`${upload.folder}.x`) : "Untitled video"),
			description: previous?.description ?? "",
			chapters: initialChapters,
			estimated: !previous?.chapters.length && m.chapters.length > 0,
		},
		enabledLocales: site.locales as string[],
		posterUrl: await sign(m.poster),
		storyboardUrl: await sign(m.storyboard),
		videoUrl: await sign(m.video),
		chapterThumbs,
		captionUrls,
		canEditLanguages: can(session?.user.role, "languages.edit"),
	};
}

export function meta() {
	return [{ title: "Review the folder · Admin" }];
}

interface ChapterRow {
	key: string;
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
	const languageCodes = [
		...new Set([original, ...Object.keys(m.audio), ...Object.keys(m.captions)]),
	];
	const [title, setTitle] = useState(d.initial.title);
	const [description, setDescription] = useState(d.initial.description ?? "");
	const [courseId, setCourseId] = useState(d.courseId ?? d.courses[0]?.id ?? "");
	const [position, setPosition] = useState<"first" | "last">("last");
	const [titleLang, setTitleLang] = useState(original);
	const [previewLang, setPreviewLang] = useState(original);
	const [busy, setBusy] = useState(false);
	const [rows, setRows] = useState<ChapterRow[]>(
		d.initial.chapters.map((ch, i) => ({
			key: `${i}-${ch.file ?? "none"}`,
			file: ch.file,
			start: formatClock(ch.startSec),
			titles: ch.titles,
			estimated: d.initial.estimated && i > 0,
		})),
	);
	const estimated = rows.some((r) => r.estimated);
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
	const thumb = (file: string | null) =>
		d.chapterThumbs.find((t) => t.file === file)?.url ?? null;

	const times = rows.map((r) => parseClock(r.start));
	const badTimes = times.some(
		(t) => t === null || (d.upload.durationSec > 0 && t > d.upload.durationSec),
	);
	const missingTitles = rows.some((r) => !r.titles[original]?.trim());
	const offLanguages = languageCodes.filter((l) => !d.enabledLocales.includes(l));
	const audioWithoutCaptions = Object.keys(m.audio).filter((l) => !m.captions[l]);

	function move(i: number, by: -1 | 1) {
		editRows((prev) => {
			const next = [...prev];
			const j = i + by;
			if (j < 0 || j >= next.length) return prev;
			[next[i], next[j]] = [next[j], next[i]];
			return next;
		});
	}

	async function publish(status: "published" | "review") {
		if (!title.trim()) {
			toast.error("Give the video a title.");
			return;
		}
		if (badTimes) {
			toast.error("Check the chapter start times, such as 1:40.");
			return;
		}
		setBusy(true);
		try {
			const res = await api<{ lessonId: string }>(`/admin/uploads/${d.upload.id}/publish`, {
				body: {
					title,
					description,
					courseId,
					position,
					status,
					replaceLessonId: d.replace?.id ?? null,
					chapters: rows.map((r, i) => ({
						file: r.file,
						startSec: times[i] ?? 0,
						titles: r.titles,
					})),
				},
			});
			toast.success(status === "published" ? "Published" : "Saved for review");
			navigate(`/admin/courses/${courseId}?saved=${res.lessonId}`);
		} catch (error) {
			toast.error(
				error instanceof ApiError
					? `Couldn't publish (${error.code}).`
					: "Couldn't publish.",
			);
			setBusy(false);
		}
	}

	async function discard() {
		if (!confirm("Discard this upload and delete its files?")) return;
		await api(`/admin/uploads/${d.upload.id}`, { method: "DELETE" }).catch(() => {});
		navigate(d.courseId ? `/admin/courses/${d.courseId}` : "/admin/courses");
	}

	const checks = [
		{ ok: Boolean(m.video), title: "Video", detail: m.video ?? "Missing" },
		{
			ok: Boolean(m.captions[original]),
			title: "Captions for the original language",
			detail: m.captions[original] ?? `captions/${original}.vtt missing`,
		},
		{
			ok: audioWithoutCaptions.length === 0,
			warn: true,
			title: "Every audio track has captions",
			detail: audioWithoutCaptions.length
				? `Missing for ${audioWithoutCaptions.join(", ")}`
				: Object.keys(m.audio).join(", ") || "No extra audio",
		},
		{
			ok: !badTimes && !missingTitles && !estimated,
			warn: true,
			title: `${rows.length} chapters`,
			detail: badTimes
				? "Check the start times"
				: finding
					? "Finding the start times in the video…"
					: missingTitles
						? "Some chapters have no title"
						: estimated
							? "Some start times are estimates. Check them."
							: `Start times set for all ${rows.length}`,
		},
		{
			ok: Boolean(m.poster && m.storyboard),
			warn: true,
			title: "Poster and storyboard",
			detail:
				[m.poster, m.storyboard].filter(Boolean).join(", ") || "Not included (optional)",
		},
	];

	return (
		<>
			<AdminHeader
				crumbs={[
					{ label: "Courses", to: "/admin/courses" },
					...(d.courseId && d.courseTitle
						? [{ label: d.courseTitle, to: `/admin/courses/${d.courseId}` }]
						: []),
					{ label: d.replace ? "Replace folder" : "Add video" },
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
						<button
							type="button"
							disabled={busy || finding}
							onClick={() => publish("review")}
							className={cn(buttonClass.outline, "h-8 text-[13px]")}
						>
							Save for review
						</button>
						<button
							type="button"
							disabled={busy || finding}
							onClick={() => publish("published")}
							className={cn(buttonClass.primary, "h-8 text-[13px]")}
						>
							{busy ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : null}
							Publish
						</button>
					</span>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<div className="flex flex-wrap items-end justify-between gap-4">
					<PageTitle
						title="Review the folder"
						sub="Check what we found, set the chapters, then publish."
					/>
					<Steps current={2} />
				</div>

				<div className="flex flex-wrap items-center gap-3 rounded-xl border bg-zinc-50 px-4 py-3">
					<Folder className="size-5 text-zinc-500" aria-hidden="true" />
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="font-semibold">{d.upload.folder || "Folder"}/</span>
						<span className="text-xs text-muted-foreground">
							{m.fileCount} files · 1 video · {Object.keys(m.audio).length} audio
							tracks · {Object.keys(m.captions).length} caption files ·{" "}
							{m.chapters.length} chapters
						</span>
					</span>
					<Link
						to={`/admin/upload?course=${courseId}${d.replace ? `&replace=${d.replace.id}` : ""}`}
						className="text-[13px] font-medium text-foreground"
					>
						Replace folder
					</Link>
				</div>

				<div className="flex flex-wrap items-start gap-6">
					<div className="flex min-w-0 flex-[999_1_600px] flex-col gap-6">
						<section className="flex flex-col gap-4 rounded-xl border p-5">
							<h2 className="m-0 text-base font-semibold">Details</h2>
							<label className="flex flex-col gap-1.5">
								<span className="font-medium">Title</span>
								<Input
									value={title}
									onChange={(e) => setTitle(e.target.value)}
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
									value={description}
									onChange={(e) => setDescription(e.target.value)}
								/>
							</label>
						</section>

						<section className="overflow-hidden rounded-xl border">
							<div className="flex flex-col gap-1 px-5 pb-2 pt-5">
								<h2 className="m-0 text-base font-semibold">Languages found</h2>
								<span className="text-[13px] text-muted-foreground">
									Matched by file name in audio/ and captions/.
								</span>
							</div>
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr>
										{["Language", "Audio", "Captions", "Status"].map((h) => (
											<th
												key={h}
												scope="col"
												className="h-10 border-b px-5 text-start font-medium text-muted-foreground"
											>
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{languageCodes.map((code, i) => {
										const enabled = d.enabledLocales.includes(code);
										const border =
											i < languageCodes.length - 1 ? "border-b" : "";
										const isOriginal = code === original;
										return (
											<tr key={code}>
												<th
													scope="row"
													className={cn(
														"px-5 py-3 text-start font-normal",
														border,
													)}
												>
													<span className="flex flex-col">
														<span
															className="self-start font-medium"
															dir={localeDir(code as Locale)}
														>
															{LOCALES.includes(code as Locale)
																? localeName(code as Locale)
																: code}
														</span>
														<span className="text-xs text-muted-foreground">
															{isOriginal
																? "Original"
																: (ENGLISH_NAMES[code] ?? code)}
														</span>
													</span>
												</th>
												<td className={cn("px-5 py-3", border)}>
													<span className="flex items-center gap-1.5 text-zinc-600">
														<AudioLines
															className="size-3.5"
															aria-hidden="true"
														/>
														{isOriginal
															? "In the video"
															: m.audio[code]
																? `${code}.m4a`
																: "—"}
													</span>
												</td>
												<td className={cn("px-5 py-3", border)}>
													<span className="flex items-center gap-1.5 text-zinc-600">
														<Captions
															className="size-3.5"
															aria-hidden="true"
														/>
														{m.captions[code] ? `${code}.vtt` : "—"}
													</span>
												</td>
												<td className={cn("px-5 py-3", border)}>
													{!enabled ? (
														<span className="flex flex-wrap items-center gap-2">
															<Pill tone="warn">
																Off for learners
															</Pill>
															{d.canEditLanguages ? (
																<Link
																	to="/admin/languages"
																	className="text-xs font-medium text-foreground"
																>
																	Turn on in Languages
																</Link>
															) : null}
														</span>
													) : m.captions[code] || isOriginal ? (
														<Pill tone="ok">Ready</Pill>
													) : (
														<Pill tone="warn">No captions</Pill>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</section>

						<section className="overflow-hidden rounded-xl border">
							<div className="flex flex-wrap items-end justify-between gap-3 px-5 pb-3 pt-5">
								<div className="flex flex-col gap-1">
									<h2 className="m-0 text-base font-semibold">Chapters</h2>
									<span className="text-[13px] text-muted-foreground">
										{m.chapters.length} thumbnails in chapters/. Set the order
										and start times, and title each chapter in every language.
									</span>
									<span role="status" className="text-[13px] text-amber-800">
										{finding
											? "Finding the start times in the video. This can take a minute."
											: estimated
												? "We couldn't find every chapter in the video, so some start times are estimates. Check the order and times."
												: null}
									</span>
								</div>
								<div
									role="radiogroup"
									aria-label="Chapter titles language"
									className="flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
								>
									{languageCodes.map((code) => (
										// biome-ignore lint/a11y/useSemanticElements: a segmented control, as in the design
										<button
											key={code}
											type="button"
											role="radio"
											aria-checked={titleLang === code}
											onClick={() => setTitleLang(code)}
											lang={code}
											className={cn(
												"h-7 rounded-md px-2.5 text-xs font-medium",
												titleLang === code
													? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
													: "text-zinc-500",
											)}
										>
											{LOCALES.includes(code as Locale)
												? localeName(code as Locale)
												: code}
										</button>
									))}
								</div>
							</div>
							<div className="overflow-x-auto">
								<table className="w-full border-separate border-spacing-0 text-sm">
									<thead>
										<tr>
											{[
												"Order",
												"Thumbnail",
												"Title",
												"Starts at",
												"File",
												"",
											].map((h, i) => (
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
											))}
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
													{thumb(r.file) ? (
														<img
															src={thumb(r.file)!}
															alt=""
															className="h-9 w-16 rounded object-cover"
														/>
													) : (
														<span className="block h-9 w-16 rounded bg-zinc-100" />
													)}
												</td>
												<td className="min-w-56 border-b px-3 py-2">
													<Input
														aria-label={`Chapter ${i + 1} title`}
														dir={localeDir(
															(titleLang as Locale) ?? "en",
														)}
														value={r.titles[titleLang] ?? ""}
														placeholder={r.titles[original] ?? ""}
														onChange={(e) =>
															setRows((prev) =>
																prev.map((x, j) =>
																	j === i
																		? {
																				...x,
																				titles: {
																					...x.titles,
																					[titleLang]:
																						e.target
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
												<td className="border-b px-3 py-2 font-mono text-xs text-muted-foreground">
													{r.file?.replace(/^chapters\//, "") ?? "—"}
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
									onClick={() =>
										editRows((prev) => [
											...prev,
											{
												key: `new-${Date.now()}`,
												estimated: false,
												file: null,
												start: formatClock(d.upload.durationSec || 0),
												titles: { [original]: "" },
											},
										])
									}
								>
									<Plus className="size-3.5" aria-hidden="true" />
									Add chapter
								</button>
							</div>
						</section>
					</div>

					<aside className="flex flex-[1_1_340px] flex-col gap-6">
						<section className="flex flex-col gap-3 rounded-xl border p-4">
							<div className="overflow-hidden rounded-lg bg-zinc-900">
								{d.videoUrl ? (
									// biome-ignore lint/a11y/useMediaCaption: caption tracks are added below
									<video
										key={previewLang}
										controls
										preload="metadata"
										poster={d.posterUrl ?? undefined}
										src={d.videoUrl}
										className="aspect-video w-full"
										crossOrigin="anonymous"
									>
										{d.captionUrls[previewLang] ? (
											<track
												kind="subtitles"
												srcLang={previewLang}
												src={d.captionUrls[previewLang] ?? undefined}
												default
												label={previewLang}
											/>
										) : null}
									</video>
								) : null}
							</div>
							<div className="flex items-center justify-between gap-3">
								<span className="flex flex-col text-xs">
									<span className="font-medium">Preview captions</span>
									<span className="text-muted-foreground">
										{previewLang === original
											? "Original audio"
											: `audio/${previewLang}.m4a`}{" "}
										· captions/{previewLang}.vtt
									</span>
								</span>
								<div
									role="radiogroup"
									aria-label="Preview language"
									className="flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
								>
									{Object.keys(m.captions).map((code) => (
										// biome-ignore lint/a11y/useSemanticElements: a segmented control
										<button
											key={code}
											type="button"
											role="radio"
											aria-checked={previewLang === code}
											onClick={() => setPreviewLang(code)}
											className={cn(
												"h-7 rounded-md px-2 font-mono text-xs uppercase",
												previewLang === code
													? "bg-white shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
													: "text-zinc-500",
											)}
										>
											{code}
										</button>
									))}
								</div>
							</div>
							{d.storyboardUrl ? (
								<div className="flex flex-col gap-1.5">
									<span className="text-xs text-muted-foreground">
										storyboard.webp · shown when learners scrub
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
										<span className="break-all text-muted-foreground">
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
					</aside>
				</div>
			</main>
		</>
	);
}
