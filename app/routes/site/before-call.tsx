import { isLocale, type Locale, localeName, translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { guestCookie, guestUserId } from "@server/lib/visitor";
import { touchActive } from "@server/services/analytics";
import { beforeCallData } from "@server/services/before-call";
import { loadPageView } from "@server/services/page-view";
import { findLink, linkStatus, recordVisit } from "@server/services/share-links";
import {
	CalendarCheck,
	CalendarPlus,
	Check,
	CircleCheck,
	Clock,
	PlayCircle,
	Sparkle,
	Video,
} from "lucide-react";
import { useState } from "react";
import { data, Link } from "react-router";
import { toast } from "sonner";
import { PageSections } from "@/components/page-sections";
import { formatTime } from "@/components/player/video-player";
import { SiteHeader } from "@/components/site-header";
import { Textarea } from "@/components/ui/textarea";
import { useTimeZone } from "@/hooks/use-time-zone";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/before-call";

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const ctx = getAppContext(context);
	const { env, db, session, site } = ctx;
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const token = (params as { token?: string }).token;
	const headers = new Headers();
	let viewerId = session?.user.id ?? null;
	let link = null;
	if (token) {
		// A personal link from a booked call: it shows their meeting and tracks what they watch.
		link = /^[a-z0-9]{6,20}$/.test(token) ? await findLink(db, token, "personal") : undefined;
		if (!link) throw data(null, { status: 404 });
		if (!session && link.userId) {
			headers.append("set-cookie", await guestCookie(env, db, request, link.userId));
			viewerId = link.userId;
		}
		if (!link.openedAt || !session || session.user.id === link.userId)
			await recordVisit(db, link, viewerId);
	} else {
		const via = new URL(request.url).searchParams.get("via");
		link =
			(via ? await findLink(db, via) : undefined) ?? (await findLink(db, "before-your-call"));
		if (link && linkStatus(link) === "off") throw data(null, { status: 404 });
		// A visit through another link was counted when it sent them here.
		if (link && !via) await recordVisit(db, link, viewerId);
		viewerId ??= await guestUserId(env, db, request);
	}
	if (viewerId && link?.userId === viewerId) await touchActive(db, viewerId);
	const page = await beforeCallData(db, { locale, viewerId, link: link ?? null });
	// Sections added in the page builder, around the page's own content.
	const view = await loadPageView(ctx, request, "@before-call", locale);
	return data(
		{
			locale,
			token: token ?? null,
			page,
			view: view!,
			languageNames: page.languages.map((l) => (isLocale(l) ? localeName(l) : l)),
		},
		{ headers },
	);
}

export function meta({ loaderData: d }: Route.MetaArgs): Route.MetaDescriptors {
	if (!d) return [];
	const title = `${d.page.headline} · ${d.page.academy}`;
	return [
		{ title },
		{ name: "description", content: d.page.intro },
		{ property: "og:title", content: title },
		{ property: "og:description", content: d.page.intro },
		...(d.token ? [{ name: "robots", content: "noindex" }] : []),
	];
}

function minutes(sec: number | null) {
	return sec ? formatTime(sec) : "";
}

export default function BeforeYourCall({ loaderData: d }: Route.ComponentProps) {
	return (
		<>
			<SiteHeader />
			<PageSections
				pageId={d.view.pageId}
				sections={d.view.sections}
				extras={d.view.extras}
				builtins={{ builtin: () => <BeforeCallMain d={d} /> }}
			/>
		</>
	);
}

function BeforeCallMain({ d }: { d: Route.ComponentProps["loaderData"] }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const p = d.page;
	const lessonHref = (slug: string) =>
		p.courseSlug ? path(`/courses/${p.courseSlug}/${slug}`) : "#";
	const total = p.videos.length;
	return (
		<main className="mx-auto flex max-w-[1120px] flex-col gap-10 px-8 pt-10 pb-20 max-sm:px-4">
			<section className="flex flex-wrap items-start gap-8">
				<div className="flex min-w-0 flex-[999_1_480px] flex-col gap-4">
					{p.personal && !p.personal.cancelled ? (
						<span className="flex items-center gap-2 self-start rounded-full border border-success-line bg-success-soft px-3 py-1 text-[13px] font-medium text-success">
							<CalendarCheck className="size-4" aria-hidden="true" />
							{t("beforeCall.booked")}
						</span>
					) : null}
					<h1 className="m-0 text-4xl leading-tight font-semibold tracking-[-0.03em] max-sm:text-3xl">
						{p.headline}
					</h1>
					<p className="m-0 max-w-2xl text-[17px] leading-relaxed text-zinc-600">
						{p.intro}
					</p>
					{total ? (
						<div className="flex flex-wrap gap-2 pt-1">
							<Link
								to={lessonHref(p.nextSlug ?? p.videos[0].slug)}
								className="flex h-11 items-center gap-2 rounded-lg bg-zinc-900 px-[18px] font-medium text-zinc-50 no-underline hover:bg-zinc-800"
							>
								<PlayCircle className="size-4" aria-hidden="true" />
								{p.started ? t("beforeCall.continue") : t("beforeCall.start")}
							</Link>
							{p.showTutor ? (
								<Link
									to={lessonHref(p.videos[0].slug)}
									className="flex h-11 items-center gap-2 rounded-lg border px-4 font-medium text-foreground no-underline hover:bg-zinc-50"
								>
									<Sparkle className="size-4 text-link" aria-hidden="true" />
									{t("beforeCall.askTutor")}
								</Link>
							) : null}
						</div>
					) : (
						<p className="m-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
							{t("beforeCall.noPrimer")}
						</p>
					)}
					{d.languageNames.length > 1 ? (
						<span className="text-sm text-muted-foreground">
							{t("beforeCall.languages", { langs: d.languageNames.join(", ") })}
						</span>
					) : null}
				</div>
				{p.personal ? <MeetingCard d={d} /> : null}
			</section>

			{total ? (
				<section aria-labelledby="primer-h" className="flex flex-col gap-4">
					<div className="flex flex-wrap items-end justify-between gap-3">
						<div className="flex flex-col gap-1">
							<h2 id="primer-h" className="m-0 text-xl font-semibold">
								{t("beforeCall.primerTitle")}
							</h2>
							<span className="text-sm text-muted-foreground">
								{t("beforeCall.primerSub")}
							</span>
						</div>
						<span className="flex items-center gap-3 text-sm text-zinc-600">
							{t("beforeCall.watchedOf", { n: p.watched, total })}
							<span className="h-1.5 w-28 overflow-hidden rounded-full bg-zinc-100">
								<span
									className="block h-full rounded-full bg-zinc-900"
									style={{
										width: `${Math.round((p.watched / total) * 100)}%`,
									}}
								/>
							</span>
						</span>
					</div>
					<ol className="m-0 flex list-none flex-col overflow-hidden rounded-xl border p-0">
						{p.videos.map((v, i) => (
							<li key={v.slug} className={cn(i > 0 && "border-t")}>
								<Link
									to={lessonHref(v.slug)}
									className="flex items-center gap-4 px-4 py-4 text-foreground no-underline hover:bg-zinc-50"
								>
									<span
										className={cn(
											"flex size-9 shrink-0 items-center justify-center rounded-lg",
											v.watched
												? "bg-success-soft text-success"
												: "bg-zinc-100 text-zinc-700",
										)}
									>
										{v.watched ? (
											<Check className="size-4" aria-hidden="true" />
										) : (
											<Video className="size-4" aria-hidden="true" />
										)}
									</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="text-xs text-muted-foreground">
											{t("beforeCall.videoN", {
												n: v.n,
												len: minutes(v.durationSec),
											})}
										</span>
										<span className="font-medium">{v.title}</span>
									</span>
									<span
										className={cn(
											"rounded-lg border px-3 py-1.5 text-[13px] font-medium",
											v.watched
												? "border-success-line bg-success-soft text-success"
												: "bg-white",
										)}
									>
										{v.watched
											? t("beforeCall.watched")
											: t("beforeCall.watch")}
									</span>
								</Link>
							</li>
						))}
					</ol>
				</section>
			) : null}

			<div className="flex flex-wrap items-start gap-8">
				{p.agenda.length ? (
					<section
						aria-labelledby="call-h"
						className="flex flex-[1_1_320px] flex-col gap-3"
					>
						<div className="flex flex-col gap-1">
							<h2 id="call-h" className="m-0 text-xl font-semibold">
								{t("beforeCall.onCallTitle")}
							</h2>
							<span className="text-sm text-muted-foreground">
								{t("beforeCall.onCallSub")}
							</span>
						</div>
						<ol className="m-0 flex list-none flex-col overflow-hidden rounded-xl border p-0">
							{p.agenda.map((a, i) => (
								<li
									key={a.title}
									className={cn("flex gap-4 px-4 py-3.5", i > 0 && "border-t")}
								>
									<span
										dir="ltr"
										className="w-14 shrink-0 font-mono text-[13px] text-muted-foreground"
									>
										{a.time}
									</span>
									<span className="flex flex-col">
										<span className="font-medium">{a.title}</span>
										{a.detail ? (
											<span className="text-sm text-zinc-600">
												{a.detail}
											</span>
										) : null}
									</span>
								</li>
							))}
						</ol>
					</section>
				) : null}
				{p.personal && !p.personal.cancelled ? <FocusForm d={d} /> : null}
			</div>

			{p.showTutor && total ? (
				<section className="flex flex-wrap items-center gap-4 rounded-xl bg-zinc-950 p-5 text-zinc-50">
					<Sparkle className="size-5 shrink-0 text-blue-300" aria-hidden="true" />
					<span className="flex-[1_1_320px] text-sm leading-relaxed text-zinc-200">
						{t("beforeCall.tutorNote")}
					</span>
					<Link
						to={lessonHref(p.videos[0].slug)}
						className="flex h-9 items-center rounded-lg bg-zinc-50 px-3.5 text-sm font-medium text-zinc-950 no-underline hover:bg-white"
					>
						{t("beforeCall.askTutor")}
					</Link>
				</section>
			) : null}
		</main>
	);
}

type Data = Route.ComponentProps["loaderData"];

function MeetingCard({ d }: { d: Data }) {
	const t = useT();
	const locale = useLocale();
	const personal = d.page.personal!;
	const m = personal.meeting;
	const visitorZone = useTimeZone();
	const tz = m?.timeZone ?? visitorZone;
	const date = m?.startsAt
		? new Intl.DateTimeFormat(locale, {
				weekday: "long",
				day: "numeric",
				month: "long",
				timeZone: tz,
			}).format(m.startsAt)
		: null;
	const time = m?.startsAt
		? new Intl.DateTimeFormat(locale, {
				hour: "numeric",
				minute: "2-digit",
				timeZoneName: "short",
				timeZone: tz,
			}).format(m.startsAt)
		: null;
	const length = m?.startsAt && m.endsAt ? Math.round((m.endsAt - m.startsAt) / 60_000) : null;
	async function cancel() {
		try {
			const res = await api<{ url: string | null }>("/before-call/cancel", {
				body: { slug: personal.slug },
			});
			if (res.url) window.location.href = res.url;
		} catch {
			toast.error(translate(locale, "errors.generic"));
		}
	}
	return (
		<aside className="flex flex-[1_1_320px] flex-col gap-4 rounded-xl border p-5 shadow-xs">
			{personal.cancelled ? (
				<p className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
					{t("beforeCall.cancelled")}
				</p>
			) : null}
			<div className="flex flex-col gap-1">
				<span className="font-semibold">{m?.title ?? d.page.academy}</span>
				{length ? (
					<span className="text-sm text-muted-foreground">
						{t("beforeCall.duration", { n: length })}
					</span>
				) : null}
			</div>
			{date ? (
				<div className="flex flex-col gap-1.5 text-sm">
					<span className="flex items-center gap-2">
						<CalendarCheck
							className="size-4 text-muted-foreground"
							aria-hidden="true"
						/>
						{date}
					</span>
					<span className="flex items-center gap-2">
						<Clock className="size-4 text-muted-foreground" aria-hidden="true" />
						{time}
					</span>
					{m?.joinUrl ? (
						<a
							href={m.joinUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-center gap-2 break-all"
						>
							<Video
								className="size-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
							{t("beforeCall.join")}
						</a>
					) : null}
				</div>
			) : null}
			{d.page.hostName ? (
				<span className="text-sm text-zinc-600">
					{d.page.hostName}
					{d.page.hostRole ? ` · ${d.page.hostRole}` : ""}
				</span>
			) : null}
			{!personal.cancelled ? (
				<>
					<div className="flex flex-wrap gap-2">
						{m?.startsAt ? (
							<a
								href={`/api/before-call/${personal.slug}/calendar.ics?locale=${locale}`}
								className="flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium text-foreground no-underline hover:bg-zinc-50"
							>
								<CalendarPlus className="size-4" aria-hidden="true" />
								{t("beforeCall.addToCalendar")}
							</a>
						) : null}
						{m?.rescheduleUrl ? (
							<a
								href={m.rescheduleUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="flex h-9 items-center rounded-lg border px-3 text-sm font-medium text-foreground no-underline hover:bg-zinc-50"
							>
								{t("beforeCall.reschedule")}
							</a>
						) : null}
					</div>
					{m?.cancelUrl ? (
						<button
							type="button"
							onClick={cancel}
							className="self-start text-start text-sm text-zinc-600 underline underline-offset-2 hover:text-foreground"
						>
							{t("beforeCall.cancel")}
						</button>
					) : null}
				</>
			) : null}
		</aside>
	);
}

const TEAM_SIZES = ["1-10", "11-50", "51-200", "200+"];

function FocusForm({ d }: { d: Data }) {
	const t = useT();
	const personal = d.page.personal!;
	const [topics, setTopics] = useState<string[]>([]);
	const [teamSize, setTeamSize] = useState<string | null>(null);
	const [note, setNote] = useState("");
	const [sent, setSent] = useState(personal.focusSent);
	const [busy, setBusy] = useState(false);
	async function send(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			await api("/before-call/focus", {
				body: { slug: personal.slug, topics, teamSize, note },
			});
			setSent(true);
		} catch {
			toast.error(t("errors.generic"));
		} finally {
			setBusy(false);
		}
	}
	return (
		<section
			aria-labelledby="focus-h"
			className="flex flex-[1_1_380px] flex-col gap-4 rounded-xl border p-5"
		>
			<div className="flex flex-col gap-1">
				<h2 id="focus-h" className="m-0 text-xl font-semibold">
					{t("beforeCall.focusTitle")}
				</h2>
				<span className="text-sm text-muted-foreground">
					{d.page.hostName
						? t("beforeCall.focusSub", { host: d.page.hostName })
						: t("beforeCall.focusSubAny")}
				</span>
			</div>
			{sent ? (
				<p className="m-0 flex items-center gap-2 rounded-lg border border-success-line bg-success-soft px-3 py-2 text-sm text-success">
					<CircleCheck className="size-4" aria-hidden="true" />
					{t("beforeCall.sent")}
				</p>
			) : (
				<form onSubmit={send} className="flex flex-col gap-4">
					{d.page.topics.length ? (
						<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
							<legend className="mb-2 p-0 text-sm font-medium">
								{t("beforeCall.topics")}
							</legend>
							<div className="flex flex-wrap gap-2">
								{d.page.topics.map((topic) => {
									const on = topics.includes(topic);
									return (
										<button
											key={topic}
											type="button"
											aria-pressed={on}
											onClick={() =>
												setTopics(
													on
														? topics.filter((x) => x !== topic)
														: [...topics, topic],
												)
											}
											className={cn(
												"h-8 rounded-full border px-3 text-[13px]",
												on
													? "border-zinc-900 bg-zinc-900 text-zinc-50"
													: "bg-white hover:bg-zinc-50",
											)}
										>
											{topic}
										</button>
									);
								})}
							</div>
						</fieldset>
					) : null}
					<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
						<legend className="mb-2 p-0 text-sm font-medium">
							{t("beforeCall.teamSize")}
						</legend>
						<div
							role="radiogroup"
							className="inline-flex self-start rounded-lg bg-zinc-100 p-0.5"
						>
							{TEAM_SIZES.map((s) => (
								// biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one bar of buttons.
								<button
									key={s}
									type="button"
									role="radio"
									aria-checked={teamSize === s}
									onClick={() => setTeamSize(s)}
									dir="ltr"
									className={cn(
										"h-8 rounded-md px-3 text-[13px] font-medium",
										teamSize === s ? "bg-white shadow-xs" : "text-zinc-600",
									)}
								>
									{s.replace("-", "–")}
								</button>
							))}
						</div>
					</fieldset>
					<label className="flex flex-col gap-1.5">
						<span className="text-sm font-medium">{t("beforeCall.note")}</span>
						<Textarea
							value={note}
							onChange={(e) => setNote(e.target.value)}
							rows={3}
							maxLength={1500}
							className="field-sizing-fixed h-24"
						/>
					</label>
					<button
						type="submit"
						disabled={busy || (!topics.length && !teamSize && !note.trim())}
						className="flex h-10 items-center self-start rounded-lg bg-zinc-900 px-4 text-sm font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
					>
						{t("beforeCall.send")}
					</button>
				</form>
			)}
		</section>
	);
}
