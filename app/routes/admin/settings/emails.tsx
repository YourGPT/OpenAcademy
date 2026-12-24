import { type Locale, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { emailSenders } from "@server/lib/email";
import {
	EMAIL_LIMITS,
	EMAILS,
	type EmailDef,
	type EmailGroup,
	type EmailKind,
	emailDef,
	INACTIVE_DAYS,
	isEmailKind,
	longFooters,
} from "@server/lib/email-model";
import { can } from "@server/lib/permissions";
import { getSettings } from "@server/lib/settings";
import { editedEmails, emailLogo, emailSwitches } from "@server/services/emails";
import { useState } from "react";
import { Link, redirect, useRevalidator } from "react-router";
import { toast } from "sonner";
import { buttonClass, Pill, type PillTone } from "@/components/admin/bits";
import {
	Field,
	inputClass,
	LanguageTabs,
	SwitchRow,
	textareaClass,
} from "@/components/admin/editor-bits";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/emails";

type Status = "queued" | "sending" | "sent" | "logged" | "skipped" | "failed";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, env, session, site } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "emails.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const [switches, edited, stored, counts, recent] = await Promise.all([
		emailSwitches(db),
		editedEmails(db),
		getSettings(db, ["emails.brand", "emails.options", "academy"]),
		db.$client
			.prepare(
				"SELECT kind, COUNT(*) AS n FROM email_sends WHERE status = 'sent' AND created_at > ?1 GROUP BY kind",
			)
			.bind(Date.now() - 30 * 86_400_000)
			.all<{ kind: string; n: number }>(),
		db.$client
			.prepare(
				"SELECT id, kind, email, status, error, created_at AS at FROM email_sends WHERE email != '' ORDER BY created_at DESC LIMIT 15",
			)
			.all<{
				id: string;
				kind: string;
				email: string;
				status: Status;
				error: string | null;
				at: number;
			}>(),
	]);
	return {
		switches,
		edited: [...edited],
		brand: stored["emails.brand"],
		inactiveDays: stored["emails.options"].inactiveDays,
		contactEmail: stored.academy.contactEmail,
		hasLogo: !!emailLogo(site),
		sent: Object.fromEntries(counts.results.map((r) => [r.kind, r.n])),
		recent: recent.results,
		noSender: emailSenders(env).length === 1,
		locales: site.locales as Locale[],
		defaultLocale: site.defaultLocale as Locale,
	};
}

const GROUPS: { id: EmailGroup; title: string; sub: string }[] = [
	{
		id: "learners",
		title: "Learners",
		sub: "About something they did. Every learner gets these.",
	},
	{
		id: "news",
		title: "Course news",
		sub: "Only for learners who opted in to course news. Each has an unsubscribe link.",
	},
	{ id: "team", title: "Your team", sub: "About running the academy." },
	{
		id: "access",
		title: "Getting in",
		sub: "People can't sign in without these, so they're always on. You can still edit them.",
	},
];

const STATUS: Record<Status, { label: string; tone: PillTone }> = {
	queued: { label: "Waiting", tone: "info" },
	sending: { label: "Sending", tone: "info" },
	sent: { label: "Sent", tone: "ok" },
	logged: { label: "Not sent: no sender", tone: "warn" },
	skipped: { label: "Skipped", tone: "off" },
	failed: { label: "Failed", tone: "error" },
};

export default function EmailsSettings({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [switches, setSwitches] = useState(d.switches);

	async function toggle(kind: EmailKind, enabled: boolean) {
		setSwitches((s) => ({ ...s, [kind]: enabled }));
		try {
			await api(`/admin/emails/${kind}/switch`, { method: "PUT", body: { enabled } });
			toast.success(`“${emailDef(kind).name}” is ${enabled ? "on" : "off"}.`);
			await revalidator.revalidate();
		} catch {
			setSwitches((s) => ({ ...s, [kind]: !enabled }));
			toast.error("Couldn't change it. Try again.");
		}
	}

	return (
		<>
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-xl font-semibold tracking-[-0.01em]">Emails</h2>
				<p className="m-0 max-w-2xl text-sm leading-[1.55] text-muted-foreground">
					Every email the academy sends, and what sends it. Switch each one on or off, and
					edit its blocks and texts in every language.
				</p>
			</div>
			{d.noSender ? (
				<p className="m-0 rounded-lg border border-warning-line bg-warning-soft px-3 py-2.5 text-[13px] text-amber-800">
					No email sender is set up, so nothing is delivered yet. Set EMAIL_FROM and Email
					Sending, or SMTP_URL.
				</p>
			) : null}
			{GROUPS.map((g) => (
				<section
					key={g.id}
					aria-labelledby={`emails-${g.id}`}
					className="flex flex-col gap-2"
				>
					<div className="flex flex-col">
						<h3 id={`emails-${g.id}`} className="m-0 text-base font-semibold">
							{g.title}
						</h3>
						<span className="text-[13px] text-muted-foreground">
							{g.sub}
							{g.id === "team"
								? d.contactEmail
									? ` Notices go to ${d.contactEmail}, handoffs to the tutor's address, and call notes to the host.`
									: " Add a contact email under General to get them."
								: ""}
						</span>
					</div>
					<ul className="m-0 flex list-none flex-col rounded-xl border p-0">
						{(EMAILS as readonly EmailDef[])
							.filter((e) => e.group === g.id)
							.map((e, i) => {
								const kind = e.id as EmailKind;
								const sent = d.sent[kind];
								return (
									<li
										key={kind}
										className={cn(
											"flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3",
											i > 0 && "border-t",
										)}
									>
										<span className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
											<span className="flex flex-wrap items-center gap-2 text-sm font-medium">
												{e.name}
												{d.edited.includes(kind) ? (
													<Pill tone="info">Edited</Pill>
												) : null}
											</span>
											<span className="text-[13px] leading-normal text-muted-foreground">
												{e.event}
												{sent ? ` · ${sent} sent in 30 days` : ""}
											</span>
										</span>
										<Link
											to={`/admin/emails/${kind}`}
											aria-label={`Edit ${e.name}`}
											className="inline-flex h-8 items-center rounded-lg border px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
										>
											Edit
										</Link>
										{e.locked ? (
											<span className="w-[60px] text-center text-xs text-muted-foreground">
												Always on
											</span>
										) : (
											<span className="flex w-[60px] justify-center">
												<Switch
													aria-label={`Send ${e.name}`}
													checked={switches[kind]}
													onCheckedChange={(on) => toggle(kind, on)}
												/>
											</span>
										)}
									</li>
								);
							})}
					</ul>
				</section>
			))}
			<LookForm d={d} />
			<section aria-labelledby="emails-recent" className="flex flex-col gap-2">
				<div className="flex flex-col">
					<h3 id="emails-recent" className="m-0 text-base font-semibold">
						Recent emails
					</h3>
					<span className="text-[13px] text-muted-foreground">
						The last 15. “Sent” means the email provider accepted it. Sign-in codes
						aren't listed.
					</span>
				</div>
				{d.recent.length ? (
					<div className="overflow-x-auto rounded-xl border">
						<table className="w-full border-collapse text-[13px]">
							<thead className="bg-zinc-50 text-start text-xs text-muted-foreground">
								<tr>
									<th className="px-4 py-2 text-start font-medium">Email</th>
									<th className="px-4 py-2 text-start font-medium">To</th>
									<th className="px-4 py-2 text-start font-medium">When (UTC)</th>
									<th className="px-4 py-2 text-start font-medium">Status</th>
								</tr>
							</thead>
							<tbody>
								{d.recent.map((r) => (
									<tr key={r.id} className="border-t align-top">
										<td className="px-4 py-2 font-medium">
											{isEmailKind(r.kind) ? emailDef(r.kind).name : r.kind}
										</td>
										<td className="px-4 py-2">{r.email}</td>
										<td className="whitespace-nowrap px-4 py-2 text-muted-foreground">
											{new Date(r.at).toLocaleString("en", {
												timeZone: "UTC",
												month: "short",
												day: "numeric",
												hour: "2-digit",
												minute: "2-digit",
												hourCycle: "h23",
											})}
										</td>
										<td className="px-4 py-2">
											<Pill tone={STATUS[r.status].tone}>
												{STATUS[r.status].label}
											</Pill>
											{r.error ? (
												<span className="mt-1 block max-w-[280px] break-words text-xs text-muted-foreground">
													{r.error}
												</span>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<p className="m-0 rounded-xl border border-dashed px-4 py-6 text-center text-[13px] text-muted-foreground">
						No emails yet.
					</p>
				)}
			</section>
		</>
	);
}

/** Colors, logo and footer for every email, and when the inactivity reminder goes out. */
function LookForm({ d }: { d: Route.ComponentProps["loaderData"] }) {
	const revalidator = useRevalidator();
	const [brand, setBrand] = useState(d.brand);
	const [days, setDays] = useState(String(d.inactiveDays));
	const [lang, setLang] = useState<Locale>(d.defaultLocale);
	const [saving, setSaving] = useState(false);
	const validDays =
		/^\d+$/.test(days) &&
		Number(days) >= INACTIVE_DAYS.min &&
		Number(days) <= INACTIVE_DAYS.max;
	const validColors = [brand.accent, brand.background].every((x) => /^#[0-9a-f]{6}$/i.test(x));
	const tooLong = longFooters(brand.footer) as Locale[];
	const dirty =
		JSON.stringify(brand) !== JSON.stringify(d.brand) || days !== String(d.inactiveDays);

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setSaving(true);
		try {
			await api("/admin/emails/settings", {
				method: "PUT",
				body: { brand, inactiveDays: Number(days) },
			});
			toast.success("Email settings saved");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't save. Try again.");
		} finally {
			setSaving(false);
		}
	}
	const color = (key: "accent" | "background", label: string) => (
		<Field label={label} htmlFor={`email-${key}`}>
			<span className="flex items-center gap-2">
				<input
					type="color"
					aria-label={`Pick: ${label}`}
					value={/^#[0-9a-f]{6}$/i.test(brand[key]) ? brand[key] : "#18181b"}
					onChange={(e) => setBrand({ ...brand, [key]: e.target.value.toUpperCase() })}
					className="size-9 shrink-0 cursor-pointer rounded-lg border bg-white p-1"
				/>
				<input
					id={`email-${key}`}
					className={cn(inputClass, "w-28 font-mono")}
					value={brand[key]}
					maxLength={7}
					onChange={(e) => setBrand({ ...brand, [key]: e.target.value })}
				/>
			</span>
		</Field>
	);
	return (
		<form onSubmit={save} aria-label="Look and timing" className="flex flex-col gap-3">
			<div className="flex flex-col">
				<h3 className="m-0 text-base font-semibold">Look and timing</h3>
				<span className="text-[13px] text-muted-foreground">The same in every email.</span>
			</div>
			<div className="flex flex-col gap-4 rounded-xl border p-4">
				<div className="flex flex-wrap gap-6">
					{color("accent", "Buttons and links")}
					{color("background", "Background")}
				</div>
				<SwitchRow
					label="Show the logo"
					hint={
						d.hasLogo
							? "Off: the academy's name."
							: "Needs a PNG, JPEG or WebP logo in Appearance. Until then, the academy's name shows."
					}
					checked={brand.showLogo}
					onChange={(showLogo) => setBrand({ ...brand, showLogo })}
				/>
				<div className="flex flex-col gap-2">
					<LanguageTabs locales={d.locales} value={lang} onChange={setLang} />
					<Field
						label={`Footer · ${localeName(lang)}`}
						htmlFor="email-footer"
						hint="Small print under every email. Many countries ask for a postal address in course news."
					>
						<textarea
							id="email-footer"
							dir="auto"
							className={textareaClass}
							value={brand.footer[lang] ?? ""}
							placeholder={brand.footer[d.defaultLocale]}
							onChange={(e) =>
								setBrand({
									...brand,
									footer: { ...brand.footer, [lang]: e.target.value },
								})
							}
						/>
						{tooLong.length ? (
							<span role="alert" className="text-xs text-red-700">
								The footer in {tooLong.map(localeName).join(", ")} is too long. The
								limit is {EMAIL_LIMITS.footer.toLocaleString("en")} characters.
							</span>
						) : null}
					</Field>
				</div>
				<Field
					label="Days without a visit before the inactivity reminder"
					htmlFor="email-days"
					hint={`From ${INACTIVE_DAYS.min} to ${INACTIVE_DAYS.max}. Sent once each time a learner stops.`}
				>
					<input
						id="email-days"
						type="number"
						min={INACTIVE_DAYS.min}
						max={INACTIVE_DAYS.max}
						className={cn(inputClass, "w-28")}
						value={days}
						onChange={(e) => setDays(e.target.value)}
					/>
				</Field>
				<button
					type="submit"
					disabled={!dirty || saving || !validDays || !validColors || tooLong.length > 0}
					className={cn(buttonClass.primary, "self-start")}
				>
					{saving ? "Saving…" : "Save look and timing"}
				</button>
			</div>
		</form>
	);
}
