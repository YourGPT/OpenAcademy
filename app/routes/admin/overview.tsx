import { type Locale, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { readTogether } from "@server/db";
import { courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { overview } from "@server/services/analytics";
import { getSetupGaps } from "@server/services/status";
import { ArrowRight, ArrowUpRight, CircleAlert, TriangleAlert } from "lucide-react";
import { data, Link, useSearchParams } from "react-router";
import { buttonClass } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/shell";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/overview";

interface Attention {
	text: string;
	action: string;
	to: string;
	tone: "warn" | "error";
}

export async function loader({ context, request }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	// Child loaders run alongside the layout's, so each one checks access itself.
	if (!can(session?.user.role, "reports.view")) throw data(null, { status: 403 });
	const asked = Number(new URL(request.url).searchParams.get("days"));
	const days = [7, 30, 90].includes(asked) ? asked : 30;
	const [stats, gaps, [review, noCaptions, extra, failing]] = await Promise.all([
		overview(db, days, courseScope(session?.user)),
		getSetupGaps(env, db),
		readTogether<
			[
				{
					slug: string;
					upload_id: string | null;
					course_id: string;
					title: string | null;
				}[],
				{ slug: string; course_id: string }[],
				{ locale: string; n: number }[],
				{ name: string; last_status: string }[],
			]
		>(
			db,
			[
				`SELECT l.slug, l.upload_id, l.course_id, (SELECT t.title FROM lesson_translations t WHERE t.lesson_id = l.id AND t.locale = l.original_locale) AS title
				 FROM lessons l WHERE l.status = 'review' ORDER BY l.created_at DESC LIMIT 3`,
			],
			[
				`SELECT l.slug, l.course_id FROM lessons l WHERE l.status = 'published'
				 AND NOT EXISTS (SELECT 1 FROM lesson_media m WHERE m.lesson_id = l.id AND m.kind = 'captions' AND m.locale = l.original_locale)
				 AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.id = l.upload_id AND json_extract(u.manifest, '$.noSpeech') = 1) LIMIT 3`,
			],
			[
				"SELECT locale, COUNT(DISTINCT lesson_id) AS n FROM lesson_media WHERE locale IS NOT NULL GROUP BY locale",
			],
			[
				"SELECT name, last_status FROM audiences WHERE enabled = 1 AND last_status LIKE 'failed%' LIMIT 3",
			],
		),
	]);

	// What needs the admin: setup gaps first, then content.
	const attention: Attention[] = [];
	const canSystem = can(session?.user.role, "system.manage");
	for (const s of gaps.services) {
		attention.push({
			text: `${s.name}: ${s.detail ?? s.status}`,
			action: canSystem ? "Settings" : "",
			to: "/admin/settings/system",
			tone: s.tone === "error" ? "error" : "warn",
		});
	}
	if (gaps.widget) {
		attention.push({
			text: `Course tutor: ${gaps.widget.value}`,
			action: "Course tutor",
			to: "/admin/tutor",
			tone: "warn",
		});
	}
	for (const r of review) {
		attention.push({
			text: `${r.title ?? r.slug} is waiting for review.`,
			action: "Open review",
			to: r.upload_id ? `/admin/uploads/${r.upload_id}` : `/admin/courses/${r.course_id}`,
			tone: "warn",
		});
	}
	for (const r of noCaptions) {
		attention.push({
			text: `${r.slug} has no captions in its original language, so the tutor and search can't read it.`,
			action: "Open course",
			to: `/admin/courses/${r.course_id}`,
			tone: "warn",
		});
	}
	for (const l of extra) {
		if (!(site.locales as string[]).includes(l.locale)) {
			let name = l.locale;
			try {
				name = localeName(l.locale as Locale) ?? l.locale;
			} catch {}
			attention.push({
				text: `${name} is off, but ${l.n} video${l.n === 1 ? " has" : "s have"} it.`,
				action: "Languages",
				to: "/admin/languages",
				tone: "warn",
			});
		}
	}
	for (const a of failing) {
		attention.push({
			text: `The audience “${a.name}” couldn't be sent: ${a.last_status.replace(/^failed: /, "")}`,
			action: "Audiences",
			to: "/admin/audiences",
			tone: "error",
		});
	}
	return {
		...stats,
		attention: attention.slice(0, 8),
		someCourses: courseScope(session?.user) !== null,
	};
}

export function meta() {
	return [{ title: "Overview · Admin" }];
}

function Change({ value }: { value: number | null }) {
	if (value === null)
		return <span className="text-xs text-muted-foreground">Active in the period</span>;
	return (
		<span
			className={cn(
				"text-xs",
				value > 0 ? "text-success" : value < 0 ? "text-red-700" : "text-muted-foreground",
			)}
		>
			{value > 0 ? "+" : ""}
			{value}% vs the previous period
		</span>
	);
}

function langName(code: string) {
	try {
		return localeName(code as Locale) ?? code;
	} catch {
		return code;
	}
}

export default function Overview({ loaderData: d }: Route.ComponentProps) {
	const [, setParams] = useSearchParams();
	const max = Math.max(1, ...d.series.map((s) => s.n));
	const calls = d.calls;
	const pctOf = (n: number) =>
		calls.bookings ? `${Math.round((n / calls.bookings) * 100)}%` : "—";
	const kpis: [string, string, React.ReactNode][] = [
		[
			"Learners",
			d.learners.value.toLocaleString("en"),
			<Change key="c" value={d.learners.change} />,
		],
		[
			"Videos watched",
			d.videos.value.toLocaleString("en"),
			<span key="v" className="text-xs text-muted-foreground">
				Watched past the halfway mark
			</span>,
		],
		[
			"Course completion",
			d.completion === null ? "—" : `${d.completion}%`,
			<span key="p" className="text-xs text-muted-foreground">
				Of learners who started a course
			</span>,
		],
		[
			"Tutor questions",
			d.questions.value.toLocaleString("en"),
			<span key="q" className="text-xs text-muted-foreground">
				Asked beside the videos
			</span>,
		],
	];
	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Overview" }]}
				actions={
					<div
						role="radiogroup"
						aria-label="Period"
						className="inline-flex rounded-lg bg-zinc-100 p-0.5"
					>
						{[7, 30, 90].map((n) => (
							// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one bar of buttons.
							<button
								key={n}
								type="button"
								role="radio"
								aria-checked={d.days === n}
								onClick={() =>
									setParams(n === 30 ? {} : { days: String(n) }, {
										preventScrollReset: true,
									})
								}
								className={cn(
									"h-7 rounded-md px-2.5 text-[13px] font-medium",
									d.days === n ? "bg-white shadow-xs" : "text-zinc-600",
								)}
							>
								Last {n} days
							</button>
						))}
					</div>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<div className="flex flex-col gap-1">
					<h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">Overview</h1>
					{d.someCourses ? (
						<p className="m-0 text-sm text-muted-foreground">
							These numbers count only your courses.
						</p>
					) : null}
				</div>
				<dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
					{kpis.map(([t, v, sub]) => (
						<div key={t} className="flex flex-col gap-1 rounded-xl border p-4">
							<dt className="text-sm text-muted-foreground">{t}</dt>
							<dd className="m-0 text-2xl font-semibold tracking-[-0.02em]">{v}</dd>
							{sub}
						</div>
					))}
				</dl>

				<div className="flex flex-wrap items-stretch gap-6">
					<section className="flex min-w-0 flex-[999_1_480px] flex-col gap-4 rounded-xl border p-5">
						<div className="flex items-baseline justify-between gap-3">
							<h2 className="m-0 text-base font-semibold">Videos watched per day</h2>
							<span className="text-xs text-muted-foreground">
								Last {d.days} days
							</span>
						</div>
						<div
							role="img"
							aria-label={`Videos watched per day over the last ${d.days} days, at most ${max} in a day`}
							className="flex h-[180px] items-end gap-[3px]"
						>
							{d.series.map((s, i) => (
								<span
									key={s.day}
									title={`${s.day}: ${s.n}`}
									className={cn(
										"min-w-0 flex-1 rounded-t-[3px]",
										s.n === 0
											? "bg-zinc-200"
											: i === d.series.length - 1
												? "bg-blue-600"
												: "bg-zinc-900",
									)}
									style={{
										height: `${Math.max(2, Math.round((s.n / max) * 180))}px`,
									}}
								/>
							))}
						</div>
						<div className="flex justify-between text-xs text-muted-foreground">
							<span>{d.days} days ago</span>
							<span>Today</span>
						</div>
					</section>
					<section className="flex flex-[1_1_260px] flex-col gap-3 rounded-xl border p-5">
						<div className="flex flex-col gap-0.5">
							<h2 className="m-0 text-base font-semibold">Learners by language</h2>
							<span className="text-xs text-muted-foreground">
								The language they watched in
							</span>
						</div>
						{d.languages.length ? (
							<ul className="m-0 flex list-none flex-col gap-3 p-0">
								{d.languages.map((l, i) => (
									<li key={l.locale} className="flex flex-col gap-1.5">
										<span className="flex justify-between text-sm">
											<span lang={l.locale}>{langName(l.locale)}</span>
											<span className="text-muted-foreground">{l.pct}%</span>
										</span>
										<span className="h-1.5 overflow-hidden rounded-full bg-zinc-100">
											<span
												className={cn(
													"block h-full rounded-full",
													i ? "bg-zinc-500" : "bg-zinc-900",
												)}
												style={{ width: `${l.pct}%` }}
											/>
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="m-0 text-sm text-muted-foreground">
								Nobody has watched in this period.
							</p>
						)}
					</section>
				</div>

				<div className="flex flex-wrap items-start gap-6">
					<section className="flex flex-[1_1_300px] flex-col gap-3 rounded-xl border p-5">
						<div className="flex flex-col gap-0.5">
							<h2 className="m-0 text-base font-semibold">
								People who booked a call
							</h2>
							<span className="text-xs text-muted-foreground">
								What they did with their pre-call link
							</span>
						</div>
						<dl className="m-0 flex flex-col">
							{(
								[
									["Opened the link", calls.opened],
									["Watched every video", calls.watchedAll],
									["Asked the tutor", calls.askedTutor],
									["Cancelled the call, “got what I needed”", calls.cancelled],
								] as [string, number][]
							).map(([label, n]) => (
								<div
									key={label}
									className="flex justify-between gap-3 border-t py-2.5 text-sm first:border-t-0"
								>
									<dt>{label}</dt>
									<dd className="m-0 font-medium whitespace-nowrap">
										{n} ·{" "}
										<span className="text-muted-foreground">{pctOf(n)}</span>
									</dd>
								</div>
							))}
						</dl>
						<span className="text-xs text-muted-foreground">
							Out of {calls.bookings} booking{calls.bookings === 1 ? "" : "s"} in the
							last {d.days} days. <Link to="/admin/share">Share links</Link>
						</span>
					</section>
					<section className="flex min-w-0 flex-[999_1_480px] flex-col gap-3 rounded-xl border p-5">
						<div className="flex flex-col gap-0.5">
							<h2 className="m-0 text-base font-semibold">
								Top questions to the tutor
							</h2>
							<span className="text-xs text-muted-foreground">
								Good candidates for the next video
							</span>
						</div>
						{d.topQuestions.length ? (
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr className="text-left text-muted-foreground">
										<th className="border-b py-2 font-medium">Question</th>
										<th className="w-16 border-b py-2 text-right font-medium">
											Times
										</th>
									</tr>
								</thead>
								<tbody>
									{d.topQuestions.map((q) => (
										<tr key={q.question}>
											<td className="border-b py-2.5 pe-3">{q.question}</td>
											<td className="border-b py-2.5 text-right font-medium">
												{q.n}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p className="m-0 text-sm text-muted-foreground">
								No questions in this period.
							</p>
						)}
						<Link
							to="/admin/tutor"
							className="flex items-center gap-1 self-start text-sm font-medium"
						>
							See all in Course tutor{" "}
							<ArrowUpRight className="size-3.5" aria-hidden="true" />
						</Link>
					</section>
				</div>

				<section className="flex flex-col gap-3">
					<h2 className="m-0 text-base font-semibold">Needs attention</h2>
					{d.attention.length ? (
						<ul className="m-0 flex list-none flex-col overflow-hidden rounded-xl border p-0">
							{d.attention.map((a, i) => (
								<li
									key={a.text}
									className={cn(
										"flex flex-wrap items-center gap-3 px-4 py-3 text-sm",
										i > 0 && "border-t",
									)}
								>
									{a.tone === "error" ? (
										<CircleAlert
											className="size-4 shrink-0 text-red-700"
											aria-hidden="true"
										/>
									) : (
										<TriangleAlert
											className="size-4 shrink-0 text-amber-600"
											aria-hidden="true"
										/>
									)}
									<span className="min-w-0 flex-1">{a.text}</span>
									{a.action ? (
										<Link
											to={a.to}
											className={cn(buttonClass.outline, "h-8 text-[13px]")}
										>
											{a.action}
											<ArrowRight
												className="size-3.5 rtl:rotate-180"
												aria-hidden="true"
											/>
										</Link>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<p className="m-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
							Nothing right now. Setup is done and every video is ready.
						</p>
					)}
				</section>
			</main>
		</>
	);
}
