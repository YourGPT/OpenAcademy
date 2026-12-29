import { LOCALES } from "@locales/index";
import { getAppContext } from "@server/context";
import { courseScope, inScope } from "@server/lib/course-access";
import { analyzeFolder, type FolderManifest } from "@server/lib/folder";
import { can } from "@server/lib/permissions";
import { getCourse, listCourses } from "@server/services/catalog";
import { recentUploads, uploadMode } from "@server/services/uploads";
import {
	AudioLines,
	Captions,
	CircleAlert,
	CircleCheck,
	File,
	FileJson,
	Film,
	Folder,
	FolderOpen,
	Image,
	Info,
	KeyRound,
	Loader2,
	TriangleAlert,
	Upload as UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { data, Link, useNavigate, useSearchParams } from "react-router";
import { buttonClass, LangChips, PageTitle, Pill } from "@/components/admin/bits";
import { LeaveDialog, useLeaveGuard } from "@/components/admin/leave-guard";
import { AdminHeader } from "@/components/admin/shell";
import { ApiError, api } from "@/lib/api";
import {
	filesFromDrop,
	filesFromInput,
	formatBytes,
	type PickedFile,
	sendFiles,
	type UploadTarget,
	videoDuration,
} from "@/lib/upload-client";
import { cn } from "@/lib/utils";
import { makePictures, readSound } from "@/lib/video-file.client";
import type { Route } from "./+types/upload";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { env, db, session } = getAppContext(context);
	if (!can(session?.user.role, "videos.publish")) throw data(null, { status: 403 });
	const url = new URL(request.url);
	const courses = inScope(session?.user, await listCourses(db, "en"), (c) => c.id);
	const replaceId = url.searchParams.get("replace");
	let replace: { id: string; title: string } | null = null;
	const asked = url.searchParams.get("course");
	// Only from the list: an editor limited to some courses can't pick another one.
	const courseId = (courses.find((c) => c.id === asked) ?? courses[0])?.id ?? null;
	if (replaceId && courseId) {
		const detail = await getCourse(db, { id: courseId }, "en");
		const lesson = detail?.lessons.find((l) => l.id === replaceId);
		if (lesson) replace = { id: lesson.id, title: lesson.title };
	}
	const recent = await recentUploads(db, courseScope(session?.user));
	return {
		mode: uploadMode(env),
		courses: courses.map((c) => ({
			id: c.id,
			title: c.title,
			originalLocale: c.originalLocale,
		})),
		courseId,
		replace,
		recent: recent.map((r) => {
			const m = r.manifest as unknown as FolderManifest | null;
			return {
				id: r.id,
				folder: r.folder,
				status: r.status,
				lessonId: r.lessonId,
				course: courses.find((c) => c.id === r.courseId)?.title ?? "—",
				languages: m
					? [
							...new Set([
								m.originalLocale,
								...Object.keys(m.audio),
								...Object.keys(m.captions),
							]),
						]
					: [],
			};
		}),
	};
}

export function meta() {
	return [{ title: "Add a video · Admin" }];
}

type Phase = "pick" | "reading" | "checking" | "uploading" | "finishing";

const RECENT_STATUS: Record<
	string,
	{ label: string; tone: "ok" | "warn" | "off" | "error" | "info" }
> = {
	uploading: { label: "Uploading", tone: "info" },
	checking: { label: "Checking", tone: "info" },
	ready: { label: "Not published", tone: "warn" },
	failed: { label: "Failed", tone: "error" },
	published: { label: "Published", tone: "ok" },
};

export default function Upload({ loaderData }: Route.ComponentProps) {
	const navigate = useNavigate();
	const [params] = useSearchParams();
	const [courseId, setCourseId] = useState(loaderData.courseId ?? "");
	const [phase, setPhase] = useState<Phase>("pick");
	const [dragging, setDragging] = useState(false);
	const [picked, setPicked] = useState<PickedFile[] | null>(null);
	const [manifest, setManifest] = useState<FolderManifest | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [sent, setSent] = useState(0);
	const [toSend, setToSend] = useState(0);
	const videoRef = useRef<HTMLInputElement>(null);
	const folderRef = useRef<HTMLInputElement>(null);
	const abortRef = useRef<AbortController | null>(null);
	/** Between Upload and the review page: leaving then stops the upload. */
	const sending = useRef(false);
	const blocker = useLeaveGuard(() => sending.current);
	useEffect(() => () => abortRef.current?.abort(), []);
	const course = loaderData.courses.find((c) => c.id === courseId);
	const replace = loaderData.replace;

	function check(files: PickedFile[]) {
		setError(null);
		setPicked(files);
		const m = analyzeFolder(
			files.map((f) => ({ path: f.path, size: f.file.size })),
			{ originalLocale: course?.originalLocale ?? "en", supportedLocales: LOCALES },
		);
		setManifest(m);
	}

	async function onDrop(e: React.DragEvent) {
		e.preventDefault();
		setDragging(false);
		if (phase !== "pick") return;
		check(await filesFromDrop(e.dataTransfer.items));
	}

	async function upload() {
		if (!picked || !manifest || !course) return;
		const controller = new AbortController();
		abortRef.current = controller;
		sending.current = true;
		setError(null);
		setPhase("reading");
		setSent(0);
		const prefix = `${manifest.folder}/`;
		const inFolder = (path: string) =>
			path.startsWith(prefix) ? path.slice(prefix.length) : path;
		const byPath = new Map<string, Blob>(picked.map((p) => [inFolder(p.path), p.file]));
		try {
			const videoFile = picked.find((p) => inFolder(p.path) === manifest.video)?.file ?? null;
			// What the folder would have brought: pictures for a video on its own, and the sound to
			// make captions from when there are none.
			const [duration, sound, pictures] = await Promise.all([
				videoFile ? videoDuration(videoFile) : null,
				videoFile && !manifest.captions[manifest.originalLocale]
					? readSound(videoFile, controller.signal)
					: null,
				videoFile && plainVideo ? makePictures(videoFile, controller.signal) : [],
			]);
			for (const p of pictures) byPath.set(p.path, p.file);
			sound?.pieces.forEach((p, i) => {
				byPath.set(`speech/${String(i).padStart(3, "0")}.m4a`, p.blob);
			});
			setPhase("checking");
			const started = await api<{ uploadId: string; targets: UploadTarget[] }>(
				"/admin/uploads",
				{
					body: {
						courseId: course.id,
						replaceLessonId: replace?.id ?? null,
						folder: manifest.folder,
						files: [
							...manifest.files.map((f) => ({ path: f.path, size: f.size })),
							...pictures.map((p) => ({ path: p.path, size: p.file.size })),
						],
						speech: sound
							? {
									problem: sound.problem,
									pieces: sound.pieces.map(({ blob, ...p }) => ({
										...p,
										size: blob.size,
									})),
								}
							: undefined,
					},
				},
			);
			if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
			setToSend(started.targets.reduce((sum, t) => sum + t.size, 0));
			setPhase("uploading");
			const parts = await sendFiles(
				started.uploadId,
				started.targets,
				(path) => byPath.get(path),
				setSent,
				controller.signal,
			);
			setPhase("finishing");
			await api(`/admin/uploads/${started.uploadId}/complete`, {
				body: { durationSec: duration, parts },
			});
			const next = new URLSearchParams();
			if (replace) next.set("replace", replace.id);
			sending.current = false;
			navigate(`/admin/uploads/${started.uploadId}${next.size ? `?${next}` : ""}`);
		} catch (err) {
			sending.current = false;
			if (err instanceof DOMException && err.name === "AbortError") {
				setError("Upload cancelled.");
			} else if (err instanceof ApiError && err.code === "uploads_off") {
				setError("Uploads are off until the R2 API token is set. See Settings › System.");
			} else if (err instanceof ApiError && err.code === "folder_problems") {
				setError("The folder doesn't match the format. See the problems below.");
			} else {
				setError(err instanceof Error ? err.message : "The upload failed. Try again.");
			}
			setPhase("pick");
		}
	}

	const errors = manifest?.problems.filter((p) => p.level === "error") ?? [];
	const warnings = manifest?.problems.filter((p) => p.level === "warning") ?? [];
	const total = manifest?.totalBytes ?? 0;
	const busy = phase !== "pick";
	/** One MP4, without a folder's other files. */
	const plainVideo = manifest?.video && manifest.fileCount === 1 ? manifest.video : null;

	return (
		<>
			<LeaveDialog blocker={blocker} title="Stop the upload?" open={busy}>
				The video is still uploading. If you leave, you have to start again.
			</LeaveDialog>
			<AdminHeader
				crumbs={[
					{ label: "Courses", to: "/admin/courses" },
					...(course ? [{ label: course.title, to: `/admin/courses/${course.id}` }] : []),
					{ label: replace ? "Replace video" : "Add video" },
				]}
				actions={
					<Link
						to={course ? `/admin/courses/${course.id}` : "/admin/courses"}
						className={cn(buttonClass.outline, "h-8 text-[13px]")}
						onClick={() => abortRef.current?.abort()}
					>
						Cancel
					</Link>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title={replace ? `Replace “${replace.title}”` : "Add a video"}
					sub={
						replace
							? "Upload the new video, or its updated folder. It keeps its place, link and learners' progress."
							: "An MP4 is enough: the academy makes the captions. If you also have other languages, captions or chapters, upload them together in one folder."
					}
				/>
				<Steps current={1} />

				{loaderData.mode === "off" ? (
					<div className="flex gap-3 rounded-xl border border-warning-line bg-warning-soft p-4 text-[13px] text-warning-ink">
						<KeyRound
							className="mt-px size-4 shrink-0 text-warning"
							aria-hidden="true"
						/>
						<span>
							<b className="block">Uploads are off</b>
							Uploads go straight from your browser to R2, which needs an R2 API
							token. Add it as described in{" "}
							<Link
								to="/admin/settings/system"
								className="font-medium text-warning-ink"
							>
								Settings › System
							</Link>
							.
						</span>
					</div>
				) : null}

				{!loaderData.courses.length ? (
					<p className="m-0 text-sm text-muted-foreground">
						Create a course first, on the{" "}
						<Link to="/admin/courses" className="font-medium text-foreground">
							Courses
						</Link>{" "}
						page.
					</p>
				) : (
					<div className="flex flex-wrap items-start gap-6">
						<div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
							<label className="flex max-w-sm flex-col gap-1.5">
								<span className="font-medium">Course</span>
								<select
									value={courseId}
									disabled={busy || Boolean(replace)}
									onChange={(e) => {
										setCourseId(e.target.value);
										setPicked(null);
										setManifest(null);
									}}
									className="h-9 rounded-lg border bg-white px-2.5"
								>
									{loaderData.courses.map((c) => (
										<option key={c.id} value={c.id}>
											{c.title}
										</option>
									))}
								</select>
							</label>

							{/* biome-ignore lint/a11y/noStaticElementInteractions: a drop zone; the button inside is the keyboard path */}
							<div
								onDragOver={(e) => {
									e.preventDefault();
									if (!busy) setDragging(true);
								}}
								onDragLeave={() => setDragging(false)}
								onDrop={onDrop}
								className={cn(
									"flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
									dragging ? "border-zinc-900 bg-zinc-50" : "border-zinc-300",
								)}
							>
								<UploadIcon className="size-7 text-zinc-500" aria-hidden="true" />
								<span className="flex flex-col gap-1">
									<span className="text-base font-semibold">
										Drop a video or a video folder here
									</span>
									<span className="text-sm text-muted-foreground">
										or choose it from your computer, one video at a time.
									</span>
								</span>
								<span className="flex flex-wrap justify-center gap-2">
									<button
										type="button"
										disabled={busy || loaderData.mode === "off"}
										onClick={() => videoRef.current?.click()}
										className={buttonClass.primary}
									>
										<Film className="size-4" aria-hidden="true" />
										Choose MP4
									</button>
									<button
										type="button"
										disabled={busy || loaderData.mode === "off"}
										onClick={() => folderRef.current?.click()}
										className={buttonClass.outline}
									>
										<FolderOpen className="size-4" aria-hidden="true" />
										Choose folder
									</button>
								</span>
								<input
									ref={videoRef}
									type="file"
									className="hidden"
									accept="video/mp4,.mp4"
									onChange={(e) => {
										if (e.target.files?.length)
											check(filesFromInput(e.target.files));
										e.target.value = "";
									}}
								/>
								<input
									ref={folderRef}
									type="file"
									className="hidden"
									multiple
									webkitdirectory=""
									onChange={(e) => {
										if (e.target.files?.length)
											check(filesFromInput(e.target.files));
										e.target.value = "";
									}}
								/>
								<span className="text-xs text-muted-foreground">
									An .mp4 video, or a folder with it and any .m4a audio, .vtt
									captions and .webp images
								</span>
							</div>

							{manifest ? (
								<section className="flex flex-col gap-4 rounded-xl border p-5">
									<div className="flex flex-wrap items-center gap-3">
										{plainVideo ? (
											<Film
												className="size-5 text-zinc-500"
												aria-hidden="true"
											/>
										) : (
											<Folder
												className="size-5 text-zinc-500"
												aria-hidden="true"
											/>
										)}
										<span className="flex min-w-0 flex-1 flex-col">
											<span className="truncate font-semibold">
												{plainVideo ?? `${manifest.folder || "Folder"}/`}
											</span>
											<span className="text-xs text-muted-foreground">
												{plainVideo ? (
													formatBytes(total)
												) : (
													<>
														{manifest.fileCount} files ·{" "}
														{formatBytes(total)} ·{" "}
														{Object.keys(manifest.audio).length} audio
														tracks ·{" "}
														{Object.keys(manifest.captions).length}{" "}
														caption files · {manifest.chapters.length}{" "}
														chapters
													</>
												)}
											</span>
										</span>
										<LangChips
											items={[
												...new Set([
													manifest.originalLocale,
													...Object.keys(manifest.audio),
													...Object.keys(manifest.captions),
												]),
											].map((code) => ({ code }))}
										/>
									</div>
									{plainVideo && !errors.length ? (
										<p className="m-0 flex gap-2 text-[13px] text-muted-foreground">
											<Info
												className="mt-px size-4 shrink-0"
												aria-hidden="true"
											/>
											The academy makes the captions from the video's sound.
											You can fix them on the next step, before you publish.
										</p>
									) : errors.length || warnings.length ? (
										<ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
											{errors.map((p) => (
												<li
													key={p.code + (p.path ?? "")}
													className="flex gap-2 text-red-700"
												>
													<CircleAlert
														className="mt-px size-4 shrink-0"
														aria-hidden="true"
													/>
													{p.message}
												</li>
											))}
											{warnings.slice(0, 8).map((p) => (
												<li
													key={p.code + (p.path ?? "")}
													className="flex gap-2 text-amber-800"
												>
													<TriangleAlert
														className="mt-px size-4 shrink-0"
														aria-hidden="true"
													/>
													<span>
														{p.path ? (
															<code className="font-mono">
																{p.path}
															</code>
														) : null}{" "}
														{p.message}
													</span>
												</li>
											))}
										</ul>
									) : (
										<p className="m-0 flex items-center gap-2 text-[13px] text-success">
											<CircleCheck className="size-4" aria-hidden="true" />
											The folder matches the format.
										</p>
									)}
									{busy ? (
										<div
											className="flex flex-col gap-1.5"
											role="status"
											aria-live="polite"
										>
											<div className="h-2 overflow-hidden rounded-full bg-zinc-100">
												<div
													className="h-full rounded-full bg-zinc-900 transition-[width]"
													style={{
														width: `${toSend ? Math.min(100, (sent / toSend) * 100) : 0}%`,
													}}
												/>
											</div>
											<span className="text-xs text-muted-foreground">
												{phase === "reading"
													? "Reading the video…"
													: phase === "checking"
														? "Getting upload links…"
														: phase === "finishing"
															? "Checking the files in R2…"
															: `Uploading ${formatBytes(sent)} of ${formatBytes(toSend)}`}
											</span>
										</div>
									) : null}
									{error ? (
										<p role="alert" className="m-0 text-[13px] text-red-700">
											{error}
										</p>
									) : null}
									<div className="flex flex-wrap items-center gap-2">
										<button
											type="button"
											className={buttonClass.primary}
											disabled={
												busy ||
												errors.length > 0 ||
												loaderData.mode === "off"
											}
											onClick={upload}
										>
											{busy ? (
												<Loader2
													className="size-4 animate-spin"
													aria-hidden="true"
												/>
											) : null}
											Upload and review
										</button>
										{busy ? (
											<button
												type="button"
												className={buttonClass.ghost}
												onClick={() => abortRef.current?.abort()}
											>
												Cancel upload
											</button>
										) : (
											<button
												type="button"
												className={buttonClass.ghost}
												onClick={() => {
													setPicked(null);
													setManifest(null);
												}}
											>
												Choose another
											</button>
										)}
										{loaderData.mode === "worker" ? (
											<span className="text-xs text-muted-foreground">
												Local development: files go through the Worker into
												the local bucket.
											</span>
										) : null}
									</div>
								</section>
							) : null}

							{!params.get("replace") && loaderData.recent.length ? (
								<section className="overflow-hidden rounded-xl border">
									<h2 className="m-0 px-5 pb-2 pt-5 text-base font-semibold">
										Recent uploads
									</h2>
									<table className="w-full border-separate border-spacing-0 text-sm">
										<thead>
											<tr>
												{["Video", "Course", "Languages", "Status"].map(
													(h) => (
														<th
															key={h}
															scope="col"
															className="h-10 border-b px-5 text-start font-medium text-muted-foreground"
														>
															{h}
														</th>
													),
												)}
											</tr>
										</thead>
										<tbody>
											{loaderData.recent.map((r, i) => {
												const st =
													RECENT_STATUS[r.status] ?? RECENT_STATUS.ready;
												const border =
													i < loaderData.recent.length - 1
														? "border-b"
														: "";
												return (
													<tr key={r.id}>
														<th
															scope="row"
															className={cn(
																"px-5 py-3 text-start font-normal",
																border,
															)}
														>
															{r.status === "ready" ? (
																<Link
																	to={`/admin/uploads/${r.id}`}
																	className="flex items-center gap-2 font-medium text-foreground"
																>
																	<Folder
																		className="size-4 text-zinc-500"
																		aria-hidden="true"
																	/>
																	{r.folder || "folder"}
																</Link>
															) : (
																<span className="flex items-center gap-2">
																	<Folder
																		className="size-4 text-zinc-500"
																		aria-hidden="true"
																	/>
																	{r.folder || "folder"}
																</span>
															)}
														</th>
														<td className={cn("px-5 py-3", border)}>
															{r.course}
														</td>
														<td className={cn("px-5 py-3", border)}>
															<LangChips
																items={r.languages.map((code) => ({
																	code,
																}))}
																size="xs"
															/>
														</td>
														<td className={cn("px-5 py-3", border)}>
															<Pill tone={st.tone}>{st.label}</Pill>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</section>
							) : null}
						</div>
						<FolderFormat />
					</div>
				)}
			</main>
		</>
	);
}

export function Steps({ current }: { current: 1 | 2 | 3 }) {
	const steps = ["Upload", "Review", "Publish"];
	return (
		<ol
			aria-label="Steps"
			className="m-0 flex list-none flex-wrap items-center gap-3 p-0 text-sm"
		>
			{steps.map((label, i) => {
				const n = i + 1;
				return (
					<li
						key={label}
						className="flex items-center gap-3"
						aria-current={n === current ? "step" : undefined}
					>
						{i > 0 ? (
							<span aria-hidden="true" className="h-px w-8 bg-zinc-300" />
						) : null}
						<span className="flex items-center gap-2">
							<span
								className={cn(
									"flex size-6 items-center justify-center rounded-full border text-xs font-semibold",
									n < current
										? "border-success-line bg-success-soft text-success"
										: n === current
											? "border-zinc-900 bg-zinc-900 text-zinc-50"
											: "border-zinc-300 text-zinc-500",
								)}
							>
								{n < current ? (
									<CircleCheck className="size-3.5" aria-hidden="true" />
								) : (
									n
								)}
							</span>
							<span className={n === current ? "font-semibold" : "text-zinc-600"}>
								{label}
							</span>
						</span>
					</li>
				);
			})}
		</ol>
	);
}

function FolderFormat() {
	const rows = [
		{
			icon: Film,
			t: "Video",
			req: "required",
			b: "One .mp4, which is also enough on its own. Its audio is the original language.",
		},
		{
			icon: Captions,
			t: "captions/",
			req: "made for you if missing",
			b: "One .vtt per language. The academy makes only the original language's, and the tutor reads them.",
		},
		{
			icon: AudioLines,
			t: "audio/",
			req: "optional",
			b: "One .m4a per extra language. Without it, learners hear the original with captions in their language.",
		},
		{
			icon: Image,
			t: "chapters/",
			req: "optional",
			b: "One .webp per chapter, named after it. You set the order and start times on the next step.",
		},
		{
			icon: FileJson,
			t: "lesson.json",
			req: "optional",
			b: "Titles, description and chapter times in every language. CoAnimator can make it for you.",
		},
		{
			icon: Image,
			t: "poster.webp, storyboard.webp",
			req: "optional",
			b: "The cover image, and the frames shown when learners scrub.",
		},
	];
	return (
		<aside className="flex flex-[1_1_320px] flex-col gap-4 rounded-xl border p-5">
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-base font-semibold">Folder format</h2>
				<span className="text-[13px] text-muted-foreground">
					Name language files by their two-letter code: en, es, he, hi.
				</span>
			</div>
			<div className="flex flex-col gap-1 rounded-lg bg-zinc-50 p-3 font-mono text-xs leading-relaxed">
				<span className="flex items-center gap-1.5">
					<Folder className="size-3.5" aria-hidden="true" />
					what-shipped-2026-07/
				</span>
				{[
					["what-shipped-2026-07.mp4", "Video"],
					["poster.webp", "Cover"],
					["storyboard.webp", "Scrub preview"],
					["lesson.json", "Titles"],
				].map(([f, d]) => (
					<span key={f} className="flex items-center gap-1.5 ps-4">
						<File className="size-3.5" aria-hidden="true" />
						<span className="flex-1">{f}</span>
						<span className="font-sans text-muted-foreground">{d}</span>
					</span>
				))}
				{[
					["audio/", "es.m4a · he.m4a · hi.m4a"],
					["captions/", "en.vtt · es.vtt · he.vtt · hi.vtt"],
					["chapters/", "intro.webp · live-now.webp · …"],
				].map(([d, f]) => (
					<span key={d} className="flex flex-col ps-4">
						<span className="flex items-center gap-1.5">
							<Folder className="size-3.5" aria-hidden="true" />
							{d}
						</span>
						<span className="ps-5 text-muted-foreground">{f}</span>
					</span>
				))}
			</div>
			<div className="flex flex-col gap-3">
				{rows.map((r) => (
					<div key={r.t} className="flex gap-2.5 text-[13px]">
						<r.icon
							className="mt-0.5 size-4 shrink-0 text-zinc-500"
							aria-hidden="true"
						/>
						<span className="flex flex-col gap-0.5">
							<span className="font-medium">
								{r.t}{" "}
								<span className="font-normal text-muted-foreground">· {r.req}</span>
							</span>
							<span className="leading-normal text-muted-foreground">{r.b}</span>
						</span>
					</div>
				))}
			</div>
			<a
				href="https://github.com/YourGPT/OpenAcademy/tree/main/samples"
				target="_blank"
				rel="noreferrer"
				className="text-[13px] font-medium text-foreground"
			>
				Download a sample folder
			</a>
		</aside>
	);
}
