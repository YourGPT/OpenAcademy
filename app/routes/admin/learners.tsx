import { type Locale, localeName } from "@locales/index";
import { learnerDetail, learnerList } from "@server/api/growth";
import { getAppContext } from "@server/context";
import { courseScope, inScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { listCourses } from "@server/services/catalog";
import { Award, CalendarClock, Copy, Download, Mail, Search, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { data, Link, useNavigation, useRevalidator, useSearchParams } from "react-router";
import { toast } from "sonner";
import { buttonClass, EmptyState, PageTitle } from "@/components/admin/bits";
import { LocalDate } from "@/components/admin/local-date";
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
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/learners";

export async function loader({ context, request }: Route.LoaderArgs) {
	const { env, db, session } = getAppContext(context);
	const role = session?.user.role;
	if (!can(role, "learners.view")) throw data(null, { status: 403 });
	const p = new URL(request.url).searchParams;
	const query = {
		q: p.get("q") ?? "",
		source: p.get("source") ?? "all",
		lang: p.get("lang") ?? "",
		page: Number(p.get("page") ?? 1) || 1,
	};
	const courseList = listCourses(db, "en");
	const scope = courseScope(session?.user);
	const list = await learnerList(db, query, scope, courseList);
	const selectedId = p.get("id") ?? list.rows[0]?.id ?? null;
	const [selected, courses] = await Promise.all([
		selectedId ? learnerDetail(env, db, selectedId, scope, courseList) : null,
		courseList,
	]);
	return {
		...list,
		query,
		selected,
		courses: inScope(session?.user, courses, (c) => c.id).map((c) => ({
			id: c.id,
			title: c.title,
		})),
		someCourses: scope !== null,
		canExport: can(role, "exports.download"),
		canInvite: role === "owner" || role === "admin" || role === "editor",
	};
}

export function meta() {
	return [{ title: "Learners · Admin" }];
}

// Kept here, not imported from the server, so the page's browser code stays free of server modules.
const SOURCE_LABEL = {
	website: "Website",
	call: "Booked a call",
	invite: "Invited",
	link: "Share link",
} as const;

const SOURCE_TONE: Record<string, string> = {
	call: "border-blue-200 bg-blue-50 text-blue-700",
	website: "border-zinc-200 bg-white text-zinc-700",
	invite: "border-zinc-200 bg-zinc-100 text-zinc-700",
	link: "border-violet-200 bg-violet-50 text-violet-700",
};

function initials(name: string | null, email: string) {
	const words = (name ?? email.split("@")[0]).split(/[\s._-]+/).filter(Boolean);
	return words
		.slice(0, 2)
		.map((w) => w[0]?.toUpperCase())
		.join("");
}

function ago(ms: number | null) {
	if (!ms) return "Never";
	const days = Math.floor((Date.now() - ms) / 86_400_000);
	if (days < 1) return "Today";
	if (days < 2) return "Yesterday";
	if (days < 7) return `${days} days ago`;
	if (days < 14) return "1 week ago";
	if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
	return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(ms);
}

function langName(code: string) {
	try {
		return localeName(code as Locale) ?? code;
	} catch {
		return code;
	}
}

export default function Learners({ loaderData: d }: Route.ComponentProps) {
	const [params, setParams] = useSearchParams();
	const navigation = useNavigation();
	const [q, setQ] = useState(d.query.q);
	const [inviting, setInviting] = useState(false);
	const set = (patch: Record<string, string | null>) => {
		const next = new URLSearchParams(params);
		for (const [k, v] of Object.entries(patch)) {
			if (
				v === null ||
				v === "" ||
				(k === "source" && v === "all") ||
				(k === "page" && v === "1")
			)
				next.delete(k);
			else next.set(k, v);
		}
		setParams(next, { preventScrollReset: true });
	};
	useEffect(() => {
		if (q === d.query.q) return;
		const timer = setTimeout(() => set({ q, page: null, id: null }), 300);
		return () => clearTimeout(timer);
	});
	const sel = d.selected;
	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Learners" }]}
				actions={
					<>
						{d.canExport ? (
							<a href="/api/admin/learners.csv" className={buttonClass.outline}>
								<Download className="size-4" aria-hidden="true" />
								Export CSV
							</a>
						) : null}
						{d.canInvite ? (
							<button
								type="button"
								onClick={() => setInviting(true)}
								className={buttonClass.primary}
							>
								<UserPlus className="size-4" aria-hidden="true" />
								Invite learners
							</button>
						) : null}
					</>
				}
			/>
			<main className="flex flex-col gap-5 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Learners"
					sub={`${d.total.toLocaleString("en")} learner${d.total === 1 ? "" : "s"}${
						d.someCourses
							? " in your courses."
							: ". Everyone who signed in, booked a call or was invited."
					}`}
				/>
				<div className="flex flex-wrap items-center gap-2">
					<label className="relative flex-[1_1_240px]">
						<span className="sr-only">Search learners</span>
						<Search
							className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden="true"
						/>
						<Input
							value={q}
							onChange={(e) => setQ(e.target.value)}
							placeholder="Search learners"
							className="h-9 ps-9"
						/>
					</label>
					<div
						role="radiogroup"
						aria-label="Came from"
						className="inline-flex flex-wrap rounded-lg bg-zinc-100 p-0.5"
					>
						{(["all", "call", "website", "invite", "link"] as const).map((s) => (
							// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one bar of buttons.
							<button
								key={s}
								type="button"
								role="radio"
								aria-checked={d.query.source === s}
								onClick={() => set({ source: s, page: null, id: null })}
								className={cn(
									"h-8 rounded-md px-3 text-[13px] font-medium",
									d.query.source === s ? "bg-white shadow-xs" : "text-zinc-600",
								)}
							>
								{s === "all" ? "All" : SOURCE_LABEL[s]}
							</button>
						))}
					</div>
					<label className="flex items-center gap-2 text-sm">
						<span className="sr-only">Language</span>
						<select
							value={d.query.lang}
							onChange={(e) => set({ lang: e.target.value, page: null, id: null })}
							className="h-9 rounded-lg border bg-white px-2 text-sm"
						>
							<option value="">Any language</option>
							{d.languages.map((l) => (
								<option key={l} value={l}>
									{langName(l)}
								</option>
							))}
						</select>
					</label>
				</div>

				<div className="flex flex-wrap items-start gap-6">
					<section
						className={cn(
							"flex min-w-0 flex-[999_1_560px] flex-col gap-3",
							navigation.state === "loading" && "opacity-70",
						)}
					>
						{d.rows.length ? (
							<div className="overflow-x-auto rounded-xl border">
								<table className="w-full border-separate border-spacing-0 text-sm">
									<thead>
										<tr className="text-left text-muted-foreground">
											{/* Narrow screens drop the two least-used columns. */}
											{[
												["Learner", ""],
												["Came from", "max-xl:hidden"],
												["Language", ""],
												["Progress", ""],
												["Questions", "max-xl:hidden"],
												["Last active", ""],
											].map(([h, hide]) => (
												<th
													key={h}
													className={cn(
														"h-10 border-b px-4 font-medium whitespace-nowrap",
														hide,
													)}
												>
													{h}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{d.rows.map((r, i) => {
											const on = sel?.id === r.id;
											const cell = cn(
												"px-4 py-3 align-middle",
												i < d.rows.length - 1 && "border-b",
											);
											return (
												<tr key={r.id} className={cn(on && "bg-zinc-50")}>
													<th
														scope="row"
														className={cn(
															cell,
															"text-left font-normal",
														)}
													>
														<button
															type="button"
															onClick={() => set({ id: r.id })}
															aria-pressed={on}
															className="flex items-center gap-3 text-left"
														>
															<span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-xs font-semibold text-zinc-600">
																{initials(r.name, r.email)}
															</span>
															<span className="flex min-w-0 max-w-[200px] flex-col">
																<span className="truncate font-medium">
																	{r.name ??
																		r.email.split("@")[0]}
																</span>
																<span className="truncate text-xs text-muted-foreground">
																	{r.email}
																</span>
															</span>
														</button>
													</th>
													<td className={cn(cell, "max-xl:hidden")}>
														<span
															className={cn(
																"inline-flex rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
																SOURCE_TONE[r.source],
															)}
														>
															{SOURCE_LABEL[r.source]}
														</span>
													</td>
													<td className={cell} lang={r.language}>
														{langName(r.language)}
													</td>
													<td className={cell}>
														{r.course ? (
															<span className="flex flex-col">
																<span className="max-w-[180px] truncate">
																	{r.course}
																</span>
																<span className="text-xs text-muted-foreground">
																	{r.pct}%
																</span>
															</span>
														) : (
															<span className="text-muted-foreground">
																Not started
															</span>
														)}
													</td>
													<td className={cn(cell, "max-xl:hidden")}>
														{r.questions}
													</td>
													<td className={cn(cell, "whitespace-nowrap")}>
														{ago(r.lastActive)}
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						) : (
							<EmptyState title={d.total ? "No learners match" : "No learners yet"}>
								{d.total
									? "Try another search or filter."
									: d.someCourses
										? "They show here once they start one of your courses."
										: "They show here after they sign in, book a call or are invited."}
							</EmptyState>
						)}
						<div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
							<span>
								Showing {d.rows.length} of {d.matching.toLocaleString("en")}
							</span>
							<span className="flex gap-2">
								<button
									type="button"
									disabled={d.page <= 1}
									onClick={() => set({ page: String(d.page - 1), id: null })}
									className={buttonClass.outline}
								>
									Previous
								</button>
								<button
									type="button"
									disabled={d.page >= d.pages}
									onClick={() => set({ page: String(d.page + 1), id: null })}
									className={buttonClass.outline}
								>
									Next
								</button>
							</span>
						</div>
					</section>
					{sel ? <LearnerPanel learner={sel} /> : null}
				</div>
			</main>
			{inviting ? (
				<InviteDialog
					courses={d.courses}
					someCourses={d.someCourses}
					onClose={() => setInviting(false)}
				/>
			) : null}
		</>
	);
}

type Detail = NonNullable<Route.ComponentProps["loaderData"]["selected"]>;

function LearnerPanel({ learner: l }: { learner: Detail }) {
	const meeting = l.booking?.meeting;
	const when = meeting?.startsAt
		? new Intl.DateTimeFormat("en", {
				weekday: "short",
				day: "numeric",
				month: "short",
				hour: "numeric",
				minute: "2-digit",
				timeZone: meeting.timeZone ?? "UTC",
				timeZoneName: "short",
			}).format(meeting.startsAt)
		: null;
	return (
		<aside
			aria-label="Learner"
			className="flex flex-[1_1_320px] flex-col gap-4 rounded-xl border p-5"
		>
			<div className="flex items-center gap-3">
				<span className="flex size-10 items-center justify-center rounded-full bg-zinc-100 text-sm font-semibold text-zinc-600">
					{initials(l.name, l.email)}
				</span>
				<span className="flex min-w-0 flex-col">
					<span className="truncate font-semibold">
						{l.name ?? l.email.split("@")[0]}
					</span>
					<span className="truncate text-sm text-muted-foreground">{l.email}</span>
				</span>
			</div>
			<dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
				<dt className="text-muted-foreground">Came from</dt>
				<dd className="m-0">{SOURCE_LABEL[l.source]}</dd>
				<dt className="text-muted-foreground">Watches in</dt>
				<dd className="m-0" lang={l.language}>
					{langName(l.language)}
				</dd>
				<dt className="text-muted-foreground">Course emails</dt>
				<dd className="m-0">{l.newsOptIn ? "Opted in" : "Not opted in"}</dd>
				<dt className="text-muted-foreground">Watched</dt>
				<dd className="m-0">{l.minutesWatched} min</dd>
				{!l.signedIn ? (
					<>
						<dt className="text-muted-foreground">Signed in</dt>
						<dd className="m-0">Not yet</dd>
					</>
				) : null}
			</dl>
			{l.booking ? (
				<div className="flex flex-col gap-1.5 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
					<span className="flex items-center gap-2 font-medium text-blue-900">
						<CalendarClock className="size-4" aria-hidden="true" />
						{l.booking.cancelledAt ? "Call cancelled" : "Call booked"}
						{when ? ` ${when}` : ""}
						{meeting?.hostName ? ` with ${meeting.hostName}` : ""}
					</span>
					<a
						href={`/b/${l.booking.slug}`}
						target="_blank"
						rel="noreferrer"
						className="text-[13px] font-medium"
					>
						Open their pre-call page
					</a>
				</div>
			) : null}
			{l.callNotes.length ? (
				<section className="flex flex-col gap-2">
					<h3 className="m-0 text-sm font-semibold">What to cover on the call</h3>
					<ul className="m-0 flex list-none flex-col gap-2 p-0">
						{l.callNotes.map((n) => (
							<li
								key={`${n.meetingAt}-${n.sentAt}`}
								className="flex flex-col gap-1 rounded-lg border p-3 text-sm"
							>
								{l.callNotes.length > 1 && n.meetingAt ? (
									<span className="text-xs text-muted-foreground">
										Call on <LocalDate at={n.meetingAt} time />
									</span>
								) : null}
								{n.topics.length ? <span>{n.topics.join(", ")}</span> : null}
								{n.teamSize ? <span>Team size: {n.teamSize}</span> : null}
								{n.note ? (
									<p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
										<bdi>{n.note}</bdi>
									</p>
								) : null}
							</li>
						))}
					</ul>
				</section>
			) : null}
			<section className="flex flex-col gap-2">
				<h3 className="m-0 text-sm font-semibold">Courses</h3>
				{l.courses.length ? (
					<ul className="m-0 flex list-none flex-col gap-2.5 p-0">
						{l.courses.map((c) => (
							<li key={c.id} className="flex flex-col gap-1">
								<span className="flex justify-between gap-3 text-sm">
									<span className="truncate">{c.title}</span>
									<span className="text-muted-foreground">{c.pct}%</span>
								</span>
								<span className="h-1.5 overflow-hidden rounded-full bg-zinc-100">
									<span
										className="block h-full rounded-full bg-zinc-900"
										style={{ width: `${c.pct}%` }}
									/>
								</span>
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 text-sm text-muted-foreground">Hasn't started a course.</p>
				)}
			</section>
			<section className="flex flex-col gap-2">
				<h3 className="m-0 text-sm font-semibold">Certificate</h3>
				{l.certificates.length ? (
					l.certificates.map((c) => (
						<span
							key={c.id}
							className="flex items-center justify-between gap-2 text-sm"
						>
							<span className="flex items-center gap-2">
								<Award className="size-4 text-amber-700" aria-hidden="true" />
								<span className="font-mono text-[13px] text-amber-800">{c.id}</span>
							</span>
							<a
								href={`/verify/${c.id}`}
								target="_blank"
								rel="noreferrer"
								className="text-[13px] font-medium"
							>
								View
							</a>
						</span>
					))
				) : (
					<span className="text-sm text-muted-foreground">Not yet</span>
				)}
			</section>
			<section className="flex flex-col gap-2">
				<h3 className="m-0 text-sm font-semibold">Asked the tutor</h3>
				{l.questions.length ? (
					<ul className="m-0 flex list-none flex-col gap-2 p-0">
						{l.questions.map((q) => (
							<li
								key={q.question}
								className="flex flex-col rounded-lg bg-zinc-50 px-3 py-2 text-sm"
							>
								<span>{q.question}</span>
								{q.where ? (
									<span className="text-xs text-muted-foreground">{q.where}</span>
								) : null}
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 text-sm text-muted-foreground">No questions yet.</p>
				)}
			</section>
			<div className="flex flex-wrap gap-2 border-t pt-4">
				<a href={`mailto:${l.email}`} className={buttonClass.outline}>
					<Mail className="size-4" aria-hidden="true" />
					Email
				</a>
				{l.booking ? (
					<button
						type="button"
						onClick={async () => {
							await navigator.clipboard.writeText(l.booking!.url);
							toast.success("Their link is copied");
						}}
						className={buttonClass.outline}
					>
						<Copy className="size-4" aria-hidden="true" />
						Copy their link
					</button>
				) : null}
				<Link to={`/admin/audiences`} className={cn(buttonClass.ghost, "ms-auto")}>
					Audiences
				</Link>
			</div>
		</aside>
	);
}

function InviteDialog({
	courses,
	someCourses,
	onClose,
}: {
	courses: { id: string; title: string }[];
	someCourses: boolean;
	onClose: () => void;
}) {
	const revalidator = useRevalidator();
	const [emails, setEmails] = useState("");
	const [courseId, setCourseId] = useState("");
	const [busy, setBusy] = useState(false);
	async function send() {
		setBusy(true);
		try {
			const res = await api<{
				invited: number;
				emailed: number;
				emailOff: boolean;
				bad: string[];
			}>("/admin/learners/invite", { body: { emails, courseId } });
			toast.success(
				`Invited ${res.invited}${res.emailOff ? ". No email went out: “Learner invite” is off under Settings › Emails." : res.emailed < res.invited ? `. ${res.invited - res.emailed} emails weren't delivered. See Settings › Emails.` : "."}${res.bad.length ? ` Skipped: ${res.bad.join(", ")}` : ""}`,
			);
			await revalidator.revalidate();
			onClose();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "no_emails"
					? "Add at least one valid email address."
					: "Couldn't send the invites.",
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Invite learners</DialogTitle>
					<DialogDescription>
						Each person gets a short email with a link. They sign in with their email
						when they open it. Up to 100 at a time.
						{someCourses
							? " They show in your list once they start one of your courses."
							: ""}
					</DialogDescription>
				</DialogHeader>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Email addresses</span>
					<Textarea
						value={emails}
						onChange={(e) => setEmails(e.target.value)}
						rows={5}
						placeholder="ana@example.com, rahul@example.com"
						className="field-sizing-fixed h-32"
					/>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Start them on</span>
					<select
						value={courseId}
						onChange={(e) => setCourseId(e.target.value)}
						className="h-9 rounded-lg border bg-white px-2 text-sm"
					>
						<option value="">The home page</option>
						{courses.map((c) => (
							<option key={c.id} value={c.id}>
								{c.title}
							</option>
						))}
					</select>
				</label>
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Cancel
					</button>
					<button
						type="button"
						onClick={send}
						disabled={busy || !emails.trim()}
						className={buttonClass.primary}
					>
						Send invites
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
