import { LOCALES, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { inScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { listCourses } from "@server/services/catalog";
import { ExternalLink, FolderUp, MonitorPlay, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { data, Link, useNavigate } from "react-router";
import { toast } from "sonner";
import {
	buttonClass,
	CourseStatus,
	EmptyState,
	formatDuration,
	LangChips,
	PageTitle,
	VisibilityLabel,
} from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/courses";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "courses.edit")) throw data(null, { status: 403 });
	return {
		courses: inScope(session?.user, await listCourses(db, "en"), (c) => c.id),
		defaultLocale: site.defaultLocale,
		canUpload: can(session?.user.role, "videos.publish"),
	};
}

export function meta() {
	return [{ title: "Courses · Admin" }];
}

const FILTERS = ["All", "Published", "Drafts"] as const;

export default function Courses({ loaderData }: Route.ComponentProps) {
	const navigate = useNavigate();
	const [q, setQ] = useState("");
	const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
	const [creating, setCreating] = useState(false);
	const [title, setTitle] = useState("");
	const [original, setOriginal] = useState<string>(loaderData.defaultLocale);
	const [saving, setSaving] = useState(false);

	const rows = useMemo(
		() =>
			loaderData.courses.filter((c) => {
				if (filter === "Published" && (c.publishedCount === 0 || c.visibility === "hidden"))
					return false;
				if (filter === "Drafts" && c.publishedCount > 0) return false;
				return !q.trim() || c.title.toLowerCase().includes(q.trim().toLowerCase());
			}),
		[loaderData.courses, filter, q],
	);

	async function createCourse(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		setSaving(true);
		try {
			const res = await api<{ id: string }>("/admin/courses", {
				body: { title, originalLocale: original },
			});
			navigate(`/admin/courses/${res.id}`);
		} catch {
			toast.error("Couldn't create the course.");
			setSaving(false);
		}
	}

	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Courses" }]}
				actions={
					<Link
						to="/"
						target="_blank"
						className={cn(buttonClass.outline, "h-8 text-[13px]")}
					>
						View portal
						<ExternalLink className="size-3.5" aria-hidden="true" />
					</Link>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pb-12 pt-7 max-sm:px-4">
				<PageTitle
					title="Courses"
					sub="Each course is a list of videos. Every video is one uploaded folder."
					actions={
						<>
							{loaderData.canUpload && loaderData.courses.length ? (
								<Link to="/admin/upload" className={buttonClass.outline}>
									<FolderUp className="size-4" aria-hidden="true" />
									Upload video
								</Link>
							) : null}
							<button
								type="button"
								className={buttonClass.primary}
								onClick={() => setCreating(true)}
							>
								<Plus className="size-4" aria-hidden="true" />
								New course
							</button>
						</>
					}
				/>

				{loaderData.courses.length ? (
					<>
						<div className="flex flex-wrap items-center gap-3">
							<label className="relative flex min-w-60 max-w-sm flex-1 items-center">
								<Search
									className="absolute start-3 size-4 text-muted-foreground"
									aria-hidden="true"
								/>
								<span className="sr-only">Search courses</span>
								<Input
									value={q}
									onChange={(e) => setQ(e.target.value)}
									placeholder="Search courses"
									className="h-9 rounded-lg ps-9"
								/>
							</label>
							<div
								role="tablist"
								aria-label="Status"
								className="flex gap-0.5 rounded-lg bg-zinc-100 p-[3px]"
							>
								{FILTERS.map((f) => (
									<button
										key={f}
										type="button"
										role="tab"
										aria-selected={filter === f}
										onClick={() => setFilter(f)}
										className={cn(
											"h-7 rounded-md px-3 text-[13px] font-medium",
											filter === f
												? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
												: "text-zinc-500",
										)}
									>
										{f}
									</button>
								))}
							</div>
							<span className="flex items-center gap-3 text-xs text-muted-foreground max-md:hidden">
								<span className="flex items-center gap-1.5">
									<LangChips items={[{ code: "es", every: true }]} size="xs" />
									Audio in every video
								</span>
								<span className="flex items-center gap-1.5">
									<LangChips items={[{ code: "es", every: false }]} size="xs" />
									In some videos
								</span>
							</span>
						</div>
						<div className="overflow-x-auto rounded-xl border">
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr className="text-start">
										{[
											"Course",
											"Videos",
											"Languages",
											"Visibility",
											"Status",
										].map((h) => (
											<th
												key={h}
												scope="col"
												className="h-10 border-b px-4 text-start font-medium text-muted-foreground"
											>
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{rows.map((c, i) => (
										<tr key={c.id} className="hover:bg-zinc-50">
											<th
												scope="row"
												className={cn(
													"px-4 py-3 text-start font-normal",
													i < rows.length - 1 && "border-b",
												)}
											>
												<Link
													to={`/admin/courses/${c.id}`}
													className="flex items-center gap-3 text-foreground no-underline"
												>
													<span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600">
														<MonitorPlay
															className="size-4"
															aria-hidden="true"
														/>
													</span>
													<span className="flex min-w-0 flex-col">
														<span className="truncate font-medium">
															{c.title}
														</span>
														<span className="truncate text-xs text-muted-foreground">
															{[
																c.label,
																c.durationSec
																	? formatDuration(c.durationSec)
																	: null,
																c.newestFirst
																	? "Newest first"
																	: null,
															]
																.filter(Boolean)
																.join(" · ") || c.slug}
														</span>
													</span>
												</Link>
											</th>
											<td
												className={cn(
													"px-4 py-3",
													i < rows.length - 1 && "border-b",
												)}
											>
												{c.lessonCount}
											</td>
											<td
												className={cn(
													"px-4 py-3",
													i < rows.length - 1 && "border-b",
												)}
											>
												<LangChips items={c.languages} />
											</td>
											<td
												className={cn(
													"px-4 py-3",
													i < rows.length - 1 && "border-b",
												)}
											>
												<VisibilityLabel value={c.visibility} />
											</td>
											<td
												className={cn(
													"px-4 py-3",
													i < rows.length - 1 && "border-b",
												)}
											>
												<span className="flex flex-col items-start gap-1">
													<CourseStatus
														published={c.publishedCount > 0}
														visibility={c.visibility}
													/>
													{c.inReview ? (
														<span className="text-xs text-amber-800">
															{c.inReview}{" "}
															{c.inReview === 1 ? "video" : "videos"}{" "}
															in review
														</span>
													) : null}
												</span>
											</td>
										</tr>
									))}
									{!rows.length ? (
										<tr>
											<td
												colSpan={5}
												className="px-4 py-8 text-center text-muted-foreground"
											>
												No courses match.
											</td>
										</tr>
									) : null}
								</tbody>
							</table>
						</div>
					</>
				) : (
					<EmptyState icon={MonitorPlay} title="No courses yet">
						Create a course, then upload its first video folder.
					</EmptyState>
				)}
			</main>

			<Dialog open={creating} onOpenChange={setCreating}>
				<DialogContent className="sm:max-w-md">
					<form onSubmit={createCourse} className="flex flex-col gap-4">
						<DialogHeader>
							<DialogTitle>New course</DialogTitle>
							<DialogDescription>
								It starts hidden. Add videos, then make it public.
							</DialogDescription>
						</DialogHeader>
						<label className="flex flex-col gap-1.5">
							<span className="font-medium">Title</span>
							<Input
								value={title}
								onChange={(e) => setTitle(e.target.value)}
								maxLength={120}
								autoFocus
							/>
						</label>
						<label className="flex flex-col gap-1.5">
							<span className="font-medium">Original language</span>
							<select
								value={original}
								onChange={(e) => setOriginal(e.target.value)}
								className="h-9 rounded-md border bg-white px-2.5 text-sm"
							>
								{LOCALES.map((l) => (
									<option key={l} value={l}>
										{localeName(l)}
									</option>
								))}
							</select>
							<span className="text-xs text-muted-foreground">
								The language spoken in its videos.
							</span>
						</label>
						<DialogFooter>
							<button
								type="button"
								className={buttonClass.ghost}
								onClick={() => setCreating(false)}
							>
								Cancel
							</button>
							<button
								type="submit"
								className={buttonClass.primary}
								disabled={saving || !title.trim()}
							>
								Create course
							</button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}
