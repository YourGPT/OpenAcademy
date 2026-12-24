import { localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { isPlaceholderSiteUrl } from "@server/env";
import { can } from "@server/lib/permissions";
import { getSettings } from "@server/lib/settings";
import { Loader2, Lock } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, redirect, useRevalidator } from "react-router";
import { toast } from "sonner";
import { SETTINGS_SECTIONS } from "@/components/admin/nav";
import { visibleSections } from "@/components/admin/shell";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/general";

export async function loader({ context }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	const role = session?.user.role ?? null;
	if (!can(role, "settings.edit")) {
		const first = visibleSections(SETTINGS_SECTIONS, role)[0];
		throw redirect(first?.to ?? "/admin");
	}
	const values = await getSettings(db, ["academy", "access.mode", "notifications"]);
	let siteHost = "";
	let https = false;
	try {
		const url = new URL(env.SITE_URL);
		siteHost = url.host;
		https = url.protocol === "https:";
	} catch {
		// shown as not set
	}
	return {
		...values,
		siteHost,
		https,
		siteIsExample: isPlaceholderSiteUrl(env.SITE_URL),
		defaultLanguage: localeName(site.defaultLocale),
	};
}

const ACCESS = [
	{
		id: "public",
		title: "Anyone with the link",
		body: "Best for the pre-call link and the website.",
	},
	{ id: "email", title: "Anyone, after entering an email", body: "You'll see who watched what." },
	{
		id: "invite",
		title: "Invited people only",
		body: "People you invite under Learners, guests with a booked call, and your team.",
	},
] as const;

const NOTIFICATIONS = [
	{
		id: "upload",
		title: "A video folder is ready for review",
		body: "After an upload finishes checking.",
	},
	{
		id: "missing",
		title: "A folder is missing a required file",
		body: "Such as captions in the original language.",
	},
	{
		id: "handoff",
		title: "A learner asks to talk to a person",
		body: "Goes to the tutor's handoff email, or the contact email.",
	},
	{
		id: "weekly",
		title: "Weekly summary",
		body: "Learners, videos watched and top questions, on Monday mornings.",
	},
] as const;

function Section({
	title,
	sub,
	children,
}: {
	title: string;
	sub: string;
	children: React.ReactNode;
}) {
	return (
		<section className="flex flex-wrap gap-x-8 gap-y-4 border-b pb-7">
			<div className="flex flex-[1_1_240px] flex-col gap-1">
				<h2 className="m-0 text-base font-semibold">{title}</h2>
				<p className="m-0 text-sm leading-[1.55] text-muted-foreground">{sub}</p>
			</div>
			<div className="flex min-w-0 flex-[999_1_460px] flex-col gap-3.5">{children}</div>
		</section>
	);
}

type General = {
	name: string;
	contactEmail: string;
	timeZone: string;
	accessMode: Route.ComponentProps["loaderData"]["access.mode"];
	notifications: Route.ComponentProps["loaderData"]["notifications"];
};

/** The entries of `now` that differ from `before`. */
function changed<T extends object>(now: T, before: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(now).filter(([k, v]) => v !== before[k as keyof T]),
	) as Partial<T>;
}

/** Only what was changed here: this tab may be older than a change made elsewhere. */
function edits(form: General, from: General) {
	const { notifications: _all, ...rest } = changed(form, from);
	const notifications = changed(form.notifications, from.notifications);
	return Object.keys(notifications).length ? { ...rest, notifications } : rest;
}

export default function GeneralSettings({ loaderData }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const initial = useMemo<General>(
		() => ({
			name: loaderData.academy.name,
			contactEmail: loaderData.academy.contactEmail,
			timeZone: loaderData.academy.timeZone,
			accessMode: loaderData["access.mode"],
			notifications: loaderData.notifications,
		}),
		[loaderData],
	);
	const [form, setForm] = useState(initial);
	const [saving, setSaving] = useState(false);
	// Newer saved values replace the ones that weren't touched here.
	const base = useRef(initial);
	useEffect(() => {
		const from = base.current;
		base.current = initial;
		setForm((f) => ({
			...initial,
			...edits(f, from),
			notifications: {
				...initial.notifications,
				...changed(f.notifications, from.notifications),
			},
		}));
	}, [initial]);
	const dirty = JSON.stringify(form) !== JSON.stringify(initial);
	const timeZones = useMemo(() => {
		try {
			const zones = Intl.supportedValuesOf("timeZone");
			return zones.includes(form.timeZone) ? zones : [form.timeZone, ...zones];
		} catch {
			return [form.timeZone];
		}
	}, [form.timeZone]);

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setSaving(true);
		try {
			await api("/admin/settings/general", {
				method: "PUT",
				body: edits(form, initial),
			});
			toast.success("Settings saved");
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "invalid_email"
					? "Enter a valid contact email."
					: error instanceof ApiError && error.code === "name_required"
						? "The academy needs a name."
						: "Couldn't save. Try again.",
			);
		} finally {
			setSaving(false);
		}
	}

	return (
		<form onSubmit={save} className="flex flex-col gap-7">
			<Section
				title="Academy"
				sub="The basics. Logo, colors and layout are under Appearance."
			>
				<label className="flex max-w-[420px] flex-col gap-1.5">
					<span className="font-medium">Name</span>
					<Input
						value={form.name}
						maxLength={80}
						onChange={(e) => setForm({ ...form, name: e.target.value })}
						className="h-9 rounded-lg"
					/>
				</label>
				<label className="flex max-w-[420px] flex-col gap-1.5">
					<span className="font-medium">Contact email for learners</span>
					<Input
						type="email"
						value={form.contactEmail}
						onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
						className="h-9 rounded-lg"
						dir="ltr"
					/>
					<span className="text-xs text-muted-foreground">
						Shown in the footer and in emails. Replies to sign-in codes go here.
					</span>
				</label>
				<div className="flex flex-wrap gap-3.5">
					<div className="flex max-w-[260px] flex-[1_1_200px] flex-col gap-1.5">
						<span className="font-medium" id="tz-label">
							Time zone
						</span>
						<Select
							value={form.timeZone}
							onValueChange={(v) => setForm({ ...form, timeZone: v })}
						>
							<SelectTrigger
								aria-labelledby="tz-label"
								className="h-9 w-full rounded-lg"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent className="max-h-72">
								{timeZones.map((z) => (
									<SelectItem key={z} value={z}>
										{z}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex max-w-[260px] flex-[1_1_200px] flex-col gap-1.5">
						<span className="font-medium">Default language</span>
						<Link
							to="/admin/languages"
							className="flex h-9 items-center justify-between rounded-lg border px-3 text-foreground no-underline hover:bg-zinc-50"
						>
							{loaderData.defaultLanguage}
							<span className="text-xs text-zinc-600">Change in Languages</span>
						</Link>
					</div>
				</div>
			</Section>

			<Section title="Domain" sub="Where learners open the academy.">
				<span className="flex flex-wrap items-center gap-2">
					<span className="flex h-9 items-center rounded-lg border bg-zinc-50 px-3 font-mono text-[13px]">
						{loaderData.siteHost || "SITE_URL isn't set"}
					</span>
					{loaderData.https ? (
						<span className="flex h-9 items-center gap-1.5 rounded-lg border border-success-line bg-success-soft px-2.5 text-[13px] font-medium text-success">
							<Lock className="size-3.5" aria-hidden="true" />
							HTTPS on
						</span>
					) : null}
				</span>
				{loaderData.siteIsExample ? (
					<p className="m-0 text-[13px] text-warning">
						SITE_URL is still the example address. Set it to your academy's address so
						links in emails work.
					</p>
				) : null}
				<p className="m-0 text-[13px] leading-[1.55] text-zinc-600">
					Add or change the domain in Cloudflare under your Worker's Domains, then update
					SITE_URL. Without one, the academy runs at your{" "}
					<span className="font-mono">*.workers.dev</span> address.
				</p>
				<Link
					to="/admin/settings/system"
					className="self-start text-[13px] font-medium text-foreground"
				>
					See deploy settings in System
				</Link>
			</Section>

			<Section
				title="Who can watch"
				sub="The default for the portal. Each share link can still ask for an email."
			>
				<div role="radiogroup" aria-label="Who can watch" className="flex flex-col gap-2">
					{ACCESS.map((m) => {
						const selected = form.accessMode === m.id;
						return (
							// biome-ignore lint/a11y/useSemanticElements: radio cards, as in the design
							<button
								key={m.id}
								type="button"
								role="radio"
								aria-checked={selected}
								onClick={() => setForm({ ...form, accessMode: m.id })}
								className={cn(
									"flex items-start gap-3 rounded-[10px] border px-3.5 py-3 text-start",
									selected
										? "border-zinc-900 bg-zinc-50"
										: "border-zinc-200 bg-white",
								)}
							>
								<span
									className={cn(
										"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
										selected ? "border-zinc-900" : "border-zinc-400",
									)}
								>
									<span
										className={cn(
											"size-2 rounded-full",
											selected ? "bg-zinc-900" : "bg-transparent",
										)}
									/>
								</span>
								<span className="flex flex-col gap-0.5">
									<span className="font-medium">{m.title}</span>
									<span className="text-[13px] leading-normal text-muted-foreground">
										{m.body}
									</span>
								</span>
							</button>
						);
					})}
				</div>
				<p className="m-0 text-xs text-muted-foreground">
					Applies to every lesson. Course pages and the catalog stay open to everyone.
				</p>
			</Section>

			<Section
				title="Notifications"
				sub="Emails to the academy's contact email. Edit their text under Emails."
			>
				<div className="flex flex-col">
					{NOTIFICATIONS.map((n, i) => (
						<label
							key={n.id}
							className={cn("flex items-center gap-4 py-3", i > 0 && "border-t")}
						>
							<span className="flex flex-1 flex-col gap-0.5">
								<span className="font-medium">{n.title}</span>
								<span className="text-[13px] leading-normal text-muted-foreground">
									{n.body}
								</span>
							</span>
							<Switch
								checked={form.notifications[n.id]}
								onCheckedChange={(v) =>
									setForm({
										...form,
										notifications: { ...form.notifications, [n.id]: v },
									})
								}
							/>
						</label>
					))}
				</div>
			</Section>

			<div className="sticky bottom-0 -mt-3 flex items-center justify-end gap-3 border-t bg-white/95 py-3 backdrop-blur">
				{dirty ? (
					<span className="text-[13px] text-muted-foreground">Unsaved changes</span>
				) : null}
				<button
					type="button"
					disabled={!dirty || saving}
					onClick={() => setForm(initial)}
					className="h-9 rounded-lg px-3 font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-50"
				>
					Discard
				</button>
				<button
					type="submit"
					disabled={!dirty || saving}
					className="flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-4 font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
				>
					{saving ? (
						<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					) : null}
					Save changes
				</button>
			</div>
		</form>
	);
}
