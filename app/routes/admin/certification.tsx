import { certificationOverview } from "@server/api/certification-admin";
import { templateChoices } from "@server/certificates/design";
import { getAppContext } from "@server/context";
import { courseScope } from "@server/lib/course-access";
import { can } from "@server/lib/permissions";
import { Award, ChevronRight, LayoutTemplate, Plus } from "lucide-react";
import { data, Link } from "react-router";
import { buttonClass, EmptyState, PageTitle, Pill } from "@/components/admin/bits";
import { CertificatePreview } from "@/components/admin/certificate-designer";
import { AdminHeader } from "@/components/admin/shell";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/certification";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	const role = session?.user.role;
	if (!can(role, "certification.edit") && !can(role, "certificates.revoke"))
		throw data(null, { status: 403 });
	const scope = courseScope(session?.user);
	return {
		...(await certificationOverview(db, scope)),
		someCourses: scope !== null,
		locales: site.locales as string[],
		canEdit: can(role, "certification.edit"),
	};
}

export function meta() {
	return [{ title: "Certification · Admin" }];
}

const STATUS = {
	live: { label: "Live", tone: "ok" },
	draft: { label: "Draft", tone: "warn" },
	none: { label: "No exam", tone: "off" },
} as const;

const SHARED: Record<string, string> = {
	"linkedin-profile": "Added to LinkedIn",
	linkedin: "Posted on LinkedIn",
	x: "Posted on X",
	facebook: "Posted on Facebook",
	link: "Shared a link",
	image: "Downloaded the image",
	pdf: "Downloaded the PDF",
};

export function sharedLabel(via: string[] | null | undefined): string {
	if (!via?.length) return "Not shared yet";
	const order = ["linkedin-profile", "linkedin", "x", "facebook", "link", "image", "pdf"];
	return SHARED[order.find((o) => via.includes(o)) ?? via[0]] ?? "Shared";
}

function initials(name: string) {
	return name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]?.toUpperCase())
		.join("");
}

function when(ms: number) {
	const days = Math.floor((Date.now() - ms) / 86_400_000);
	if (days < 1) return "Today";
	if (days < 2) return "Yesterday";
	if (days < 7) return `${days} days ago`;
	if (days < 14) return "Last week";
	return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(ms);
}

export default function CertificationAdmin({ loaderData: d }: Route.ComponentProps) {
	const s = d.stats;
	const kpis = [
		["Certificates issued", String(s.issued), d.someCourses ? "Your courses" : "All courses"],
		[
			"Pass rate",
			s.passRate === null ? "—" : `${s.passRate}%`,
			s.firstTry === null ? "No attempts yet" : `${s.firstTry}% on the first try`,
		],
		[
			"Exams live",
			String(s.live),
			s.drafts ? `${s.drafts} draft${s.drafts === 1 ? "" : "s"}` : "No drafts",
		],
		["Verify page visits", s.verifyViews.toLocaleString("en"), "From shared certificates"],
	];
	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Certification" }]}
				actions={
					<Link to="/admin/certification/templates" className={buttonClass.outline}>
						<LayoutTemplate className="size-4" aria-hidden="true" />
						Templates
					</Link>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Certification"
					sub="Add an exam to any course. Learners who finish the course and pass get a certificate with its own public link."
				/>
				<dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
					{kpis.map(([t, v, sub]) => (
						<div key={t} className="flex flex-col gap-1 rounded-xl border p-4">
							<dt className="text-sm text-muted-foreground">{t}</dt>
							<dd className="m-0 text-2xl font-semibold tracking-[-0.02em]">{v}</dd>
							<span className="text-xs text-muted-foreground">{sub}</span>
						</div>
					))}
				</dl>

				<section className="flex flex-col gap-3">
					<div className="flex flex-col gap-0.5">
						<h2 className="m-0 text-base font-semibold">Exams by course</h2>
						<p className="m-0 text-sm text-muted-foreground">
							One exam per course. Open one to edit questions, the certificate or who
							has passed.
						</p>
					</div>
					{d.courses.length ? (
						<div className="overflow-x-auto rounded-xl border">
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr className="text-left text-muted-foreground">
										{[
											"Course",
											"Questions",
											"Languages",
											"Pass rate",
											"Issued",
											"Status",
											"",
										].map((h) => (
											<th
												key={h}
												className="h-10 border-b px-4 font-medium whitespace-nowrap"
											>
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{d.courses.map((r, i) => {
										const status = STATUS[r.status as keyof typeof STATUS];
										const last = i === d.courses.length - 1;
										const cell = cn(
											"px-4 py-3 align-middle",
											!last && "border-b",
										);
										return (
											<tr key={r.courseId}>
												<th
													scope="row"
													className={cn(cell, "text-left font-normal")}
												>
													<Link
														to={`/admin/certification/${r.courseId}`}
														className="flex items-center gap-3 no-underline"
													>
														<span
															className={cn(
																"flex size-8 shrink-0 items-center justify-center rounded-lg",
																r.status === "live"
																	? "bg-zinc-900 text-amber-200"
																	: r.status === "draft"
																		? "bg-amber-50 text-amber-700"
																		: "bg-zinc-100 text-zinc-400",
															)}
														>
															<Award
																className="size-4"
																aria-hidden="true"
															/>
														</span>
														<span className="flex flex-col">
															<span className="font-medium text-foreground">
																{r.title}
															</span>
															<span className="text-xs text-muted-foreground">
																{r.visibility === "hidden"
																	? "Course is hidden"
																	: `${r.lessons} lesson${r.lessons === 1 ? "" : "s"}`}
															</span>
														</span>
													</Link>
												</th>
												<td className={cell}>
													{r.bank
														? `${r.bank} · ${r.questionCount} per try`
														: "—"}
												</td>
												<td className={cell}>
													{r.bank ? (
														<span className="flex flex-wrap gap-1">
															{r.languages
																.filter((l) =>
																	d.locales.includes(l.code),
																)
																.map((l) => (
																	<span
																		key={l.code}
																		title={
																			l.complete
																				? "Every question"
																				: "Not every question yet"
																		}
																		className={cn(
																			"rounded px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase",
																			l.complete
																				? "bg-zinc-900 text-zinc-50"
																				: "border border-zinc-200 text-zinc-500 line-through",
																		)}
																	>
																		{l.code}
																	</span>
																))}
														</span>
													) : (
														"—"
													)}
												</td>
												<td className={cell}>
													{r.passRate === null ? "—" : `${r.passRate}%`}
												</td>
												<td className={cell}>{r.issued || "—"}</td>
												<td className={cell}>
													<Pill tone={status.tone}>
														{r.status === "draft"
															? `Draft · ${r.bank} of ${r.questionCount}+ questions`
															: status.label}
													</Pill>
												</td>
												<td className={cn(cell, "text-right")}>
													<Link
														to={`/admin/certification/${r.courseId}`}
														className={
															r.status === "none"
																? buttonClass.outline
																: buttonClass.ghost
														}
														aria-label={
															r.status === "none"
																? undefined
																: `Open ${r.title}`
														}
													>
														{r.status === "none" ? (
															<>
																<Plus
																	className="size-4"
																	aria-hidden="true"
																/>
																Add exam
															</>
														) : (
															<ChevronRight
																className="size-4 rtl:rotate-180"
																aria-hidden="true"
															/>
														)}
													</Link>
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					) : (
						<EmptyState icon={Award} title="No courses yet">
							Add a course first, then give it an exam.
						</EmptyState>
					)}
				</section>

				<div className="flex flex-wrap items-start gap-6">
					<section className="flex min-w-0 flex-[999_1_520px] flex-col gap-3 rounded-xl border p-5">
						<div className="flex items-center justify-between gap-3">
							<h2 className="m-0 text-base font-semibold">Recently certified</h2>
						</div>
						{d.recent.length ? (
							<ul className="m-0 flex list-none flex-col p-0">
								{d.recent.map((r, i) => (
									<li
										key={r.id}
										className={cn(
											"flex items-center gap-3 py-2.5",
											i > 0 && "border-t",
										)}
									>
										<span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-xs font-semibold text-zinc-600">
											{initials(r.name)}
										</span>
										<span className="flex min-w-0 flex-1 flex-col">
											<a
												href={`/verify/${r.id}`}
												target="_blank"
												rel="noreferrer"
												className="truncate font-medium text-foreground no-underline hover:underline"
											>
												{r.name}
											</a>
											<span className="truncate text-xs text-muted-foreground">
												{r.course} · {r.pct}%
											</span>
										</span>
										<span
											className={cn(
												"text-xs",
												r.revokedAt
													? "text-red-700"
													: r.sharedVia?.length
														? "text-success"
														: "text-muted-foreground",
											)}
										>
											{r.revokedAt ? "Revoked" : sharedLabel(r.sharedVia)}
										</span>
										<span className="w-20 text-right text-xs text-muted-foreground">
											{when(r.issuedAt)}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="m-0 text-sm text-muted-foreground">
								Nobody has passed an exam yet.
							</p>
						)}
					</section>
					<section className="flex flex-[1_1_320px] flex-col gap-3 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">Certificate template</h2>
						<CertificatePreview design={d.design} width={800} className="rounded-md" />
						<p className="m-0 text-sm text-muted-foreground">
							{templateChoices().find((x) => x.id === d.design.template)?.name ??
								"Classic"}{" "}
							template for every course. A course can pick another template or use
							your own design.
						</p>
						{d.canEdit ? (
							<Link
								to="/admin/certification/design"
								className={cn(buttonClass.outline, "self-start")}
							>
								Customize
							</Link>
						) : null}
					</section>
				</div>
			</main>
		</>
	);
}
