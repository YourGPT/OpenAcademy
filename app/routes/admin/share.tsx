import { type Locale, localeName } from "@locales/index";
import { bookingSettings, shareLinkList } from "@server/api/growth";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { can } from "@server/lib/permissions";
import { getSetting } from "@server/lib/settings";
import { callStats } from "@server/services/analytics";
import { listCourses } from "@server/services/catalog";
import { Check, Copy, ExternalLink, Link2, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { data, useRevalidator, useSearchParams } from "react-router";
import { toast } from "sonner";
import { buttonClass, PageTitle, Pill, type PillTone } from "@/components/admin/bits";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/share";

export async function loader({ context, request }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "share.manage")) throw data(null, { status: 403 });
	const from = Date.now() - 30 * 86_400_000;
	const [links, booking, beforeCall, courses, counts, funnel] = await Promise.all([
		shareLinkList(env, db),
		bookingSettings(env, db),
		getSetting(db, "beforeCall"),
		listCourses(db, "en"),
		db.$client
			.prepare(
				`SELECT COUNT(*) AS bookings, SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
				 SUM(CASE WHEN cancel_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS cancelled FROM share_links WHERE kind = 'personal' AND created_at >= ?1`,
			)
			.bind(from)
			.first<{ bookings: number; opened: number | null; cancelled: number | null }>(),
		callStats(db, from),
	]);
	return {
		links,
		booking,
		beforeCall,
		courses: courses.map((c) => ({ id: c.id, title: c.title, lessons: c.publishedCount })),
		stats: {
			bookings: counts?.bookings ?? 0,
			opened: counts?.opened ?? 0,
			cancelled: counts?.cancelled ?? 0,
			watchedAll: funnel.watchedAll,
		},
		origin: siteOrigin(env, request),
		locales: site.locales as Locale[],
		academy: site.academyName,
	};
}

export function meta() {
	return [{ title: "Share links · Admin" }];
}

type Data = Route.ComponentProps["loaderData"];
type LinkRow = Data["links"][number];

const STATUS: Record<string, { label: string; tone: PillTone }> = {
	live: { label: "Live", tone: "ok" },
	email: { label: "Email first", tone: "info" },
	expired: { label: "Expired", tone: "off" },
	off: { label: "Off", tone: "off" },
};

function langName(code: string | null) {
	if (!code) return "Match their browser";
	try {
		return localeName(code as Locale) ?? code;
	} catch {
		return code;
	}
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
	const [done, setDone] = useState(false);
	return (
		<button
			type="button"
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setDone(true);
				setTimeout(() => setDone(false), 1500);
			}}
			className={cn(buttonClass.outline, "h-8 shrink-0 text-[13px]")}
		>
			{done ? (
				<Check className="size-3.5 text-success" aria-hidden="true" />
			) : (
				<Copy className="size-3.5" aria-hidden="true" />
			)}
			{done ? "Copied" : label}
		</button>
	);
}

export default function ShareLinks({ loaderData: d }: Route.ComponentProps) {
	const [params, setParams] = useSearchParams();
	const [creating, setCreating] = useState(false);
	const [tool, setTool] = useState<"calendly" | "cal" | "google" | null>(null);
	const [editingPage, setEditingPage] = useState(false);
	const pre = d.links.find((l) => l.slug === "before-your-call");
	const selected = d.links.find((l) => l.id === params.get("id")) ?? d.links[0] ?? null;
	const primer = d.courses.find((c) => c.id === d.beforeCall.courseId);
	const preUrl = `${d.origin}/before-your-call`;
	const snippet = `Before we meet, a few short videos cover the questions most people ask${primer ? `, about ${primer.lessons} in all` : ""}. Watch them in your language, and if they answer everything, feel free to cancel the call. ${preUrl}`;
	const pct = (n: number) =>
		d.stats.bookings ? `${Math.round((n / d.stats.bookings) * 100)}%` : "";

	return (
		<>
			<AdminHeader
				crumbs={[{ label: "Share links" }]}
				actions={
					<button
						type="button"
						onClick={() => setCreating(true)}
						className={buttonClass.primary}
					>
						<Plus className="size-4" aria-hidden="true" />
						New link
					</button>
				}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Share links"
					sub="Send people straight to the right videos, in their language. The pre-call link goes to everyone who books a meeting."
				/>

				<div className="flex flex-wrap items-start gap-6">
					<section className="flex min-w-0 flex-[999_1_520px] flex-col gap-4 rounded-xl border p-5">
						<div className="flex flex-wrap items-center gap-2.5">
							<h2 className="m-0 text-base font-semibold">Pre-call link</h2>
							{pre ? (
								<Pill tone={STATUS[pre.status].tone}>
									{STATUS[pre.status].label}
								</Pill>
							) : null}
						</div>
						<p className="m-0 text-sm text-zinc-600">
							Opens{" "}
							<a href="/before-your-call" target="_blank" rel="noreferrer">
								Before your call
							</a>
							:{" "}
							{primer
								? `the ${primer.lessons} videos of “${primer.title}”`
								: "the primer videos"}{" "}
							and the tutor. People who book can watch first, and cancel if they got
							what they needed.
						</p>
						<div className="flex gap-2">
							<span
								className="flex h-8 min-w-0 flex-1 items-center truncate rounded-lg border bg-zinc-50 px-3 font-mono text-xs text-zinc-700"
								dir="ltr"
							>
								{preUrl.replace(/^https?:\/\//, "")}
							</span>
							<CopyButton text={preUrl} />
						</div>
						{!primer ? (
							<p className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
								Pick the course whose videos make the primer.{" "}
								<button
									type="button"
									onClick={() => setEditingPage(true)}
									className="font-medium underline"
								>
									Set up the page
								</button>
							</p>
						) : null}
						<div className="flex flex-col gap-1.5">
							<span className="text-sm font-medium">
								Add to your booking confirmation email
							</span>
							<div className="flex items-start gap-2">
								<p className="m-0 flex-1 rounded-lg bg-zinc-50 p-3 text-[13px] leading-relaxed text-zinc-700">
									{snippet}
								</p>
								<CopyButton text={snippet} />
							</div>
						</div>
						<p className="m-0 text-xs leading-normal text-muted-foreground">
							With Calendly or Cal.com connected, each invitee also gets a personal
							link, so you see who watched before their call without them signing in.
							Otherwise they sign in with their email when they want to save progress.
						</p>
						<div className="flex flex-wrap items-center gap-2 border-t pt-4">
							<span className="me-1 text-sm">Connect your booking tool:</span>
							{(
								[
									["calendly", "Calendly", !!d.booking.calendlySigningKey],
									["cal", "Cal.com", !!d.booking.calSecret],
									["google", "Google Calendar", false],
								] as const
							).map(([id, name, on]) => (
								<button
									key={id}
									type="button"
									onClick={() => setTool(id)}
									className={cn(buttonClass.outline, "h-8 text-[13px]")}
								>
									{on ? (
										<Check
											className="size-3.5 text-success"
											aria-hidden="true"
										/>
									) : null}
									{name}
								</button>
							))}
							<button
								type="button"
								onClick={() => setEditingPage(true)}
								className={cn(buttonClass.ghost, "ms-auto h-8 text-[13px]")}
							>
								<Settings2 className="size-3.5" aria-hidden="true" />
								Page settings
							</button>
						</div>
					</section>
					<section className="flex flex-[1_1_280px] flex-col gap-3 rounded-xl border p-5">
						<h2 className="m-0 text-base font-semibold">Last 30 days</h2>
						<dl className="m-0 flex flex-col">
							{(
								[
									["Bookings", d.stats.bookings, ""],
									["Opened their link", d.stats.opened, pct(d.stats.opened)],
									[
										`Watched all ${primer?.lessons ?? ""}`.trim(),
										d.stats.watchedAll,
										pct(d.stats.watchedAll),
									],
									[
										"Cancelled, “got what I needed”",
										d.stats.cancelled,
										pct(d.stats.cancelled),
									],
								] as [string, number, string][]
							).map(([label, n, p]) => (
								<div
									key={label}
									className="flex justify-between gap-3 border-t py-2.5 text-sm first:border-t-0"
								>
									<dt>{label}</dt>
									<dd className="m-0 font-medium">
										{n}
										{p ? (
											<span className="ms-1 text-muted-foreground">
												· {p}
											</span>
										) : null}
									</dd>
								</div>
							))}
						</dl>
						<span className="text-xs text-muted-foreground">
							Bookings come from a connected Calendly or Cal.com.
						</span>
					</section>
				</div>

				<section className="flex flex-col gap-3">
					<div className="flex flex-col gap-0.5">
						<h2 className="m-0 text-base font-semibold">All links</h2>
						<p className="m-0 text-sm text-muted-foreground">Select one to edit it.</p>
					</div>
					<div className="flex flex-wrap items-start gap-6">
						<div className="min-w-0 flex-[999_1_480px] overflow-x-auto rounded-xl border">
							<table className="w-full border-separate border-spacing-0 text-sm">
								<thead>
									<tr className="text-left text-muted-foreground">
										{["Link", "Opens", "Language", "Visits", "Status"].map(
											(h) => (
												<th
													key={h}
													className="h-10 border-b px-4 font-medium whitespace-nowrap"
												>
													{h}
												</th>
											),
										)}
									</tr>
								</thead>
								<tbody>
									{d.links.map((l, i) => {
										const on = selected?.id === l.id;
										const cell = cn(
											"px-4 py-3 align-middle",
											i < d.links.length - 1 && "border-b",
										);
										return (
											<tr key={l.id} className={cn(on && "bg-zinc-50")}>
												<th
													scope="row"
													className={cn(cell, "text-left font-normal")}
												>
													<button
														type="button"
														aria-pressed={on}
														onClick={() =>
															setParams(
																{ id: l.id },
																{ preventScrollReset: true },
															)
														}
														className="flex flex-col text-left"
													>
														<span className="font-medium">
															{l.name}
														</span>
														<span className="font-mono text-xs text-muted-foreground">
															/{l.slug}
														</span>
													</button>
												</th>
												<td className={cell}>{l.opens}</td>
												<td className={cell}>{langName(l.locale)}</td>
												<td className={cell}>
													{l.visits.toLocaleString("en")}
												</td>
												<td className={cell}>
													<Pill tone={STATUS[l.status].tone}>
														{STATUS[l.status].label}
													</Pill>
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
						{selected ? (
							<LinkEditor
								key={selected.id + selected.status + selected.slug}
								d={d}
								link={selected}
							/>
						) : null}
					</div>
				</section>
			</main>
			{creating ? (
				<NewLink
					d={d}
					onClose={() => setCreating(false)}
					onCreated={(id) => setParams({ id })}
				/>
			) : null}
			{tool ? <BookingDialog d={d} tool={tool} onClose={() => setTool(null)} /> : null}
			{editingPage ? <PageSettings d={d} onClose={() => setEditingPage(false)} /> : null}
		</>
	);
}

function LinkFields({
	d,
	value,
	onChange,
}: {
	d: Data;
	value: Partial<LinkRow>;
	onChange: (v: Partial<LinkRow>) => void;
}) {
	return (
		<>
			<label className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Opens</span>
				<select
					value={value.target === "course" ? (value.courseId ?? "") : "before_call"}
					onChange={(e) =>
						onChange(
							e.target.value === "before_call"
								? { target: "before_call", courseId: null }
								: { target: "course", courseId: e.target.value },
						)
					}
					className="h-9 rounded-lg border bg-white px-2 text-sm"
				>
					<option value="before_call">Before your call</option>
					{d.courses.map((c) => (
						<option key={c.id} value={c.id}>
							{c.title}
						</option>
					))}
				</select>
			</label>
			<label className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Language</span>
				<select
					value={value.locale ?? ""}
					onChange={(e) => onChange({ locale: e.target.value || null })}
					className="h-9 rounded-lg border bg-white px-2 text-sm"
				>
					<option value="">Match their browser</option>
					{d.locales.map((l) => (
						<option key={l} value={l}>
							{langName(l)}
						</option>
					))}
				</select>
				<span className="text-xs text-muted-foreground">
					“Match their browser” picks from the languages you've turned on.
				</span>
			</label>
			{(
				[
					[
						"requireEmail",
						"Ask for an email first",
						"Know who's watching. They sign in with a code before the videos open.",
					],
					["showTutor", "Show the tutor", "“Ask the tutor” on the pre-call page."],
				] as const
			).map(([key, t, b]) => (
				<label key={key} className="flex items-start justify-between gap-4">
					<span className="flex flex-col">
						<span className="text-sm font-medium">{t}</span>
						<span className="text-xs text-muted-foreground">{b}</span>
					</span>
					<Switch
						checked={!!value[key]}
						onCheckedChange={(on) => onChange({ [key]: on })}
					/>
				</label>
			))}
			<label className="flex items-start justify-between gap-4">
				<span className="flex flex-col">
					<span className="text-sm font-medium">Expires</span>
					<span className="text-xs text-muted-foreground">
						It stops working after this day.
					</span>
				</span>
				<input
					type="date"
					value={
						value.expiresAt ? new Date(value.expiresAt).toISOString().slice(0, 10) : ""
					}
					onChange={(e) =>
						onChange({
							expiresAt: e.target.value
								? Date.parse(`${e.target.value}T23:59:59Z`)
								: null,
						})
					}
					className="h-9 rounded-lg border bg-white px-2 text-sm"
				/>
			</label>
		</>
	);
}

function LinkEditor({ d, link }: { d: Data; link: LinkRow }) {
	const revalidator = useRevalidator();
	const [v, setV] = useState<Partial<LinkRow>>(link);
	const [slug, setSlug] = useState(link.slug);
	const [busy, setBusy] = useState(false);
	const url = `${d.origin}/${slug}`;
	async function save(patch: Partial<LinkRow> = {}) {
		setBusy(true);
		try {
			await api(`/admin/share-links/${link.id}`, {
				method: "PUT",
				body: { ...v, ...patch, slug },
			});
			toast.success("Link saved");
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError
					? error.code === "slug_taken"
						? "Another link uses that address."
						: error.code === "bad_slug"
							? "Pick another address."
							: "Couldn't save."
					: "Couldn't save.",
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<section
			aria-label={link.name}
			className="flex flex-[1_1_340px] flex-col gap-4 rounded-xl border p-5"
		>
			<div className="flex flex-col gap-1">
				<Input
					aria-label="Name"
					value={v.name ?? ""}
					onChange={(e) => setV({ ...v, name: e.target.value })}
					className="h-9 text-base font-semibold"
				/>
				<label
					className="flex items-center gap-1 font-mono text-xs text-muted-foreground"
					dir="ltr"
				>
					{d.origin.replace(/^https?:\/\//, "")}/
					<input
						aria-label="Address"
						value={slug}
						onChange={(e) => setSlug(e.target.value)}
						disabled={link.slug === "before-your-call"}
						className="min-w-0 flex-1 rounded border bg-white px-1 py-0.5 text-foreground disabled:bg-transparent disabled:border-transparent"
					/>
				</label>
			</div>
			<div className="flex gap-2">
				<CopyButton text={url} label="Copy link" />
				<a
					href={`/${link.slug}`}
					target="_blank"
					rel="noreferrer"
					className={cn(buttonClass.ghost, "h-8 text-[13px]")}
				>
					<ExternalLink className="size-3.5" aria-hidden="true" />
					Open
				</a>
			</div>
			<LinkFields d={d} value={v} onChange={(p) => setV({ ...v, ...p })} />
			<div className="flex gap-2 border-t pt-4">
				<button
					type="button"
					onClick={() => save()}
					disabled={busy}
					className={buttonClass.primary}
				>
					Save
				</button>
				<button
					type="button"
					onClick={() => save({ enabled: !link.enabled })}
					disabled={busy}
					className={buttonClass.outline}
				>
					{link.enabled ? "Turn off" : "Turn on"}
				</button>
			</div>
		</section>
	);
}

function NewLink({
	d,
	onClose,
	onCreated,
}: {
	d: Data;
	onClose: () => void;
	onCreated: (id: string) => void;
}) {
	const revalidator = useRevalidator();
	const [v, setV] = useState<Partial<LinkRow>>({
		target: "before_call",
		locale: null,
		requireEmail: false,
		showTutor: true,
	});
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [busy, setBusy] = useState(false);
	async function create() {
		setBusy(true);
		try {
			const res = await api<{ id: string }>("/admin/share-links", {
				body: { ...v, name, slug: slug || name },
			});
			await revalidator.revalidate();
			onCreated(res.id);
			onClose();
			toast.success("Link made");
		} catch (error) {
			toast.error(
				error instanceof ApiError
					? error.code === "slug_taken"
						? "Another link uses that address."
						: error.code === "bad_slug"
							? "That address is taken by a page of the academy. Pick another."
							: error.code === "course_required"
								? "Pick a course."
								: "Couldn't make the link."
					: "Couldn't make the link.",
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>New link</DialogTitle>
					<DialogDescription>
						A short address that opens videos in the right language and counts visits.
					</DialogDescription>
				</DialogHeader>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Name</span>
					<Input
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="Webinar follow-up"
						className="h-9"
					/>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Address</span>
					<span
						className="flex items-center gap-1 font-mono text-xs text-muted-foreground"
						dir="ltr"
					>
						{d.origin.replace(/^https?:\/\//, "")}/
						<Input
							value={slug}
							onChange={(e) => setSlug(e.target.value)}
							placeholder={
								name
									? name
											.toLowerCase()
											.replace(/[^a-z0-9]+/g, "-")
											.replace(/^-|-$/g, "")
									: "webinar-dec"
							}
							className="h-8 flex-1 font-mono text-xs"
						/>
					</span>
				</label>
				<LinkFields d={d} value={v} onChange={(p) => setV({ ...v, ...p })} />
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Cancel
					</button>
					<button
						type="button"
						onClick={create}
						disabled={busy || !(name.trim() || slug.trim())}
						className={buttonClass.primary}
					>
						<Link2 className="size-4" aria-hidden="true" />
						Make link
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function BookingDialog({
	d,
	tool,
	onClose,
}: {
	d: Data;
	tool: "calendly" | "cal" | "google";
	onClose: () => void;
}) {
	const revalidator = useRevalidator();
	const [secret, setSecret] = useState(
		tool === "calendly" ? d.booking.calendlySigningKey : d.booking.calSecret,
	);
	const [emailInvitees, setEmailInvitees] = useState(d.booking.emailInvitees);
	const [urls, setUrls] = useState({ calendly: d.booking.calendlyUrl, cal: d.booking.calUrl });
	async function save(extra: Record<string, unknown> = {}) {
		const res = await api<{ booking: { calendlyUrl: string; calUrl: string } }>(
			"/admin/booking",
			{
				method: "PUT",
				body: {
					...(tool === "calendly"
						? { calendlySigningKey: secret }
						: tool === "cal"
							? { calSecret: secret }
							: {}),
					// Only a change made here: Settings › Emails has the same switch.
					...(emailInvitees === d.booking.emailInvitees ? {} : { emailInvitees }),
					...extra,
				},
			},
		);
		setUrls({ calendly: res.booking.calendlyUrl, cal: res.booking.calUrl });
		await revalidator.revalidate();
		return res;
	}
	const url = tool === "calendly" ? urls.calendly : urls.cal;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{tool === "calendly"
							? "Calendly"
							: tool === "cal"
								? "Cal.com"
								: "Google Calendar"}
					</DialogTitle>
					<DialogDescription>
						{tool === "google"
							? "Google Calendar's booking pages don't tell other apps about bookings, so there are no personal links. Add the pre-call link to the booking page's description and confirmation."
							: "When someone books, the academy makes them a personal pre-call link and emails it to them. You see who watched before the call on Learners."}
					</DialogDescription>
				</DialogHeader>
				{tool === "google" ? (
					<ol className="m-0 flex flex-col gap-2 ps-5 text-sm">
						<li>Open your appointment schedule in Google Calendar.</li>
						<li>
							Paste the pre-call link and the text from “Add to your booking
							confirmation email” into its description.
						</li>
						<li>
							Bookers can sign in with their email on the page to keep their progress.
						</li>
					</ol>
				) : (
					<div className="flex flex-col gap-4">
						{url ? (
							<label className="flex flex-col gap-1.5">
								<span className="text-sm font-medium">Webhook URL</span>
								<span className="flex gap-2">
									<Input readOnly value={url} className="h-9 font-mono text-xs" />
									<CopyButton text={url} />
								</span>
							</label>
						) : (
							<button
								type="button"
								onClick={() => save()}
								className={cn(buttonClass.outline, "self-start")}
							>
								Make the webhook URL
							</button>
						)}
						<ol className="m-0 flex flex-col gap-1.5 ps-5 text-sm text-zinc-700">
							{tool === "cal" ? (
								<>
									<li>
										In Cal.com, open Settings › Developer › Webhooks and add a
										webhook.
									</li>
									<li>
										Paste the URL above, and pick Booking created, Booking
										rescheduled and Booking cancelled.
									</li>
									<li>Set a secret there, and paste the same secret below.</li>
								</>
							) : (
								<>
									<li>
										Calendly adds webhooks through its API (on paid plans):
										create a webhook subscription for invitee.created and
										invitee.canceled.
									</li>
									<li>Use the URL above, and a signing key of your own.</li>
									<li>Paste the same signing key below.</li>
								</>
							)}
						</ol>
						<label className="flex flex-col gap-1.5">
							<span className="text-sm font-medium">
								{tool === "cal" ? "Secret" : "Signing key"}
							</span>
							<Input
								value={secret}
								onChange={(e) => setSecret(e.target.value)}
								type="password"
								autoComplete="off"
								className="h-9 font-mono text-xs"
							/>
							<span className="text-xs text-muted-foreground">
								Bookings that aren't signed with it are turned away.
							</span>
						</label>
						<label className="flex items-start justify-between gap-4">
							<span className="flex flex-col">
								<span className="text-sm font-medium">
									Email invitees their personal link
								</span>
								<span className="text-xs text-muted-foreground">
									Needs working email. Off: share the link from Learners yourself.
								</span>
							</span>
							<Switch checked={emailInvitees} onCheckedChange={setEmailInvitees} />
						</label>
					</div>
				)}
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Close
					</button>
					{tool !== "google" ? (
						<button
							type="button"
							onClick={async () => {
								try {
									await save();
									toast.success("Saved");
									onClose();
								} catch {
									toast.error("Couldn't save.");
								}
							}}
							className={buttonClass.primary}
						>
							Save
						</button>
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function PageSettings({ d, onClose }: { d: Data; onClose: () => void }) {
	const revalidator = useRevalidator();
	const c = d.beforeCall;
	const [courseId, setCourseId] = useState(c.courseId ?? "");
	const [lang, setLang] = useState<Locale>(d.locales[0] ?? "en");
	const [headline, setHeadline] = useState<Record<string, string>>(c.headline);
	const [intro, setIntro] = useState<Record<string, string>>(c.intro);
	const [topics, setTopics] = useState(c.topics.join(", "));
	const [agenda, setAgenda] = useState(
		c.agenda.map((a) => [a.time, a.title, a.detail].join(" | ")).join("\n"),
	);
	const [hostName, setHostName] = useState(c.hostName);
	const [hostRole, setHostRole] = useState(c.hostRole);
	async function save() {
		try {
			await api("/admin/before-call", {
				method: "PUT",
				body: {
					courseId,
					headline,
					intro,
					topics: topics
						.split(",")
						.map((t) => t.trim())
						.filter(Boolean),
					agenda: agenda
						.split("\n")
						.map((line) => line.split("|").map((x) => x.trim()))
						.filter((p) => p.some(Boolean))
						.map(([time, title, detail]) => ({
							time: time ?? "",
							title: title ?? "",
							detail: detail ?? "",
						})),
					hostName,
					hostRole,
				},
			});
			toast.success("Page saved");
			await revalidator.revalidate();
			onClose();
		} catch {
			toast.error("Couldn't save the page.");
		}
	}
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>“Before your call” page</DialogTitle>
					<DialogDescription>
						What people see when they open the pre-call link. Empty text uses the
						built-in wording, in each language.{" "}
						<a href="/before-your-call" target="_blank" rel="noreferrer">
							Open the page
						</a>
					</DialogDescription>
				</DialogHeader>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Videos from</span>
					<select
						value={courseId}
						onChange={(e) => setCourseId(e.target.value)}
						className="h-9 rounded-lg border bg-white px-2 text-sm"
					>
						<option value="">Pick a course</option>
						{d.courses.map((x) => (
							<option key={x.id} value={x.id}>
								{x.title} ({x.lessons} video{x.lessons === 1 ? "" : "s"})
							</option>
						))}
					</select>
					<span className="text-xs text-muted-foreground">
						Its published videos become the primer, in order. Make the course Link only
						if it shouldn't show on the home page.
					</span>
				</label>
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2">
						<span className="text-sm font-medium">Text</span>
						<div
							role="radiogroup"
							aria-label="Language"
							className="inline-flex rounded-lg bg-zinc-100 p-0.5"
						>
							{d.locales.map((l) => (
								// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one bar of buttons.
								<button
									key={l}
									type="button"
									role="radio"
									aria-checked={lang === l}
									onClick={() => setLang(l)}
									className={cn(
										"h-7 rounded-md px-2.5 font-mono text-xs uppercase",
										lang === l ? "bg-white shadow-xs" : "text-zinc-500",
									)}
								>
									{l}
								</button>
							))}
						</div>
					</div>
					<Input
						lang={lang}
						aria-label="Headline"
						value={headline[lang] ?? ""}
						onChange={(e) => setHeadline({ ...headline, [lang]: e.target.value })}
						placeholder="Walk into the call already knowing the basics."
						className="h-9"
					/>
					<Textarea
						lang={lang}
						aria-label="Intro"
						value={intro[lang] ?? ""}
						onChange={(e) => setIntro({ ...intro, [lang]: e.target.value })}
						rows={2}
						placeholder="Short videos you can watch before the call…"
					/>
				</div>
				<div className="flex gap-2">
					<label className="flex flex-1 flex-col gap-1.5">
						<span className="text-sm font-medium">Host name</span>
						<Input
							value={hostName}
							onChange={(e) => setHostName(e.target.value)}
							placeholder="From the booking, else this"
							className="h-9"
						/>
					</label>
					<label className="flex flex-1 flex-col gap-1.5">
						<span className="text-sm font-medium">Host role</span>
						<Input
							value={hostRole}
							onChange={(e) => setHostRole(e.target.value)}
							placeholder="Solutions engineer"
							className="h-9"
						/>
					</label>
				</div>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Topics they can pick</span>
					<Input
						value={topics}
						onChange={(e) => setTopics(e.target.value)}
						placeholder="Customer support, Integrations, Pricing"
						className="h-9"
					/>
					<span className="text-xs text-muted-foreground">
						Separated by commas. Shown in “Tell your host what to focus on”.
					</span>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">On the call</span>
					<Textarea
						value={agenda}
						onChange={(e) => setAgenda(e.target.value)}
						rows={3}
						className="field-sizing-fixed h-24 font-mono text-xs"
						placeholder={
							"0–5 | Your goals | What you want to get done\n5–20 | A live walkthrough | On your own use case"
						}
					/>
					<span className="text-xs text-muted-foreground">
						One line each: time | title | detail. Leave empty to hide the section.
					</span>
				</label>
				<DialogFooter>
					<button type="button" onClick={onClose} className={buttonClass.ghost}>
						Cancel
					</button>
					<button type="button" onClick={save} className={buttonClass.primary}>
						Save
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
