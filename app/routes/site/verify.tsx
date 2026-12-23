import { isLocale, type Locale, translate } from "@locales/index";
import { countVerifyView, verifyLookup } from "@server/api/certification";
import { getAppContext } from "@server/context";
import { siteOrigin } from "@server/env";
import { BadgeCheck, Check, CircleAlert, Clock, ShieldX } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { SiteHeader } from "@/components/site-header";
import { Input } from "@/components/ui/input";
import { useTimeZone } from "@/hooks/use-time-zone";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/verify";

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const { env, db, site } = getAppContext(context);
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const origin = siteOrigin(env, request);
	if (!params.certId) return { locale, origin, checkedAt: Date.now(), result: null };
	const result = await verifyLookup(env, db, params.certId, locale, request);
	if (result.status !== "unknown") await countVerifyView(db, result.id);
	return { locale, origin, checkedAt: Date.now(), result };
}

export function meta({ loaderData: d }: Route.MetaArgs): Route.MetaDescriptors {
	if (!d?.result || d.result.status === "unknown")
		return [
			{ title: d ? translate(d.locale, "verify.checkTitle") : "" },
			{ name: "robots", content: "noindex" },
		];
	const r = d.result;
	const title = `${r.name} · ${r.course.title}`;
	const description = `${r.academy} · ${r.id}`;
	const tags: Route.MetaDescriptors = [
		{ title },
		{ name: "description", content: description },
		// Names are personal: shared links show a preview, but search engines don't list them.
		{ name: "robots", content: "noindex" },
		{ property: "og:title", content: title },
		{ property: "og:description", content: description },
		{ property: "og:url", content: r.url },
		{ property: "og:type", content: "website" },
	];
	if (r.files) {
		tags.push(
			{ property: "og:image", content: `${d.origin}${r.files.preview}` },
			{ property: "og:image:width", content: "1600" },
			{ property: "og:image:height", content: r.layout === "portrait" ? "2262" : "1131" },
			{ name: "twitter:card", content: "summary_large_image" },
		);
	}
	if (r.status === "valid") {
		tags.push({
			"script:ld+json": {
				"@context": "https://schema.org",
				"@type": "EducationalOccupationalCredential",
				name: r.course.title,
				credentialCategory: "certificate",
				identifier: r.id,
				url: r.url,
				dateCreated: new Date(r.issuedAt).toISOString(),
				...(r.expiresAt ? { validUntil: new Date(r.expiresAt).toISOString() } : {}),
				recognizedBy: { "@type": "Organization", name: r.academy, url: d.origin },
				about: { "@type": "Course", name: r.course.title },
			},
		});
	}
	return tags;
}

export default function VerifyPage({ loaderData: d }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const timeZone = useTimeZone();
	const date = (ms: number) =>
		new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone }).format(ms);
	const r = d.result;

	return (
		<>
			<SiteHeader />
			<main className="mx-auto flex max-w-[1080px] flex-col gap-7 px-8 pt-10 pb-[72px] max-sm:px-4">
				{r ? (
					<StatusBanner d={d} date={date} />
				) : (
					<h1 className="m-0 text-3xl font-semibold tracking-[-0.02em]">
						{t("verify.checkTitle")}
					</h1>
				)}
				{r && r.status !== "unknown" ? (
					<>
						<div className="flex flex-wrap items-start gap-7">
							<section
								aria-label={t("certPage.title")}
								className="min-w-0 flex-[999_1_520px]"
							>
								{r.files ? (
									<img
										src={r.files.preview}
										alt={t("verify.imageAlt", {
											name: r.name,
											course: r.course.title,
										})}
										width={r.layout === "portrait" ? 2480 : 3508}
										height={r.layout === "portrait" ? 3508 : 2480}
										className={cn(
											"block h-auto w-full rounded-md bg-zinc-100 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_24px_48px_-28px_rgba(0,0,0,0.35)]",
											r.status === "expired" && "opacity-60 grayscale",
										)}
									/>
								) : (
									<div className="flex aspect-[3508/2480] items-center justify-center rounded-md border border-dashed border-red-200 bg-red-50/40 text-red-700">
										<ShieldX className="size-10" aria-hidden="true" />
									</div>
								)}
							</section>
							<section className="flex-[1_1_340px] overflow-hidden rounded-xl border bg-white">
								<h2 className="m-0 px-5 pt-5 pb-3 text-lg font-semibold">
									{t("verify.details")}
								</h2>
								<dl className="m-0 px-5 pb-2">
									{[
										[t("verify.holder"), r.name],
										[t("verify.course"), r.course.title],
										[t("verify.issued"), date(r.issuedAt)],
										[
											t("verify.expires"),
											r.expiresAt ? date(r.expiresAt) : t("verify.never"),
										],
										[t("verify.id"), r.id, "mono"],
										...(r.score !== null
											? [[t("verify.score"), `${r.score}%`]]
											: []),
										[t("verify.issuer"), r.academy],
									].map(([k, v, font]) => (
										<div key={k} className="flex gap-3 border-t py-3">
											<dt className="w-[110px] shrink-0 text-muted-foreground">
												{k}
											</dt>
											<dd
												className={cn(
													"m-0 flex-1 font-medium",
													font === "mono" && "font-mono",
												)}
												dir={font === "mono" ? "ltr" : undefined}
											>
												{v}
											</dd>
										</div>
									))}
								</dl>
								{r.test && !r.skills.length ? (
									<p className="m-0 border-t px-5 py-3 text-xs text-muted-foreground">
										{t("verify.tested", {
											count: r.test.count,
											bank: r.test.bank,
											pct: r.test.pct,
										})}
									</p>
								) : null}
								{r.files ? (
									<div className="border-t px-5 py-3">
										<a
											href={`${r.files.pdf}${r.files.pdf.includes("?") ? "&" : "?"}download`}
											className="text-sm font-medium"
										>
											{t("verify.download")}
										</a>
									</div>
								) : null}
							</section>
						</div>
						<div className="flex flex-wrap items-stretch gap-7">
							{r.skills.length ? (
								<section className="flex min-w-0 flex-[999_1_520px] flex-col gap-3 rounded-xl border bg-white p-5">
									<h2 className="m-0 text-base font-semibold">
										{t("verify.skillsTitle", { name: r.name.split(" ")[0] })}
									</h2>
									<ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-x-5 gap-y-2.5 p-0">
										{r.skills.map((s) => (
											<li
												key={s}
												className="flex gap-2.5 text-sm leading-normal"
											>
												<Check
													className="mt-0.5 size-4 shrink-0 text-success"
													aria-hidden="true"
												/>
												{s}
											</li>
										))}
									</ul>
									{r.test ? (
										<span className="text-xs text-muted-foreground">
											{t("verify.tested", {
												count: r.test.count,
												bank: r.test.bank,
												pct: r.test.pct,
											})}
										</span>
									) : null}
								</section>
							) : null}
							{r.course.slug ? (
								<section className="flex flex-[1_1_340px] flex-col gap-3 rounded-xl bg-zinc-950 p-5 text-zinc-50">
									<span className="text-base font-semibold">
										{t("verify.ctaTitle")}
									</span>
									<span className="text-sm leading-relaxed text-zinc-300">
										{t("verify.ctaBody")}
									</span>
									<Link
										to={path(`/courses/${r.course.slug}`)}
										className="mt-auto flex h-9 items-center self-start rounded-lg bg-zinc-50 px-3.5 text-sm font-medium text-zinc-950 no-underline hover:bg-white"
									>
										{t("verify.ctaButton")}
									</Link>
								</section>
							) : null}
						</div>
					</>
				) : null}
				<CheckForm initial={r?.status === "unknown" ? r.id : ""} />
			</main>
		</>
	);
}

type Data = Route.ComponentProps["loaderData"];

function StatusBanner({ d, date }: { d: Data; date: (ms: number) => string }) {
	const t = useT();
	const r = d.result!;
	if (r.status === "valid") {
		return (
			<div
				role="status"
				className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-success-line bg-success-soft px-5 py-4"
			>
				<BadgeCheck className="size-6 text-success" aria-hidden="true" />
				<span className="flex flex-[1_1_320px] flex-col gap-0.5">
					<h1 className="m-0 text-base font-semibold text-emerald-800">
						{t("verify.validTitle")}
					</h1>
					<span className="text-[13px] text-success">
						{t("verify.validBody", { academy: r.academy, date: date(d.checkedAt) })}
					</span>
				</span>
			</div>
		);
	}
	const [title, body, Icon] =
		r.status === "revoked"
			? [
					t("verify.revokedTitle"),
					t("verify.revokedBody", {
						academy: r.academy,
						date: date(r.revokedAt ?? d.checkedAt),
					}),
					ShieldX,
				]
			: r.status === "expired"
				? [
						t("verify.expiredTitle"),
						t("verify.expiredBody", { date: date(r.expiresAt ?? d.checkedAt) }),
						Clock,
					]
				: [t("verify.unknownTitle"), t("verify.unknownBody", { id: r.id }), CircleAlert];
	return (
		<div
			role="alert"
			className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-red-200 bg-red-50 px-5 py-4"
		>
			<Icon className="size-6 text-red-700" aria-hidden="true" />
			<span className="flex flex-[1_1_320px] flex-col gap-0.5">
				<h1 className="m-0 text-base font-semibold text-red-800">{title}</h1>
				<span className="text-[13px] text-red-700">{body}</span>
			</span>
		</div>
	);
}

function CheckForm({ initial }: { initial: string }) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const navigate = useNavigate();
	const [value, setValue] = useState(initial);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				const id = value.trim();
				if (id)
					navigate(
						localizedPath(
							`/verify/${encodeURIComponent(id)}`,
							locale,
							site.defaultLocale,
						),
					);
			}}
			className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border bg-white px-5 py-4"
		>
			<span className="flex-[1_1_240px] font-medium">{t("verify.checkTitle")}</span>
			<label className="flex flex-[1_1_260px] gap-2">
				<span className="sr-only">{t("verify.checkLabel")}</span>
				<Input
					value={value}
					onChange={(e) => setValue(e.target.value)}
					placeholder="YGA-XXXX-XXXX"
					dir="ltr"
					className="h-9 flex-1 font-mono text-[13px]"
				/>
				<button
					type="submit"
					className="h-9 rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
				>
					{t("verify.checkButton")}
				</button>
			</label>
			<span className="basis-full text-xs text-muted-foreground">
				{t("verify.checkNote")}
			</span>
		</form>
	);
}
