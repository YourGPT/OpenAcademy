import { certificates, examAttempts, exams } from "@db/schema";
import { isLocale, type Locale } from "@locales/index";
import { attemptResult, certificateForOwner } from "@server/api/certification";
import { getAppContext } from "@server/context";
import { eq } from "drizzle-orm";
import { Award, Check, Copy, ExternalLink, FileDown, ImageDown } from "lucide-react";
import { useState } from "react";
import { Link, redirect } from "react-router";
import { toast } from "sonner";
import { BrandIcon } from "@/components/certification/brand-icons";
import { MissedList } from "@/components/certification/missed-list";
import { SiteHeader } from "@/components/site-header";
import { Input } from "@/components/ui/input";
import { useTimeZone } from "@/hooks/use-time-zone";
import { ApiError, api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath } from "@/lib/paths";
import type { Route } from "./+types/certificate";

export async function loader({ params, context, request }: Route.LoaderArgs) {
	const { env, db, session, site } = getAppContext(context);
	const locale: Locale = params.lang && isLocale(params.lang) ? params.lang : site.defaultLocale;
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const cert = await db
		.select()
		.from(certificates)
		.where(eq(certificates.id, params.certId.toUpperCase()))
		.get();
	// Anyone else (or a signed-out visitor) gets the public page.
	if (!cert || !session || cert.userId !== session.user.id)
		throw redirect(path(`/verify/${params.certId}`));
	const mine = await certificateForOwner(env, db, cert, request);
	let result = null;
	if (cert.attemptId) {
		const attempt = await db
			.select()
			.from(examAttempts)
			.where(eq(examAttempts.id, cert.attemptId))
			.get();
		const exam = attempt
			? await db.select().from(exams).where(eq(exams.id, attempt.examId)).get()
			: undefined;
		if (attempt && exam)
			result = await attemptResult(env, db, exam, attempt, cert.courseId, request);
	}
	return { locale, certificate: mine, result };
}

export function meta({ loaderData: d }: Route.MetaArgs) {
	return d
		? [
				{ title: `${d.certificate.course.title} · ${d.certificate.id}` },
				{ name: "robots", content: "noindex" },
			]
		: [];
}

export default function CertificatePage({ loaderData: d }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const path = (p: string) => localizedPath(p, locale, site.defaultLocale);
	const [cert, setCert] = useState(d.certificate);
	const [name, setName] = useState(d.certificate.name);
	const [saving, setSaving] = useState(false);
	const [copied, setCopied] = useState(false);
	const portrait = cert.layout === "portrait";
	const timeZone = useTimeZone();

	function shared(via: string) {
		void api(`/certificates/${cert.id}/shared`, { body: { via } }).catch(() => undefined);
	}

	async function saveName(event: React.FormEvent) {
		event.preventDefault();
		setSaving(true);
		try {
			const res = await api<{ certificate: typeof cert }>(`/certificates/${cert.id}`, {
				method: "PATCH",
				body: { name },
			});
			setCert(res.certificate);
			setName(res.certificate.name);
			toast.success(t("certPage.nameSaved"));
		} catch (e) {
			toast.error(
				e instanceof ApiError && e.code === "name_locked"
					? t("certPage.nameLocked")
					: t("errors.generic"),
			);
		} finally {
			setSaving(false);
		}
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(cert.verifyUrl);
			setCopied(true);
			shared("link");
			setTimeout(() => setCopied(false), 2000);
		} catch {
			toast.error(t("errors.generic"));
		}
	}

	const shareButton =
		"flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg border bg-white px-2 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50";
	const revoked = cert.status === "revoked";
	const issuedOn = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone }).format(
		cert.revokedAt ?? cert.issuedAt,
	);

	return (
		<>
			<SiteHeader />
			<main className="mx-auto flex max-w-[1200px] flex-col gap-9 px-8 pt-10 pb-20 max-sm:px-4">
				<section className="flex flex-col gap-1">
					<h1 className="m-0 text-[30px] font-semibold tracking-[-0.025em] max-sm:text-2xl">
						{revoked ? t("verify.revokedTitle") : t("certPage.passedTitle")}
					</h1>
					<span className="text-[15px] text-zinc-600">
						{revoked
							? t("certPage.revoked", { date: issuedOn })
							: t("certPage.passedSub", {
									course: cert.course.title,
									score: cert.score,
									total: cert.total,
									pct: cert.pct,
								})}
					</span>
				</section>
				<div className="flex flex-wrap items-start gap-8">
					<section
						aria-label={t("certPage.title")}
						className="min-w-0 flex-[999_1_520px]"
					>
						{revoked ? (
							<div className="flex aspect-[3508/2480] items-center justify-center rounded-lg border border-dashed text-muted-foreground">
								<Award className="size-10" aria-hidden="true" />
							</div>
						) : (
							<img
								src={cert.files.preview}
								alt={t("verify.imageAlt", {
									name: cert.name,
									course: cert.course.title,
								})}
								width={portrait ? 2480 : 3508}
								height={portrait ? 3508 : 2480}
								className="block h-auto w-full rounded-md bg-zinc-100 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_24px_48px_-28px_rgba(0,0,0,0.35)]"
							/>
						)}
					</section>
					<aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-5">
						<form
							onSubmit={saveName}
							className="flex flex-col gap-2.5 rounded-xl border p-5 max-sm:p-4"
						>
							<label htmlFor="cert-name" className="font-semibold">
								{t("certPage.nameLabel")}
							</label>
							<span className="flex gap-2">
								<Input
									id="cert-name"
									value={name}
									onChange={(e) => setName(e.target.value)}
									disabled={!cert.editable || saving}
									minLength={2}
									maxLength={80}
									required
									className="h-9 flex-1"
								/>
								<button
									type="submit"
									disabled={!cert.editable || saving || name.trim() === cert.name}
									className="h-9 rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
								>
									{t("certPage.nameSave")}
								</button>
							</span>
							<span className="text-xs leading-normal text-muted-foreground">
								{cert.editable ? t("certPage.nameHelp") : t("certPage.nameLocked")}
							</span>
						</form>
						{revoked ? null : (
							<section
								aria-labelledby="share-h"
								className="flex flex-col gap-3 rounded-xl border p-5 max-sm:p-4"
							>
								<h2 id="share-h" className="m-0 text-base font-semibold">
									{t("certPage.shareTitle")}
								</h2>
								<a
									href={cert.linkedInAdd}
									target="_blank"
									rel="noopener noreferrer"
									onClick={() => shared("linkedin-profile")}
									className="flex h-10 items-center justify-center gap-2 rounded-lg bg-zinc-900 text-sm font-medium text-zinc-50 no-underline hover:bg-zinc-800"
								>
									<BrandIcon name="linkedin" className="size-4" />
									{t("certPage.addToProfile")}
								</a>
								<span className="-mt-1 text-xs text-muted-foreground">
									{t("certPage.addToProfileHelp")}
								</span>
								<div className="grid grid-cols-3 gap-2">
									<a
										href={cert.share.linkedin}
										target="_blank"
										rel="noopener noreferrer"
										onClick={() => shared("linkedin")}
										className={shareButton}
									>
										<BrandIcon name="linkedin" className="size-3.5" />
										LinkedIn
									</a>
									<a
										href={cert.share.x}
										target="_blank"
										rel="noopener noreferrer"
										onClick={() => shared("x")}
										className={shareButton}
									>
										<BrandIcon name="x" className="size-3.5" />X
									</a>
									<a
										href={cert.share.facebook}
										target="_blank"
										rel="noopener noreferrer"
										onClick={() => shared("facebook")}
										className={shareButton}
									>
										<BrandIcon name="facebook" className="size-3.5" />
										Facebook
									</a>
								</div>
								<div className="flex gap-2">
									<span
										dir="ltr"
										className="flex h-9 min-w-0 flex-1 items-center truncate rounded-lg border bg-zinc-50 px-3 font-mono text-xs text-zinc-600"
									>
										{cert.verifyUrl.replace(/^https?:\/\//, "")}
									</span>
									<button
										type="button"
										onClick={copy}
										className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50"
									>
										{copied ? (
											<Check
												className="size-3.5 text-success"
												aria-hidden="true"
											/>
										) : (
											<Copy className="size-3.5" aria-hidden="true" />
										)}
										{copied ? t("certPage.copied") : t("certPage.copy")}
									</button>
								</div>
								<div className="flex flex-wrap gap-2">
									<a
										href={`${cert.files.pdf}${cert.files.pdf.includes("?") ? "&" : "?"}download`}
										download
										onClick={() => shared("pdf")}
										className={`${shareButton} flex-[1_1_130px]`}
									>
										<FileDown className="size-3.5" aria-hidden="true" />
										{t("certPage.pdf")}
									</a>
									<a
										href={`${cert.files.image}${cert.files.image.includes("?") ? "&" : "?"}download`}
										download
										onClick={() => shared("image")}
										className={`${shareButton} flex-[1_1_130px]`}
									>
										<ImageDown className="size-3.5" aria-hidden="true" />
										{t("certPage.image")}
									</a>
								</div>
								<span className="text-xs leading-normal text-muted-foreground">
									“{cert.postText}” {t("certPage.postNote")}
								</span>
								<Link
									to={path(`/verify/${cert.id}`)}
									className="flex items-center gap-1.5 self-start text-[13px] font-medium"
								>
									{t("certPage.publicPage")}
									<ExternalLink className="size-3.5" aria-hidden="true" />
								</Link>
							</section>
						)}
					</aside>
				</div>
				{d.result ? (
					d.result.missed.length ? (
						<div className="max-w-[760px]">
							<MissedList courseSlug={cert.course.slug} result={d.result} />
						</div>
					) : d.result.score === d.result.total ? (
						<p className="m-0 text-sm text-muted-foreground">
							{t("certPage.allCorrect")}
						</p>
					) : null
				) : null}
			</main>
		</>
	);
}
