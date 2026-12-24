import { getAppContext } from "@server/context";
import { can, canManageRole, ROLE_LABELS, type Role } from "@server/lib/permissions";
import { listCourses } from "@server/services/catalog";
import { listTeam, teamActivity } from "@server/services/team";
import { Check, Loader2, Minus, MoreHorizontal, Search, UserPlus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { redirect, useRevalidator } from "react-router";
import { toast } from "sonner";
import { Pill } from "@/components/admin/bits";
import { inputClass, Segmented } from "@/components/admin/editor-bits";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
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
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/team";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "team.manage")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [members, activity, courses] = await Promise.all([
		listTeam(db),
		teamActivity(db, 6),
		listCourses(db, "en"),
	]);
	return {
		members,
		activity,
		courses: courses.map((c) => ({ id: c.id, title: c.title })),
		me: { id: session!.user.id, role },
	};
}

const INVITE_ROLES: { id: Role; body: string }[] = [
	{ id: "admin", body: "Everything except ownership and deploy settings." },
	{ id: "editor", body: "Videos, chapters, languages and exams. All courses or some." },
	{ id: "support", body: "Learners, tutor handoffs and certificates." },
	{ id: "viewer", body: "Reports and exports. Can't change anything." },
];

type Cell = { yes: boolean; note?: string };
const Y = (note?: string): Cell => ({ yes: true, note });
const N: Cell = { yes: false };
/** The design's grid, from the same rules the API checks (server/lib/permissions.ts). */
const GRID: [string, Cell[]][] = [
	["Upload and publish videos", [Y(), Y(), Y("Their courses"), N, N]],
	["Edit courses, chapters and titles", [Y(), Y(), Y("Their courses"), N, N]],
	["Languages and translations", [Y(), Y(), Y("Their courses"), N, N]],
	["Exams and certificate design", [Y(), Y(), Y("Their courses"), N, N]],
	["Revoke certificates", [Y(), Y(), N, Y(), N]],
	["See learners and their progress", [Y(), Y(), Y(), Y(), Y()]],
	["Answer tutor handoffs", [Y(), Y(), N, Y(), N]],
	["Audiences, exports and share links", [Y(), Y(), N, N, Y("Export only")]],
	["Pages and sections", [Y(), Y(), Y(), N, N]],
	["Code components and custom code", [Y(), Y(), N, N, N]],
	["Appearance, templates and general settings", [Y(), Y(), N, N, N]],
	["Emails and their templates", [Y(), Y(), N, N, N]],
	["API keys and MCP", [Y(), Y(), N, N, N]],
	["Team members", [Y(), Y("Not the owner"), N, N, N]],
	["Deploy settings and ownership", [Y(), N, N, N, N]],
];

const AVATAR = [
	"#DBEAFE:#1D4ED8",
	"#FEF3C7:#92400E",
	"#DCFCE7:#166534",
	"#F3E8FF:#6B21A8",
	"#FCE7F3:#9D174D",
];

function initials(name: string | null, email: string) {
	const src = name?.trim() || email;
	return src
		.split(/[ @.]/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]!.toUpperCase())
		.join("");
}

function ago(ms: number | null) {
	if (!ms) return "—";
	const s = (Date.now() - ms) / 1000;
	if (s < 120) return "Now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	const days = Math.round(s / 86400);
	if (days === 1) return "Yesterday";
	if (days < 7) return `${days} days ago`;
	if (days < 14) return "Last week";
	return new Date(ms).toLocaleDateString("en", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
	});
}

const unsentText = (emails: string[]) =>
	`The email to ${emails.join(", ")} hasn't gone out. The reason is under Settings › Emails. Choose Resend to try again.`;

export default function TeamSettings({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [inviting, setInviting] = useState(d.members.length <= 1);
	const [emails, setEmails] = useState("");
	const [role, setRole] = useState<Role>("editor");
	const [scope, setScope] = useState<"all" | "some">("all");
	const [picks, setPicks] = useState<string[]>([]);
	const [busy, setBusy] = useState<string | null>(null);
	const [q, setQ] = useState("");
	const [coursesFor, setCoursesFor] = useState<(typeof d.members)[number] | null>(null);
	const [confirm, setConfirm] = useState<{
		kind: "remove" | "owner" | "cancel";
		m: (typeof d.members)[number];
	} | null>(null);
	const courseName = useMemo(() => new Map(d.courses.map((c) => [c.id, c.title])), [d.courses]);
	const members = d.members.filter((m) => m.kind === "member");
	const pending = d.members.filter((m) => m.kind === "invite");
	const shown = d.members.filter((m) =>
		`${m.name ?? ""} ${m.email} ${ROLE_LABELS[m.role]}`
			.toLowerCase()
			.includes(q.trim().toLowerCase()),
	);

	const scopeText = (m: (typeof d.members)[number]) => {
		if (m.kind === "invite")
			return m.role === "editor" && m.courseAccess
				? m.courseAccess.map((id) => courseName.get(id) ?? "…").join(" · ")
				: m.role === "editor"
					? "All courses"
					: "—";
		switch (m.role) {
			case "owner":
				return "Everything";
			case "admin":
				return "Everything except ownership";
			case "editor":
				return m.courseAccess
					? m.courseAccess.map((id) => courseName.get(id) ?? "…").join(" · ") ||
							"No courses"
					: "All courses";
			case "support":
				return "Learners and tutor handoffs";
			default:
				return "Reports only";
		}
	};

	/** `fn` can return a warning to show instead of `ok`. */
	async function run(key: string, fn: () => Promise<unknown>, ok: string) {
		setBusy(key);
		try {
			const warning = await fn();
			if (typeof warning === "string") toast.warning(warning);
			else toast.success(ok);
			await revalidator.revalidate();
			return true;
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "";
			toast.error(
				code === "invalid_email"
					? "Check the email addresses."
					: code === "courses_required"
						? "Pick at least one course, or All courses."
						: code === "forbidden"
							? "Your role can't change that member."
							: code === "yourself"
								? "Ask another admin to change your own role."
								: code === "owner_fixed"
									? "The Owner's role can't change. Make someone else the Owner first."
									: "That didn't work. Try again.",
			);
			return false;
		} finally {
			setBusy(null);
		}
	}

	async function invite(e: React.FormEvent) {
		e.preventDefault();
		const done = await run(
			"invite",
			async () => {
				const res = await api<{
					invited: string[];
					unsent: string[];
					skipped: { email: string }[];
				}>("/admin/team/invite", {
					method: "POST",
					body: {
						emails,
						role,
						courseAccess: role === "editor" && scope === "some" ? picks : null,
					},
				});
				if (res.skipped.length)
					toast.message(
						`${res.skipped.map((s) => s.email).join(", ")} already on the team.`,
					);
				if (!res.invited.length) throw new Error("none");
				if (res.unsent.length) return unsentText(res.unsent);
			},
			`Invite sent. It works for 7 days.`,
		);
		if (done) {
			setEmails("");
			setInviting(false);
		}
	}

	return (
		<>
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div className="flex flex-col gap-1">
					<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Team members</h2>
					<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
						The people who run the academy. They sign in with an email code, like
						learners, and see only what their role allows. No seat limits.
					</p>
				</div>
				{!inviting ? (
					<button
						type="button"
						onClick={() => setInviting(true)}
						className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
					>
						<UserPlus className="size-4" aria-hidden="true" />
						Invite a member
					</button>
				) : null}
			</div>

			{inviting ? (
				<form
					onSubmit={invite}
					className="flex flex-col gap-4 rounded-xl border p-5"
					aria-labelledby="invite-title"
				>
					<div className="flex items-center justify-between">
						<h3 id="invite-title" className="m-0 text-base font-semibold">
							Invite a member
						</h3>
						<button
							type="button"
							aria-label="Close"
							onClick={() => setInviting(false)}
							className="flex size-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100"
						>
							<X className="size-4" aria-hidden="true" />
						</button>
					</div>
					<label className="flex flex-col gap-1.5 text-[13px] font-medium">
						Emails
						<input
							required
							className={inputClass}
							value={emails}
							placeholder="maria@example.com"
							onChange={(e) => setEmails(e.target.value)}
						/>
						<span className="text-xs font-normal text-muted-foreground">
							Add more, separated by commas.
						</span>
					</label>
					<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
						<legend className="mb-2 text-[13px] font-medium">Role</legend>
						<div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-2.5">
							{INVITE_ROLES.filter((r) => canManageRole(d.me.role, r.id)).map((r) => (
								<label
									key={r.id}
									className={cn(
										"flex cursor-pointer flex-col gap-1 rounded-lg border p-3",
										role === r.id
											? "border-zinc-900 bg-zinc-50 shadow-[0_0_0_1px_#18181B]"
											: "hover:border-zinc-400",
									)}
								>
									<input
										type="radio"
										name="role"
										value={r.id}
										checked={role === r.id}
										onChange={() => setRole(r.id)}
										className="sr-only"
									/>
									<span className="text-sm font-semibold">
										{ROLE_LABELS[r.id]}
									</span>
									<span className="text-xs leading-normal text-muted-foreground">
										{r.body}
									</span>
								</label>
							))}
						</div>
					</fieldset>
					{role === "editor" ? (
						<div className="flex flex-col gap-2.5">
							<span className="text-[13px] font-medium">Courses they can edit</span>
							<Segmented
								label="Courses they can edit"
								value={scope}
								onChange={setScope}
								className="self-start"
								options={[
									{ value: "all", label: "All courses" },
									{ value: "some", label: "Only some" },
								]}
							/>
							{scope === "some" ? (
								<CoursePicker
									courses={d.courses}
									picks={picks}
									setPicks={setPicks}
								/>
							) : null}
						</div>
					) : null}
					<div className="flex flex-wrap items-center justify-between gap-3">
						<span className="text-xs text-muted-foreground">
							They get an email with a sign-in link. It expires in 7 days.
						</span>
						<span className="flex gap-2">
							<button
								type="button"
								onClick={() => setInviting(false)}
								className="inline-flex h-9 items-center rounded-lg border px-3.5 text-sm font-medium hover:bg-zinc-50"
							>
								Cancel
							</button>
							<button
								type="submit"
								disabled={busy === "invite"}
								className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
							>
								{busy === "invite" ? (
									<Loader2 className="size-4 animate-spin" aria-hidden="true" />
								) : null}
								Send invite
							</button>
						</span>
					</div>
				</form>
			) : null}

			<section className="flex flex-col gap-3" aria-label="Members">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<label className="flex h-9 w-64 items-center gap-2 rounded-lg border px-2.5 text-sm">
						<Search className="size-4 text-zinc-400" aria-hidden="true" />
						<input
							className="min-w-0 flex-1 outline-none"
							placeholder="Search members"
							value={q}
							onChange={(e) => setQ(e.target.value)}
							aria-label="Search members"
						/>
					</label>
					<span className="text-sm text-muted-foreground">
						{members.length} member{members.length === 1 ? "" : "s"}
						{pending.length
							? ` · ${pending.length} invite${pending.length === 1 ? "" : "s"} pending`
							: ""}
					</span>
				</div>
				<div className="overflow-x-auto rounded-xl border">
					<table className="w-full min-w-[760px] border-collapse text-sm">
						<thead>
							<tr className="h-10 border-b text-muted-foreground">
								<th className="px-4 text-start font-medium">Member</th>
								<th className="px-4 text-start font-medium">Role</th>
								<th className="px-4 text-start font-medium">Can edit</th>
								<th className="px-4 text-start font-medium">Last active</th>
								<th className="px-4 text-end font-medium">
									<span className="sr-only">Actions</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{shown.map((m, i) => {
								const you = m.id === d.me.id;
								const manageable =
									m.kind === "member" && !you && canManageRole(d.me.role, m.role);
								const [bg, ink] = (
									m.role === "owner"
										? "#18181B:#FAFAFA"
										: m.kind === "invite"
											? "#F4F4F5:#71717A"
											: AVATAR[i % AVATAR.length]
								).split(":");
								return (
									<tr
										key={m.id}
										className={cn(
											"border-b last:border-0",
											m.kind === "invite" && "bg-zinc-50/70",
										)}
									>
										<td className="px-4 py-3">
											<span className="flex items-center gap-3">
												<span
													className="flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
													style={{ background: bg, color: ink }}
												>
													{initials(m.name, m.email)}
												</span>
												<span className="flex min-w-0 flex-col">
													<span className="flex items-center gap-2 font-medium">
														<span className="truncate">
															{m.kind === "invite"
																? m.email
																: (m.name ?? m.email)}
														</span>
														{you ? <Pill tone="off">You</Pill> : null}
													</span>
													<span className="truncate text-xs text-muted-foreground">
														{m.kind === "invite"
															? m.expired
																? "Invite expired"
																: `Invited ${ago(m.invitedAt).toLowerCase()}`
															: m.name
																? m.email
																: ""}
													</span>
												</span>
											</span>
										</td>
										<td className="px-4 py-3">
											{manageable ? (
												<select
													aria-label={`Role of ${m.name ?? m.email}`}
													className="h-8 rounded-lg border bg-white px-2 text-[13px]"
													value={m.role}
													disabled={busy === m.id}
													onChange={(e) =>
														run(
															m.id,
															() =>
																api(`/admin/team/members/${m.id}`, {
																	method: "PATCH",
																	body: { role: e.target.value },
																}),
															`${m.name ?? m.email} is now ${ROLE_LABELS[e.target.value as Role]}.`,
														)
													}
												>
													{(
														[
															"admin",
															"editor",
															"support",
															"viewer",
														] as Role[]
													)
														.filter((r) => canManageRole(d.me.role, r))
														.map((r) => (
															<option key={r} value={r}>
																{ROLE_LABELS[r]}
															</option>
														))}
												</select>
											) : (
												<span
													className={cn(
														"inline-flex h-7 items-center rounded-md border px-2 text-[13px]",
														m.role === "owner" && "border-zinc-900",
													)}
												>
													{ROLE_LABELS[m.role]}
												</span>
											)}
										</td>
										<td
											className={cn(
												"px-4 py-3",
												m.kind === "invite"
													? "text-muted-foreground"
													: "text-zinc-700",
											)}
										>
											{scopeText(m)}
										</td>
										<td className="px-4 py-3 text-zinc-600">
											{m.kind === "invite"
												? "Not joined"
												: you
													? "Now"
													: ago(m.lastActiveAt)}
										</td>
										<td className="px-4 py-3">
											<span className="flex items-center justify-end gap-1.5">
												{m.kind === "invite" ? (
													<button
														type="button"
														disabled={busy === m.id}
														onClick={() =>
															run(
																m.id,
																async () => {
																	const { sent } = await api<{
																		sent: boolean;
																	}>(
																		`/admin/team/invites/${m.id}/resend`,
																		{ method: "POST" },
																	);
																	if (!sent)
																		return unsentText([
																			m.email,
																		]);
																},
																`Invite sent to ${m.email} again.`,
															)
														}
														className="inline-flex h-8 items-center rounded-lg border bg-white px-2.5 text-[13px] font-medium hover:bg-zinc-50"
													>
														Resend
													</button>
												) : null}
												{manageable || m.kind === "invite" ? (
													<DropdownMenu>
														<DropdownMenuTrigger
															aria-label={`More for ${m.name ?? m.email}`}
															className="flex size-8 items-center justify-center rounded-lg hover:bg-zinc-100"
														>
															<MoreHorizontal
																className="size-4"
																aria-hidden="true"
															/>
														</DropdownMenuTrigger>
														<DropdownMenuContent align="end">
															{m.kind === "invite" ? (
																<DropdownMenuItem
																	variant="destructive"
																	onSelect={() =>
																		setConfirm({
																			kind: "cancel",
																			m,
																		})
																	}
																>
																	Cancel the invite
																</DropdownMenuItem>
															) : (
																<>
																	{m.role === "editor" ? (
																		<DropdownMenuItem
																			onSelect={() =>
																				setCoursesFor(m)
																			}
																		>
																			Change their courses
																		</DropdownMenuItem>
																	) : null}
																	{d.me.role === "owner" ? (
																		<DropdownMenuItem
																			onSelect={() =>
																				setConfirm({
																					kind: "owner",
																					m,
																				})
																			}
																		>
																			Make them the Owner
																		</DropdownMenuItem>
																	) : null}
																	<DropdownMenuSeparator />
																	<DropdownMenuItem
																		variant="destructive"
																		onSelect={() =>
																			setConfirm({
																				kind: "remove",
																				m,
																			})
																		}
																	>
																		Remove from the team
																	</DropdownMenuItem>
																</>
															)}
														</DropdownMenuContent>
													</DropdownMenu>
												) : null}
											</span>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="roles-title">
				<div className="flex flex-wrap items-baseline gap-x-3">
					<h3 id="roles-title" className="m-0 text-base font-semibold">
						What each role can do
					</h3>
					<span className="text-sm text-muted-foreground">
						Editors can be limited to some courses. There is one owner.
					</span>
				</div>
				<div className="overflow-x-auto rounded-xl border">
					<table className="w-full min-w-[640px] border-collapse text-sm">
						<thead>
							<tr className="h-10 border-b text-muted-foreground">
								<th className="px-4 text-start font-medium">Permission</th>
								{(["owner", "admin", "editor", "support", "viewer"] as Role[]).map(
									(r) => (
										<th key={r} className="px-3 text-center font-medium">
											{ROLE_LABELS[r]}
										</th>
									),
								)}
							</tr>
						</thead>
						<tbody>
							{GRID.map(([label, cells]) => (
								<tr key={label} className="border-b last:border-0">
									<th scope="row" className="px-4 py-2.5 text-start font-normal">
										{label}
									</th>
									{cells.map((c, i) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: one cell per role, in order
										<td key={i} className="px-3 py-2.5 text-center">
											<span className="inline-flex flex-col items-center gap-0.5">
												{c.yes ? (
													<Check
														className="size-4 text-success"
														aria-hidden="true"
													/>
												) : (
													<Minus
														className="size-4 text-zinc-300"
														aria-hidden="true"
													/>
												)}
												<span className="sr-only">
													{c.yes ? "Yes" : "No"}
												</span>
												{c.note ? (
													<span className="text-[11px] text-muted-foreground">
														{c.note}
													</span>
												) : null}
											</span>
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="activity-title">
				<h3 id="activity-title" className="m-0 text-base font-semibold">
					Team activity
				</h3>
				{d.activity.length ? (
					<ul className="m-0 flex list-none flex-col divide-y rounded-xl border p-0">
						{d.activity.map((a) => (
							<li key={a.id} className="flex items-center gap-3 px-4 py-3 text-sm">
								<span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-semibold text-zinc-700">
									{initials(a.who, a.who)}
								</span>
								<span className="min-w-0 flex-1">
									<span className="font-medium">{a.who}</span>{" "}
									<span className="text-zinc-600">{a.what}</span>
								</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{ago(a.at)}
								</span>
							</li>
						))}
					</ul>
				) : (
					<p className="m-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
						Nothing yet.
					</p>
				)}
			</section>

			<Dialog open={Boolean(coursesFor)} onOpenChange={(o) => !o && setCoursesFor(null)}>
				{coursesFor ? (
					<CoursesDialog
						member={coursesFor}
						courses={d.courses}
						busy={busy === coursesFor.id}
						onSave={async (courseAccess) => {
							const ok = await run(
								coursesFor.id,
								() =>
									api(`/admin/team/members/${coursesFor.id}`, {
										method: "PATCH",
										body: { courseAccess },
									}),
								"Courses saved.",
							);
							if (ok) setCoursesFor(null);
						}}
					/>
				) : null}
			</Dialog>

			<Dialog open={Boolean(confirm)} onOpenChange={(o) => !o && setConfirm(null)}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>
							{confirm?.kind === "remove"
								? `Remove ${confirm.m.name ?? confirm.m.email} from the team?`
								: confirm?.kind === "owner"
									? `Make ${confirm?.m.name ?? confirm?.m.email} the Owner?`
									: `Cancel the invite to ${confirm?.m.email}?`}
						</DialogTitle>
						<DialogDescription>
							{confirm?.kind === "remove"
								? "They lose access to the admin at once, and their API keys are revoked. Their learner account, progress and certificates stay."
								: confirm?.kind === "owner"
									? "They get deploy settings and ownership. You become an Admin."
									: "The link in their email stops working."}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<button
							type="button"
							disabled={Boolean(busy)}
							onClick={async () => {
								if (!confirm) return;
								const { kind, m } = confirm;
								const ok =
									kind === "remove"
										? await run(
												m.id,
												() =>
													api(`/admin/team/members/${m.id}`, {
														method: "DELETE",
													}),
												"Removed from the team.",
											)
										: kind === "owner"
											? await run(
													m.id,
													() =>
														api(`/admin/team/members/${m.id}/owner`, {
															method: "POST",
														}),
													`${m.name ?? m.email} is now the Owner.`,
												)
											: await run(
													m.id,
													() =>
														api(`/admin/team/invites/${m.id}`, {
															method: "DELETE",
														}),
													"Invite cancelled.",
												);
								if (ok) setConfirm(null);
							}}
							className={cn(
								"inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium text-white disabled:opacity-60",
								confirm?.kind === "owner"
									? "bg-zinc-900 hover:bg-zinc-800"
									: "bg-red-600 hover:bg-red-700",
							)}
						>
							{busy ? (
								<Loader2 className="size-4 animate-spin" aria-hidden="true" />
							) : null}
							{confirm?.kind === "remove"
								? "Remove"
								: confirm?.kind === "owner"
									? "Make Owner"
									: "Cancel invite"}
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function CoursePicker({
	courses,
	picks,
	setPicks,
}: {
	courses: { id: string; title: string }[];
	picks: string[];
	setPicks: (p: string[]) => void;
}) {
	return (
		<div className="flex flex-wrap gap-2">
			{courses.map((c) => {
				const on = picks.includes(c.id);
				return (
					<button
						key={c.id}
						type="button"
						aria-pressed={on}
						onClick={() =>
							setPicks(on ? picks.filter((x) => x !== c.id) : [...picks, c.id])
						}
						className={cn(
							"inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium",
							on
								? "border-zinc-900 bg-zinc-900 text-zinc-50"
								: "bg-white hover:bg-zinc-50",
						)}
					>
						{on ? <Check className="size-3.5" aria-hidden="true" /> : null}
						{c.title}
					</button>
				);
			})}
			{!courses.length ? (
				<span className="text-sm text-muted-foreground">No courses yet.</span>
			) : null}
		</div>
	);
}

function CoursesDialog({
	member,
	courses,
	busy,
	onSave,
}: {
	member: { name: string | null; email: string; courseAccess: string[] | null };
	courses: { id: string; title: string }[];
	busy: boolean;
	onSave: (courseAccess: string[] | null) => void;
}) {
	const [scope, setScope] = useState<"all" | "some">(member.courseAccess ? "some" : "all");
	const [picks, setPicks] = useState<string[]>(member.courseAccess ?? []);
	return (
		<DialogContent>
			<DialogHeader>
				<DialogTitle>Courses {member.name ?? member.email} can edit</DialogTitle>
				<DialogDescription>
					Editors change videos, chapters, languages and exams in these courses only.
				</DialogDescription>
			</DialogHeader>
			<Segmented
				label="Courses"
				value={scope}
				onChange={setScope}
				className="self-start"
				options={[
					{ value: "all", label: "All courses" },
					{ value: "some", label: "Only some" },
				]}
			/>
			{scope === "some" ? (
				<CoursePicker courses={courses} picks={picks} setPicks={setPicks} />
			) : null}
			<DialogFooter>
				<button
					type="button"
					disabled={busy || (scope === "some" && !picks.length)}
					onClick={() => onSave(scope === "all" ? null : picks)}
					className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-60"
				>
					{busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
					Save
				</button>
			</DialogFooter>
		</DialogContent>
	);
}
