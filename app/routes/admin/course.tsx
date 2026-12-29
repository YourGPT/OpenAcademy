import { type Locale, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { canReachCourse } from "@server/lib/course-access";
import { signMediaUrl } from "@server/lib/media";
import { can } from "@server/lib/permissions";
import { getCourse, listPaths } from "@server/services/catalog";
import { issuedCount } from "@server/services/certificates";
import { courseLearners } from "@server/services/learners";
import { UNPUBLISHED_DAYS, unpublishedUploads } from "@server/services/upload-cleanup";
import { lessonsWithoutSpeech } from "@server/services/uploads";
import {
	ArrowDown,
	ArrowUp,
	ExternalLink,
	FolderUp,
	MoreHorizontal,
	TriangleAlert,
	Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { data, Link, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import {
	buttonClass,
	CourseStatus,
	EmptyState,
	formatDuration,
	LangChips,
	PageTitle,
	Pill,
	STATUS_LABEL,
	STATUS_TONE,
	VISIBILITY,
} from "@/components/admin/bits";
import { CourseAddress } from "@/components/admin/course-address";
import { CourseCover } from "@/components/admin/course-cover";
import { AdminHeader } from "@/components/admin/shell";
import { UnpublishedUploads } from "@/components/admin/unpublished-uploads";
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
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/course";

export async function loader({ params, context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "courses.edit")) throw data(null, { status: 403 });
	if (!canReachCourse(session?.user, params.courseId)) throw data(null, { status: 403 });
	const canUpload = can(session?.user.role, "videos.publish");
	const [detail, unpublished] = await Promise.all([
		getCourse(db, { id: params.courseId }),
		canUpload ? unpublishedUploads(db, params.courseId) : [],
	]);
	if (!detail) throw data(null, { status: 404 });
	const posters = Object.fromEntries(
		await Promise.all(
			detail.lessons
				.filter((l) => l.posterKey)
				.map(async (l) => [l.id, await signMediaUrl(env, db, l.posterKey!)] as const),
		),
	);
	const original = detail.translations.find((t) => t.locale === detail.course.originalLocale);
	const { coverKey } = detail.course;
	const [coverUrl, learners, withoutSpeech, certificates] = await Promise.all([
		coverKey ? signMediaUrl(env, db, coverKey) : null,
		courseLearners(db, params.courseId),
		lessonsWithoutSpeech(db),
		issuedCount(db, params.courseId),
	]);
	return {
		course: detail.course,
		title: detail.title,
		lessons: detail.lessons,
		withoutSpeech,
		posters,
		coverUrl,
		details: {
			title: original?.title ?? detail.title,
			label: original?.label ?? "",
			summary: original?.summary ?? "",
			description: original?.description ?? "",
		},
		paths: await listPaths(db, "en"),
		locales: site.locales as string[],
		defaultLocale: site.defaultLocale,
		canUpload,
		unpublished: unpublished.map((u) => ({
			id: u.id,
			name: u.folder || "Untitled video",
			replaces: detail.lessons.find((l) => l.id === u.replaces)?.title ?? null,
			uploaded: ago(u.createdAt.getTime()),
		})),
		unpublishedDays: UNPUBLISHED_DAYS,
		certificates,
		learners: {
			count: learners.count,
			// Labels made here, so the server and the browser draw the same text.
			rows: learners.rows.map((l) => ({ ...l, lastLabel: ago(l.lastAt) })),
		},
	};
}

function ago(ms: number | null) {
	if (!ms) return "—";
	const days = Math.floor((Date.now() - ms) / 86_400_000);
	if (days < 1) return "Today";
	if (days < 2) return "Yesterday";
	if (days < 7) return `${days} days ago`;
	return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(ms);
}

export function meta({ loaderData }: Route.MetaArgs) {
	return [{ title: `${loaderData?.title ?? "Course"} · Admin` }];
}

const TABS = ["Videos", "Details", "Learners"] as const;

export default function CourseEditor({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const navigate = useNavigate();
	const [tab, setTab] = useState<(typeof TABS)[number]>("Videos");
	const [order, setOrder] = useState(d.lessons.map((l) => l.id));
	const [details, setDetails] = useState(d.details);
	const [editing, setEditing] = useState<(typeof d.lessons)[number] | null>(null);
	const [saving, setSaving] = useState(false);
	const [titleError, setTitleError] = useState(false);
	const titleRef = useRef<HTMLInputElement>(null);
	useEffect(() => setOrder(d.lessons.map((l) => l.id)), [d.lessons]);
	// Only when they changed on the server, so a new cover doesn't undo what's being typed.
	const savedDetails = JSON.stringify(d.details);
	useEffect(() => setDetails(JSON.parse(savedDetails)), [savedDetails]);

	const lessons = order.map((id) => d.lessons.find((l) => l.id === id)!).filter(Boolean);
	const published = d.lessons.filter((l) => l.status === "published");
	const inReview = d.lessons.filter((l) => l.status === "review");
	const coursePublished = published.length > 0;
	const original = d.course.originalLocale;
	const siteUrl = `/courses/${d.course.slug}`;

	async function patchCourse(body: Record<string, unknown>, message = "Saved") {
		try {
			await api(`/admin/courses/${d.course.id}`, { method: "PATCH", body });
			toast.success(message);
			await revalidator.revalidate();
			return true;
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "";
			if (code === "title_required") setTitleError(true);
			toast.error(SAVE_ERRORS[code] ?? "Couldn't save. Try again.");
			return false;
		}
	}

	async function move(i: number, by: -1 | 1) {
		const next = [...order];
		const j = i + by;
		if (j < 0 || j >= next.length) return;
		[next[i], next[j]] = [next[j], next[i]];
		setOrder(next);
		try {
			await api(`/admin/courses/${d.course.id}/order`, { body: { lessonIds: next } });
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't save the order.");
			setOrder(order);
		}
	}

	async function setStatus(lessonId: string, status: "published" | "review" | "draft") {
		try {
			await api(`/admin/lessons/${lessonId}`, { method: "PATCH", body: { status } });
			toast.success(STATUS_LABEL[status]);
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't change the status.");
		}
	}

	async function remove(lessonId: string, title: string) {
		if (!confirm(`Delete “${title}”? Its files and learners' progress on it are deleted too.`))
			return;
		try {
			await api(`/admin/lessons/${lessonId}`, { method: "DELETE" });
			toast.success("Video deleted");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't delete the video.");
		}
	}

	async function deleteCourse() {
		if (!confirm(`Delete the course “${d.title}” and its exam? This can't be undone.`)) return;
		try {
			await api(`/admin/courses/${d.course.id}`, { method: "DELETE" });
			navigate("/admin/courses");
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "course_has_videos"
					? "Delete its videos first."
					: error instanceof ApiError && error.code === "course_has_certificates"
						? "Learners have certificates from this course, so it can't be deleted. Hide it instead."
						: "Couldn't delete the course.",
			);
			await revalidator.revalidate();
		}
	}

	async function saveDetails(e: React.FormEvent) {
		e.preventDefault();
		if (!details.title.trim()) {
			setTitleError(true);
			titleRef.current?.focus();
			return;
		}
		setSaving(true);
		await patchCourse(details);
		setSaving(false);
	}

	// Coverage: how many published videos have each enabled language.
	const coverage = d.locales.map((code) => {
		const audio = published.filter(
			(l) => l.originalLocale === code || l.languages.audio.includes(code),
		);
		const captions = published.filter((l) => l.languages.captions.includes(code));
		const missing = published.filter(
			(l) => !l.languages.captions.includes(code) && l.originalLocale !== code,
		);
		return { code, audio: audio.length, captions: captions.length, missing };
	});
	const attention = [
		...inReview.map((l) => ({
			id: l.id,
			title: `${l.title} is waiting for review`,
			body: "Publish it when it's ready.",
			action: "publish" as const,
		})),
		...published
			.filter(
				(l) =>
					!l.languages.captions.includes(l.originalLocale) &&
					!d.withoutSpeech.includes(l.id),
			)
			.map((l) => ({
				id: l.id,
				title: `${l.title} has no original captions`,
				body: "Learners can't read along, and the tutor can't answer from it. Add them, or say that nobody speaks in it.",
				action: "captions" as const,
				uploadId: l.uploadId,
			})),
	];

	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Courses", to: "/admin/courses" }, { label: d.title }]}
				actions={
					coursePublished && d.course.visibility !== "hidden" ? (
						<a
							href={siteUrl}
							target="_blank"
							rel="noreferrer"
							className={cn(buttonClass.outline, "h-8 text-[13px]")}
						>
							Preview
							<ExternalLink className="size-3.5" aria-hidden="true" />
						</a>
					) : null
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title={d.title}
					badge={
						<CourseStatus
							published={coursePublished}
							visibility={d.course.visibility}
						/>
					}
					sub={`${d.lessons.length} ${d.lessons.length === 1 ? "video" : "videos"} · ${d.course.newestFirst ? "newest first" : "in order"} · ${VISIBILITY[d.course.visibility].label}`}
					actions={
						d.canUpload ? (
							<Link
								to={`/admin/upload?course=${d.course.id}`}
								className={buttonClass.primary}
							>
								<FolderUp className="size-4" aria-hidden="true" />
								Add video
							</Link>
						) : null
					}
				/>
				<div role="tablist" aria-label="Course" className="flex gap-1 border-b">
					{TABS.map((t) => (
						<button
							key={t}
							type="button"
							role="tab"
							aria-selected={tab === t}
							onClick={() => setTab(t)}
							className={cn(
								"-mb-px border-b-2 px-3 py-2 text-sm font-medium",
								tab === t
									? "border-zinc-900 text-foreground"
									: "border-transparent text-muted-foreground hover:text-foreground",
							)}
						>
							{t}
						</button>
					))}
				</div>

				{tab === "Videos" ? (
					<div className="flex flex-wrap items-start gap-6">
						<div className="flex min-w-0 flex-[999_1_620px] flex-col gap-6">
							<UnpublishedUploads uploads={d.unpublished} days={d.unpublishedDays} />
							<section className="overflow-hidden rounded-xl border">
								<div className="flex flex-col gap-1 px-5 pb-3 pt-5">
									<h2 className="m-0 text-base font-semibold">Videos</h2>
									<span className="text-[13px] text-muted-foreground">
										Reorder with the arrows. To change a video's languages,
										audio, captions or chapters, choose Edit video in its menu.
									</span>
								</div>
								{lessons.length ? (
									<div className="overflow-x-auto">
										<table className="w-full border-separate border-spacing-0 text-sm">
											<thead>
												<tr>
													{[
														"Order",
														"Video",
														"Chapters",
														"Audio",
														"Captions",
														"Status",
														"",
													].map((h, i) => (
														<th
															key={h || i}
															scope="col"
															className="h-10 border-y px-3 text-start font-medium text-muted-foreground first:ps-5"
														>
															{h || (
																<span className="sr-only">
																	Actions
																</span>
															)}
														</th>
													))}
												</tr>
											</thead>
											<tbody>
												{lessons.map((l, i) => (
													<tr key={l.id}>
														<td className="border-b px-3 py-2.5 ps-5">
															<span className="flex">
																<button
																	type="button"
																	aria-label={`Move ${l.title} up`}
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
																	aria-label={`Move ${l.title} down`}
																	disabled={
																		i === lessons.length - 1
																	}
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
														<th
															scope="row"
															className="border-b px-3 py-2.5 text-start font-normal"
														>
															<span className="flex items-center gap-3">
																{d.posters[l.id] ? (
																	<img
																		src={d.posters[l.id]}
																		alt=""
																		className="h-9 w-16 shrink-0 rounded object-cover"
																	/>
																) : (
																	<span className="h-9 w-16 shrink-0 rounded bg-gradient-to-br from-zinc-800 to-blue-900" />
																)}
																<span className="flex min-w-0 flex-col">
																	<button
																		type="button"
																		onClick={() =>
																			setEditing(l)
																		}
																		aria-label={`Edit details for ${l.title}`}
																		className="truncate text-start font-medium hover:underline"
																	>
																		{l.title}
																	</button>
																	<span className="truncate text-xs text-muted-foreground">
																		{[
																			l.folder,
																			formatDuration(
																				l.durationSec,
																			),
																		]
																			.filter(Boolean)
																			.join(" · ")}
																	</span>
																</span>
															</span>
														</th>
														<td className="border-b px-3 py-2.5">
															{l.chapterCount}
														</td>
														<td className="border-b px-3 py-2.5">
															{l.languages.audio.length ? (
																<LangChips
																	items={l.languages.audio.map(
																		(code) => ({ code }),
																	)}
																	size="xs"
																/>
															) : (
																<span className="text-xs text-muted-foreground">
																	Original only
																</span>
															)}
														</td>
														<td className="border-b px-3 py-2.5">
															<LangChips
																items={l.languages.captions.map(
																	(code) => ({ code }),
																)}
																size="xs"
															/>
														</td>
														<td className="border-b px-3 py-2.5">
															<Pill tone={STATUS_TONE[l.status]}>
																{STATUS_LABEL[l.status]}
															</Pill>
														</td>
														<td className="border-b px-3 py-2.5">
															<DropdownMenu>
																<DropdownMenuTrigger
																	aria-label={`More for ${l.title}`}
																	className="rounded p-1.5 hover:bg-zinc-100"
																>
																	<MoreHorizontal
																		className="size-4"
																		aria-hidden="true"
																	/>
																</DropdownMenuTrigger>
																<DropdownMenuContent align="end">
																	{d.canUpload && l.uploadId ? (
																		<DropdownMenuItem asChild>
																			<Link
																				to={`/admin/uploads/${l.uploadId}`}
																			>
																				Edit video
																			</Link>
																		</DropdownMenuItem>
																	) : null}
																	<DropdownMenuItem
																		onSelect={() =>
																			setEditing(l)
																		}
																	>
																		Edit title and description
																	</DropdownMenuItem>
																	{l.status !== "published" ? (
																		<DropdownMenuItem
																			onSelect={() =>
																				setStatus(
																					l.id,
																					"published",
																				)
																			}
																		>
																			Publish
																		</DropdownMenuItem>
																	) : null}
																	{l.status !== "review" ? (
																		<DropdownMenuItem
																			onSelect={() =>
																				setStatus(
																					l.id,
																					"review",
																				)
																			}
																		>
																			Move to review
																		</DropdownMenuItem>
																	) : null}
																	{l.status !== "draft" ? (
																		<DropdownMenuItem
																			onSelect={() =>
																				setStatus(
																					l.id,
																					"draft",
																				)
																			}
																		>
																			Move to drafts
																		</DropdownMenuItem>
																	) : null}
																	<DropdownMenuSeparator />
																	{d.canUpload ? (
																		<DropdownMenuItem asChild>
																			<Link
																				to={`/admin/upload?course=${d.course.id}&replace=${l.id}`}
																			>
																				Replace video
																			</Link>
																		</DropdownMenuItem>
																	) : null}
																	{l.status === "published" ? (
																		<DropdownMenuItem asChild>
																			<a
																				href={`/courses/${d.course.slug}/${l.slug}`}
																				target="_blank"
																				rel="noreferrer"
																			>
																				Watch
																			</a>
																		</DropdownMenuItem>
																	) : null}
																	<DropdownMenuItem
																		onSelect={() =>
																			remove(l.id, l.title)
																		}
																		className="text-red-700 focus:text-red-700"
																	>
																		Delete
																	</DropdownMenuItem>
																</DropdownMenuContent>
															</DropdownMenu>
														</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								) : (
									<div className="px-5 pb-5">
										<EmptyState icon={FolderUp} title="No videos yet">
											Upload an MP4 or a folder with Add video.
										</EmptyState>
									</div>
								)}
							</section>

							{published.length ? (
								<section className="overflow-hidden rounded-xl border">
									<div className="flex flex-col gap-1 px-5 pb-3 pt-5">
										<h2 className="m-0 text-base font-semibold">
											Language coverage
										</h2>
										<span className="text-[13px] text-muted-foreground">
											How many of this course's {published.length} published
											videos have each language. To add one, choose Edit video
											in a video's menu.
										</span>
									</div>
									<table className="w-full border-separate border-spacing-0 text-sm">
										<thead>
											<tr>
												{[
													"Language",
													"Audio",
													"Captions",
													"Missing from",
												].map((h) => (
													<th
														key={h}
														scope="col"
														className="h-10 border-y px-5 text-start font-medium text-muted-foreground"
													>
														{h}
													</th>
												))}
											</tr>
										</thead>
										<tbody>
											{coverage.map((row) => (
												<tr key={row.code}>
													<th
														scope="row"
														className="border-b px-5 py-2.5 text-start font-medium"
													>
														{localeName(row.code as Locale)}
													</th>
													<td className="border-b px-5 py-2.5">
														{row.code === original ? (
															<span className="text-muted-foreground">
																Original in every video
															</span>
														) : (
															<Bar
																value={row.audio}
																total={published.length}
															/>
														)}
													</td>
													<td className="border-b px-5 py-2.5">
														<Bar
															value={row.captions}
															total={published.length}
														/>
													</td>
													<td className="border-b px-5 py-2.5 text-[13px] text-muted-foreground">
														{row.missing.length
															? row.missing
																	.map((l) => l.title)
																	.join(", ")
															: "—"}
													</td>
												</tr>
											))}
										</tbody>
									</table>
									<p className="m-0 px-5 py-3 text-xs text-muted-foreground">
										A video without audio in a language plays the original audio
										with that language's captions. Without captions either, it
										plays in the original language.
									</p>
								</section>
							) : null}
						</div>

						<aside className="flex flex-[1_1_300px] flex-col gap-6">
							{attention.length ? (
								<section className="flex flex-col gap-3 rounded-xl border p-5">
									<h2 className="m-0 text-base font-semibold">Needs attention</h2>
									{attention.map((a) => (
										<div
											key={a.id + a.action}
											className="flex gap-2.5 text-[13px]"
										>
											<TriangleAlert
												className="mt-px size-4 shrink-0 text-warning"
												aria-hidden="true"
											/>
											<span className="flex flex-col gap-0.5">
												<span className="font-medium">{a.title}</span>
												<span className="text-muted-foreground">
													{a.body}
												</span>
												{a.action === "publish" ? (
													<button
														type="button"
														onClick={() => setStatus(a.id, "published")}
														className="self-start font-medium underline underline-offset-2"
													>
														Publish
													</button>
												) : (
													<Link
														to={
															a.uploadId
																? `/admin/uploads/${a.uploadId}`
																: `/admin/upload?course=${d.course.id}&replace=${a.id}`
														}
														className="self-start font-medium text-foreground"
													>
														{a.uploadId
															? "Add captions"
															: "Replace video"}
													</Link>
												)}
											</span>
										</div>
									))}
								</section>
							) : null}
							<section className="flex flex-col gap-4 rounded-xl border p-5">
								<h2 className="m-0 text-base font-semibold">Where it shows</h2>
								<div
									role="radiogroup"
									aria-label="Visibility"
									className="flex flex-col gap-1.5"
								>
									{(Object.keys(VISIBILITY) as (keyof typeof VISIBILITY)[]).map(
										(v) => {
											const meta = VISIBILITY[v];
											const selected = d.course.visibility === v;
											const help = {
												public: "Listed on the academy home. Anyone can browse it.",
												link: "Not listed. Anyone with the link can watch.",
												hidden: "Only the team can see it.",
											}[v];
											return (
												// biome-ignore lint/a11y/useSemanticElements: radio cards
												<button
													key={v}
													type="button"
													role="radio"
													aria-checked={selected}
													onClick={() =>
														!selected &&
														patchCourse(
															{ visibility: v },
															`Now ${meta.label.toLowerCase()}`,
														)
													}
													className={cn(
														"flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-start",
														selected
															? "border-zinc-900 bg-zinc-50"
															: "border-zinc-200",
													)}
												>
													<meta.icon
														className="mt-0.5 size-4 shrink-0 text-zinc-600"
														aria-hidden="true"
													/>
													<span className="flex flex-col">
														<span className="text-sm font-medium">
															{meta.label}
														</span>
														<span className="text-xs text-muted-foreground">
															{help}
														</span>
													</span>
												</button>
											);
										},
									)}
								</div>
								<label className="flex items-center justify-between gap-3 border-t pt-3">
									<span className="flex flex-col">
										<span className="text-sm font-medium">
											Show newest first
										</span>
										<span className="text-xs text-muted-foreground">
											New uploads go to the top.
										</span>
									</span>
									<Switch
										checked={d.course.newestFirst}
										onCheckedChange={(v) => patchCourse({ newestFirst: v })}
									/>
								</label>
								<label className="flex flex-col gap-1.5 border-t pt-3">
									<span className="text-sm font-medium">Learning path</span>
									<select
										value={d.course.pathId ?? ""}
										onChange={(e) =>
											patchCourse({ pathId: e.target.value || null })
										}
										className="h-9 rounded-md border bg-white px-2.5 text-sm"
									>
										<option value="">None</option>
										{d.paths.map((p) => (
											<option key={p.id} value={p.id}>
												{p.title}
											</option>
										))}
									</select>
								</label>
							</section>
						</aside>
					</div>
				) : null}

				{tab === "Details" ? (
					<div className="flex flex-wrap items-start gap-6">
						<div className="flex min-w-0 max-w-2xl flex-[999_1_480px] flex-col gap-6">
							<form onSubmit={saveDetails} className="flex flex-col gap-4">
								<label className="flex flex-col gap-1.5">
									<span className="font-medium">Course title</span>
									<Input
										ref={titleRef}
										value={details.title}
										maxLength={120}
										aria-invalid={titleError || undefined}
										aria-describedby={
											titleError ? "course-title-error" : undefined
										}
										onChange={(e) => {
											setDetails({ ...details, title: e.target.value });
											if (e.target.value.trim()) setTitleError(false);
										}}
									/>
									{titleError ? (
										<span
											id="course-title-error"
											className="text-[13px] text-red-700"
										>
											Give the course a title.
										</span>
									) : null}
								</label>
								<label className="flex flex-col gap-1.5">
									<span className="font-medium">Label</span>
									<Input
										value={details.label ?? ""}
										maxLength={40}
										placeholder="Start here"
										onChange={(e) =>
											setDetails({ ...details, label: e.target.value })
										}
									/>
									<span className="text-xs text-muted-foreground">
										A short tag on the course card.
									</span>
								</label>
								<label className="flex flex-col gap-1.5">
									<span className="font-medium">Summary</span>
									<Input
										value={details.summary ?? ""}
										maxLength={300}
										onChange={(e) =>
											setDetails({ ...details, summary: e.target.value })
										}
									/>
									<span className="text-xs text-muted-foreground">
										One line for course cards and search results.
									</span>
								</label>
								<label className="flex flex-col gap-1.5">
									<span className="font-medium">Description</span>
									<Textarea
										rows={4}
										value={details.description ?? ""}
										onChange={(e) =>
											setDetails({ ...details, description: e.target.value })
										}
									/>
								</label>
								<p className="m-0 text-xs text-muted-foreground">
									These are in {localeName(original as Locale)}, the course's
									original language. Translate them in{" "}
									<Link
										to="/admin/languages"
										className="font-medium text-foreground"
									>
										Languages
									</Link>
									.
								</p>
								<div className="flex flex-wrap items-center gap-2">
									<button
										type="submit"
										className={buttonClass.primary}
										disabled={saving}
									>
										Save details
									</button>
									<button
										type="button"
										className={cn(buttonClass.ghost, "text-red-700")}
										onClick={deleteCourse}
										disabled={d.lessons.length > 0 || d.certificates > 0}
										aria-describedby={
											d.lessons.length || d.certificates
												? "delete-course-hint"
												: undefined
										}
									>
										Delete course
									</button>
									{d.certificates ? (
										<span
											id="delete-course-hint"
											className="text-[13px] text-muted-foreground"
										>
											{d.certificates === 1
												? "A learner has a certificate"
												: `${d.certificates.toLocaleString("en")} learners have certificates`}{" "}
											from this course, so it can't be deleted.{" "}
											{d.course.visibility === "hidden" ? (
												"It's hidden, and the certificates stay valid."
											) : (
												<>
													Set it to Hidden in{" "}
													<button
														type="button"
														className="font-medium text-foreground underline underline-offset-2"
														onClick={() => setTab("Videos")}
													>
														Videos
													</button>{" "}
													instead: the certificates stay valid.
												</>
											)}
										</span>
									) : d.lessons.length ? (
										<span
											id="delete-course-hint"
											className="text-[13px] text-muted-foreground"
										>
											Delete its videos first, in{" "}
											<button
												type="button"
												className="font-medium text-foreground underline underline-offset-2"
												onClick={() => setTab("Videos")}
											>
												Videos
											</button>
											.
										</span>
									) : null}
								</div>
							</form>
							<CourseAddress courseId={d.course.id} slug={d.course.slug} />
						</div>
						<aside className="max-w-sm flex-[1_1_300px]">
							<CourseCover
								courseId={d.course.id}
								url={d.coverUrl}
								fallbackUrl={d.posters[published[0]?.id] ?? null}
							/>
						</aside>
					</div>
				) : null}

				{tab === "Learners" ? <CourseLearners learners={d.learners} /> : null}
				{editing && (
					<VideoDetails
						key={editing.id}
						lesson={editing}
						close={() => setEditing(null)}
					/>
				)}
			</main>
		</>
	);
}

function VideoDetails({
	lesson,
	close,
}: {
	lesson: Route.ComponentProps["loaderData"]["lessons"][number];
	close: () => void;
}) {
	const revalidator = useRevalidator();
	const [title, setTitle] = useState(lesson.title);
	const [description, setDescription] = useState(lesson.description ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim() || saving) return;
		setSaving(true);
		setError("");
		try {
			await api(`/admin/lessons/${lesson.id}`, {
				method: "PATCH",
				body: { title: title.trim(), description: description.trim() || null },
			});
			await revalidator.revalidate();
			toast.success("Video details saved");
			close();
		} catch (e) {
			setError(
				e instanceof ApiError && e.status === 403
					? "You no longer have permission to edit this video."
					: "Couldn’t save the video details. Please try again.",
			);
			setSaving(false);
		}
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !saving) close();
			}}
		>
			<DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!saving}>
				<DialogHeader>
					<DialogTitle>Edit title and description</DialogTitle>
					<DialogDescription>
						Edit the original {localeName(lesson.originalLocale as Locale)} text.
						Translations, video files and learner progress stay the same.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={save} className="flex flex-col gap-4">
					<label className="flex flex-col gap-1.5">
						<span className="text-sm font-medium">Title</span>
						<Input
							dir="auto"
							value={title}
							required
							maxLength={140}
							onChange={(e) => setTitle(e.target.value)}
							disabled={saving}
						/>
					</label>
					<label className="flex flex-col gap-1.5">
						<span className="text-sm font-medium">Description</span>
						<Textarea
							dir="auto"
							rows={4}
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							disabled={saving}
						/>
					</label>
					<p className="m-0 text-xs text-muted-foreground">
						To change the cover, audio, captions or chapters, choose Edit video in the
						video's menu.
					</p>
					{error && (
						<p role="alert" className="m-0 text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<button
							type="button"
							onClick={close}
							disabled={saving}
							className={buttonClass.outline}
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={!title.trim() || saving}
							className={buttonClass.primary}
						>
							{saving ? "Saving…" : "Save changes"}
						</button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** What a refused save means, in words. */
const SAVE_ERRORS: Record<string, string> = {
	title_required: "Give the course a title.",
	invalid_visibility: "Pick who can see the course.",
	invalid_path: "That learning path no longer exists. Pick another.",
	not_found: "This course was deleted.",
	forbidden: "You don't have permission to change this course.",
	not_your_course: "You can only change the courses you were given.",
};

type LearnerRows = Route.ComponentProps["loaderData"]["learners"];

/** Who watched what in this course, and in which language. */
function CourseLearners({ learners }: { learners: LearnerRows }) {
	if (!learners.rows.length) {
		return (
			<EmptyState icon={Users} title="No one has watched this course yet">
				Learners show up here once they start a video, with how far they got and the
				language they watch in.
			</EmptyState>
		);
	}
	return (
		<section className="flex flex-col gap-3">
			<p className="m-0 text-sm text-muted-foreground">
				{learners.count === 1
					? "1 learner has started this course."
					: `${learners.count} learners have started this course.`}
				{learners.count > learners.rows.length
					? ` Showing the ${learners.rows.length} most recent.`
					: ""}{" "}
				<Link to="/admin/learners" className="font-medium text-foreground">
					All learners
				</Link>
			</p>
			<div className="overflow-x-auto rounded-xl border">
				<table className="w-full border-separate border-spacing-0 text-sm">
					<thead>
						<tr>
							{["Learner", "Progress", "Language", "Last watched", "Certificate"].map(
								(h) => (
									<th
										key={h}
										scope="col"
										className="h-10 whitespace-nowrap border-b bg-zinc-50 px-4 text-start text-xs font-medium text-muted-foreground"
									>
										{h}
									</th>
								),
							)}
						</tr>
					</thead>
					<tbody>
						{learners.rows.map((l) => (
							<tr key={l.id}>
								<th
									scope="row"
									className="border-b px-4 py-2.5 text-start font-normal"
								>
									<Link
										to={`/admin/learners?id=${l.id}`}
										className="flex flex-col no-underline"
									>
										<span className="font-medium text-foreground">
											{l.name || l.email}
										</span>
										{l.name ? (
											<span className="text-xs text-muted-foreground">
												{l.email}
											</span>
										) : null}
									</Link>
								</th>
								<td className="whitespace-nowrap border-b px-4 py-2.5">
									<Bar value={l.done} total={l.total} />
								</td>
								<td className="whitespace-nowrap border-b px-4 py-2.5">
									{l.locale ? localeName(l.locale as Locale) : "—"}
								</td>
								<td className="whitespace-nowrap border-b px-4 py-2.5 text-muted-foreground">
									{l.lastLabel}
								</td>
								<td className="whitespace-nowrap border-b px-4 py-2.5">
									{l.certificateId ? (
										<Pill tone="ok">Certified</Pill>
									) : l.passed ? (
										<Pill tone="ok">Passed</Pill>
									) : (
										<span className="text-muted-foreground">—</span>
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}

function Bar({ value, total }: { value: number; total: number }) {
	const pct = total ? Math.round((value / total) * 100) : 0;
	return (
		<span className="flex items-center gap-2">
			<span className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-100">
				<span
					className="block h-full rounded-full bg-zinc-900"
					style={{ width: `${pct}%` }}
				/>
			</span>
			<span className="text-[13px] tabular-nums">
				{value} / {total}
			</span>
		</span>
	);
}
