import { certificates as certificatesTable } from "@db/schema";
import { isLocale, type Locale, translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { signMediaUrl } from "@server/lib/media";
import { getCourse, lessonProgress, listCourses } from "@server/services/catalog";
import { certificateStatus } from "@server/services/certificates";
import { desc, eq } from "drizzle-orm";
import { Award, BadgeCheck, Download, LogOut, PlayCircle, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, redirect, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { formatTime } from "@/components/player/video-player";
import { SiteHeader } from "@/components/site-header";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useTimeZone } from "@/hooks/use-time-zone";
import { ApiError, api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import type { RootData } from "@/root";
import type { Route } from "./+types/my-learning";

export async function loader({ params, context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	if (!session) {
		const next = localizedPath("/my-learning", locale, site.defaultLocale);
		throw redirect(
			`${localizedPath("/sign-in", locale, site.defaultLocale)}?next=${encodeURIComponent(next)}`,
		);
	}
	const courses = await listCourses(db, locale);
	const going: {
		course: string;
		courseTitle: string;
		lesson: string;
		title: string;
		positionSec: number;
		done: number;
		total: number;
		posterUrl: string | null;
		at: number;
	}[] = [];
	const completed: { course: string; title: string; total: number; finishedAt: string | null }[] =
		[];
	let watchedSec = 0;
	let videosDone = 0;
	for (const c of courses) {
		const detail = await getCourse(db, { id: c.id }, locale);
		const published = detail?.lessons.filter((l) => l.status === "published") ?? [];
		if (!published.length) continue;
		const progress = await lessonProgress(
			db,
			session.user.id,
			published.map((l) => l.id),
		);
		if (!progress.size) continue;
		const done = published.filter((l) => progress.get(l.id)?.completedAt);
		videosDone += done.length;
		for (const p of progress.values()) watchedSec += p.watchedSec;
		if (done.length === published.length) {
			const last = Math.max(...done.map((l) => progress.get(l.id)!.completedAt!.getTime()));
			completed.push({
				course: c.slug,
				title: c.title,
				total: published.length,
				finishedAt: new Date(last).toISOString(),
			});
			continue;
		}
		const inProgress = published
			.map((l) => ({ l, p: progress.get(l.id) }))
			.filter((x) => x.p && !x.p.completedAt)
			.sort((a, b) => (b.p!.updatedAt?.getTime() ?? 0) - (a.p!.updatedAt?.getTime() ?? 0))[0];
		const next = inProgress?.l ?? published.find((l) => !progress.get(l.id)?.completedAt)!;
		const cover = c.coverKey ?? next.posterKey;
		going.push({
			course: c.slug,
			courseTitle: c.title,
			lesson: next.slug,
			title: next.title,
			positionSec: inProgress?.p?.positionSec ?? 0,
			done: done.length,
			total: published.length,
			posterUrl: cover ? await signMediaUrl(env, db, cover) : null,
			at: inProgress?.p?.updatedAt?.getTime() ?? 0,
		});
	}
	going.sort((a, b) => b.at - a.at);
	const titles = new Map(courses.map((c) => [c.id, { slug: c.slug, title: c.title }]));
	const certs = (
		await db
			.select()
			.from(certificatesTable)
			.where(eq(certificatesTable.userId, session.user.id))
			.orderBy(desc(certificatesTable.issuedAt))
			.all()
	).map((c) => ({
		id: c.id,
		course: titles.get(c.courseId)?.title ?? "",
		pct: c.total ? Math.round(((c.score ?? 0) / c.total) * 100) : 0,
		issuedAt: c.issuedAt.toISOString(),
		status: certificateStatus(c),
	}));
	return { going, completed, watchedSec, videosDone, locale, certificates: certs };
}

export function meta({ matches }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root) return [];
	return [
		{ title: `${translate(root.locale, "myLearning.title")} · ${root.site.name}` },
		{ name: "robots", content: "noindex" },
	];
}

/** My learning: progress, certificates, data export and account deletion. */
export default function MyLearning({ loaderData: d }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const { user, site } = useRootData();
	const [news, setNews] = useState(user?.newsOptIn ?? false);
	const [deleting, setDeleting] = useState(false);
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState(false);
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const hours = Math.floor(d.watchedSec / 3600);
	const minutes = Math.round((d.watchedSec % 3600) / 60);
	const timeZone = useTimeZone();
	const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone });

	async function toggleNews(value: boolean) {
		setNews(value);
		await api("/me", { method: "PATCH", body: { newsOptIn: value } }).catch(() => {
			setNews(!value);
			toast.error(t("signIn.errors.generic"));
		});
	}

	async function signOut() {
		await api("/auth/sign-out", { method: "POST" }).catch(() => {});
		navigate(path("/"));
		void revalidator.revalidate();
	}

	async function deleteAccount(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			await api("/me/delete", { body: { confirm } });
			toast(t("myLearning.deleted"));
			setDeleting(false);
			navigate(path("/"));
			void revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "last_owner"
					? t("myLearning.lastOwner")
					: error instanceof ApiError && error.code === "confirm_with_email"
						? t("myLearning.confirmMismatch")
						: t("signIn.errors.generic"),
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<SiteHeader />
			<main className="mx-auto flex max-w-[1200px] flex-col gap-8 px-8 py-10 max-sm:px-4">
				<div className="flex flex-wrap items-end justify-between gap-4">
					<div className="flex flex-col gap-1">
						<h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">
							{t("myLearning.title")}
						</h1>
						<span dir="ltr" className="text-sm text-muted-foreground rtl:text-right">
							{user?.email}
						</span>
					</div>
					<dl className="m-0 flex gap-8">
						{[
							[
								t("myLearning.watched"),
								hours
									? t("myLearning.hoursMinutes", { h: hours, m: minutes })
									: t("home.minutes", { count: minutes }),
							],
							[t("myLearning.videosDone"), String(d.videosDone)],
							[
								t("account.certificates"),
								String(d.certificates.filter((c) => c.status === "valid").length),
							],
						].map(([label, value]) => (
							<div key={label} className="flex flex-col">
								<dt className="text-xs text-muted-foreground">{label}</dt>
								<dd className="m-0 text-xl font-semibold">{value}</dd>
							</div>
						))}
					</dl>
				</div>

				<div className="flex flex-wrap items-start gap-8">
					<div className="flex min-w-0 flex-[999_1_560px] flex-col gap-8">
						<section className="flex flex-col gap-3">
							<h2 className="m-0 text-lg font-semibold">
								{t("myLearning.continueTitle")}
							</h2>
							{d.going.length ? (
								<div className="grid grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))] gap-4">
									{d.going.map((g) => (
										<Link
											key={g.course}
											to={path(`/courses/${g.course}/${g.lesson}`)}
											className="flex flex-col overflow-hidden rounded-xl border text-foreground no-underline hover:shadow-sm"
										>
											{g.posterUrl ? (
												<img
													src={g.posterUrl}
													alt=""
													className="aspect-video w-full object-cover"
												/>
											) : (
												<span className="aspect-video w-full bg-[linear-gradient(135deg,#18181B,#1E3A8A)]" />
											)}
											<span className="flex flex-col gap-1.5 p-4">
												<span className="text-xs text-muted-foreground">
													{g.courseTitle}
												</span>
												<span className="font-semibold leading-snug">
													{g.title}
												</span>
												<span className="h-1 overflow-hidden rounded-full bg-zinc-100">
													<span
														className="block h-full bg-zinc-900"
														style={{
															width: `${Math.round((g.done / g.total) * 100)}%`,
														}}
													/>
												</span>
												<span className="flex items-center justify-between text-xs text-muted-foreground">
													<span>
														{t("lesson.progress", {
															done: g.done,
															total: g.total,
														})}
													</span>
													<span className="flex items-center gap-1 font-medium text-foreground">
														<PlayCircle
															className="size-3.5"
															aria-hidden="true"
														/>
														{g.positionSec
															? `${t("myLearning.resume")} ${formatTime(g.positionSec)}`
															: t("myLearning.resume")}
													</span>
												</span>
											</span>
										</Link>
									))}
								</div>
							) : (
								<p className="m-0 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
									{t(
										d.completed.length
											? "myLearning.caughtUp"
											: "myLearning.empty",
									)}{" "}
									<Link
										to={`${path("/")}#courses`}
										className="font-medium text-foreground"
									>
										{t("home.browse")}
									</Link>
								</p>
							)}
						</section>

						<section id="certificates" className="flex flex-col gap-3">
							<h2 className="m-0 text-lg font-semibold">
								{t("account.certificates")}
							</h2>
							{d.certificates.length ? (
								<ul className="m-0 flex list-none flex-col overflow-hidden rounded-xl border p-0">
									{d.certificates.map((c, i) => (
										<li key={c.id} className={i > 0 ? "border-t" : undefined}>
											<Link
												to={path(`/certificates/${c.id}`)}
												className="flex items-center gap-4 px-4 py-3.5 text-foreground no-underline hover:bg-zinc-50"
											>
												<span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-amber-50 text-amber-700">
													<Award
														className="size-[18px]"
														aria-hidden="true"
													/>
												</span>
												<span className="flex min-w-0 flex-1 flex-col">
													<span className="font-medium">{c.course}</span>
													<span className="text-xs text-muted-foreground">
														<span dir="ltr" className="font-mono">
															{c.id}
														</span>
														{` · ${dateFormat.format(new Date(c.issuedAt))} · ${c.pct}%`}
													</span>
												</span>
												{c.status === "valid" ? (
													<BadgeCheck
														className="size-4 text-success"
														aria-hidden="true"
													/>
												) : (
													<span className="rounded-full border border-red-200 bg-red-50 px-2 text-xs text-red-700">
														{t(
															c.status === "revoked"
																? "verify.revokedTitle"
																: "verify.expiredTitle",
														)}
													</span>
												)}
												<span className="text-sm font-medium">
													{t("myLearningCerts.view")}
												</span>
											</Link>
										</li>
									))}
								</ul>
							) : (
								<p className="m-0 flex items-center gap-3 rounded-xl border p-5 text-sm text-zinc-600">
									<Award
										className="size-5 shrink-0 text-zinc-400"
										aria-hidden="true"
									/>
									{t("myLearning.certificatesEmpty")}
								</p>
							)}
						</section>

						{d.completed.length ? (
							<section className="flex flex-col gap-3">
								<h2 className="m-0 text-lg font-semibold">
									{t("myLearning.completedTitle")}
								</h2>
								<table className="w-full border-separate border-spacing-0 overflow-hidden rounded-xl border text-sm">
									<thead>
										<tr>
											{[
												t("myLearning.colCourse"),
												t("myLearning.colVideos"),
												t("myLearning.colFinished"),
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
										{d.completed.map((c) => (
											<tr key={c.course}>
												<th
													scope="row"
													className="px-4 py-3 text-start font-medium"
												>
													<Link
														to={path(`/courses/${c.course}`)}
														className="text-foreground"
													>
														{c.title}
													</Link>
												</th>
												<td className="px-4 py-3">
													{c.total} / {c.total}
												</td>
												<td className="px-4 py-3">
													{c.finishedAt
														? dateFormat.format(new Date(c.finishedAt))
														: "—"}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</section>
						) : null}
					</div>

					<aside className="flex flex-[1_1_300px] flex-col gap-4 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">
							{t("myLearning.accountTitle")}
						</h2>
						<div className="flex items-center justify-between gap-3 text-sm">
							<span className="flex flex-col">
								<span className="text-xs text-muted-foreground">
									{t("signIn.email")}
								</span>
								<span dir="ltr" className="font-medium rtl:text-right">
									{user?.email}
								</span>
							</span>
							<span className="flex items-center gap-1 text-xs text-success">
								<BadgeCheck className="size-3.5" aria-hidden="true" />
								{t("myLearning.verified")}
							</span>
						</div>
						<label className="flex items-center justify-between gap-3 border-t pt-4 text-sm">
							<span className="flex flex-col">
								<span className="font-medium">{t("account.courseNews")}</span>
								<span className="text-xs text-muted-foreground">
									{t("myLearning.newsHelp")}
								</span>
							</span>
							<Switch checked={news} onCheckedChange={toggleNews} />
						</label>
						<div className="flex flex-col gap-1 border-t pt-4">
							<a
								href="/api/me/export"
								className="flex h-9 items-center gap-2 rounded-lg px-2 text-sm text-foreground no-underline hover:bg-zinc-100"
							>
								<Download className="size-4" aria-hidden="true" />
								{t("myLearning.downloadData")}
							</a>
							<button
								type="button"
								onClick={signOut}
								className="flex h-9 items-center gap-2 rounded-lg px-2 text-start text-sm hover:bg-zinc-100"
							>
								<LogOut className="size-4 rtl:rotate-180" aria-hidden="true" />
								{t("common.signOut")}
							</button>
							<button
								type="button"
								onClick={() => setDeleting(true)}
								className="flex h-9 items-center gap-2 rounded-lg px-2 text-start text-sm text-red-700 hover:bg-red-50"
							>
								<Trash2 className="size-4" aria-hidden="true" />
								{t("myLearning.deleteAccount")}
							</button>
						</div>
					</aside>
				</div>
			</main>

			<Dialog open={deleting} onOpenChange={setDeleting}>
				<DialogContent className="sm:max-w-md">
					<form onSubmit={deleteAccount} className="flex flex-col gap-4">
						<DialogHeader>
							<DialogTitle>{t("myLearning.deleteTitle")}</DialogTitle>
							<DialogDescription>{t("myLearning.deleteBody")}</DialogDescription>
						</DialogHeader>
						<label className="flex flex-col gap-1.5">
							<span className="text-sm font-medium">
								{t("myLearning.deleteConfirmLabel")}
							</span>
							<Input
								dir="ltr"
								value={confirm}
								onChange={(e) => setConfirm(e.target.value)}
								placeholder={user?.email}
								autoComplete="off"
							/>
						</label>
						<DialogFooter>
							<button
								type="button"
								onClick={() => setDeleting(false)}
								className="h-9 rounded-lg px-3 text-sm font-medium hover:bg-zinc-100"
							>
								{t("myLearning.cancel")}
							</button>
							<button
								type="submit"
								disabled={
									busy ||
									confirm.trim().toLowerCase() !== user?.email.toLowerCase()
								}
								className="h-9 rounded-lg bg-red-700 px-3.5 text-sm font-medium text-white disabled:opacity-50"
							>
								{t("myLearning.deleteAccount")}
							</button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}
