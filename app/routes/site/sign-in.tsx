import { teamInvites } from "@db/schema";
import { translate } from "@locales/index";
import { getAppContext } from "@server/context";
import { ROLE_LABELS } from "@server/lib/permissions";
import { inviteExpired } from "@server/services/team";
import { eq } from "drizzle-orm";
import { Check, CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, redirect, useNavigate, useRevalidator, useSearchParams } from "react-router";
import { BrandMark } from "@/components/brand";
import { SignInFlow } from "@/components/sign-in/sign-in-flow";
import { api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath, safeNext } from "@/lib/paths";
import type { RootData } from "@/root";
import type { Route } from "./+types/sign-in";

export const handle = { footer: false };

export async function loader({ request, context }: Route.LoaderArgs) {
	const { session, db } = getAppContext(context);
	const params = new URL(request.url).searchParams;
	if (session) {
		const next = safeNext(params.get("next"), params.get("invite") ? "/admin" : "/");
		throw redirect(next);
	}
	// A team invite link: the email is filled in, and they land in the admin.
	const inviteId = params.get("invite");
	if (inviteId) {
		const invite = await db
			.select()
			.from(teamInvites)
			.where(eq(teamInvites.id, inviteId.slice(0, 64)))
			.get();
		if (invite && !invite.acceptedAt && !inviteExpired(invite))
			return { invite: { email: invite.email, role: ROLE_LABELS[invite.role] } };
		return { invite: null, inviteExpired: true };
	}
	return { invite: null };
}

export function meta({ matches }: Route.MetaArgs) {
	const root = matches[0]?.loaderData as RootData | undefined;
	if (!root) return [];
	return [
		{ title: `${translate(root.locale, "signIn.pageTitle")} · ${root.site.name}` },
		{ name: "description", content: translate(root.locale, "signIn.pageHeadline") },
		{ name: "robots", content: "noindex" },
	];
}

/** The full-page sign-in, for links in emails and anyone who opens /sign-in directly. */
export default function SignInPage({ loaderData }: Route.ComponentProps) {
	const t = useT();
	const locale = useLocale();
	const { site } = useRootData();
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const [params] = useSearchParams();
	const [done, setDone] = useState(false);
	// Signed in with another email than the invite's: no role was given.
	const [mismatch, setMismatch] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const home = localizedPath("/", locale, site.defaultLocale);
	const invite = loaderData?.invite ?? null;
	const next = safeNext(params.get("next"), invite ? "/admin" : home);

	useEffect(() => {
		if (!done) return;
		const timer = setTimeout(() => {
			void revalidator.revalidate();
			navigate(next);
		}, 900);
		return () => clearTimeout(timer);
	}, [done, navigate, next, revalidator]);

	return (
		<div className="flex min-h-svh flex-col bg-zinc-50">
			<div className="flex flex-1 flex-wrap items-stretch bg-white">
				<section className="flex flex-[1_1_520px] flex-col justify-center gap-7 bg-zinc-950 px-16 py-14 text-zinc-50 max-md:px-6 max-md:py-10">
					<Link
						to={home}
						className="flex items-center gap-2.5 text-zinc-50 no-underline hover:text-white"
					>
						<BrandMark logoUrl={site.logoUrl} size={32} inverted />
						<span className="text-[15px] font-semibold">{site.name}</span>
					</Link>
					<h1 className="m-0 max-w-[440px] text-4xl font-semibold leading-[1.15] tracking-[-0.03em] max-md:text-[28px]">
						{t("signIn.pageHeadline")}
					</h1>
					<ul className="m-0 flex max-w-[420px] list-none flex-col gap-4 p-0">
						{(
							["signIn.pagePoint1", "signIn.pagePoint2", "signIn.pagePoint3"] as const
						).map((key) => (
							<li
								key={key}
								className="flex gap-3 text-[15px] leading-normal text-zinc-300"
							>
								<Check
									className="mt-0.5 size-[18px] shrink-0 text-zinc-50"
									aria-hidden="true"
								/>
								{t(key)}
							</li>
						))}
					</ul>
				</section>
				<section className="flex flex-[1_1_520px] flex-col items-center justify-center px-16 py-14 max-md:px-6 max-md:py-10">
					<main className="flex w-full max-w-[380px] flex-col gap-5">
						{mismatch && invite ? (
							<div className="flex flex-col gap-4" role="alert">
								<div className="flex flex-col gap-1.5">
									<h2 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
										This invite is for another email
									</h2>
									<p className="m-0 text-sm leading-[1.55] text-muted-foreground">
										You signed in as{" "}
										<bdi className="font-medium text-foreground">
											{mismatch}
										</bdi>
										, but the invite to join as {invite.role} is for{" "}
										<bdi className="font-medium text-foreground">
											{invite.email}
										</bdi>
										. The invite is still waiting. Sign out, then sign in with{" "}
										<bdi>{invite.email}</bdi> to accept it.
									</p>
								</div>
								<button
									type="button"
									onClick={async () => {
										await api("/auth/sign-out", { method: "POST" }).catch(
											() => {},
										);
										setMismatch(null);
										setAttempt((n) => n + 1);
									}}
									className="flex h-10 items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground"
								>
									Sign out and use {invite.email}
								</button>
								<button
									type="button"
									onClick={() => {
										void revalidator.revalidate();
										navigate(home);
									}}
									className="flex h-10 items-center justify-center rounded-lg border text-sm font-medium"
								>
									Continue as {mismatch}
								</button>
							</div>
						) : done ? (
							<div className="flex flex-col gap-5" role="status">
								<span className="flex size-11 items-center justify-center rounded-full bg-success-soft text-success">
									<CircleCheck className="size-[22px]" aria-hidden="true" />
								</span>
								<div className="flex flex-col gap-1.5">
									<h2 className="m-0 text-2xl font-semibold tracking-[-0.02em]">
										{t("signIn.doneTitle")}
									</h2>
									<p className="m-0 text-sm leading-[1.55] text-muted-foreground">
										{t("signIn.doneSub")}
									</p>
								</div>
								<Link
									to={next}
									className="flex h-10 items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground no-underline"
								>
									{t("common.continue")}
								</Link>
							</div>
						) : (
							<>
								{invite ? (
									<p className="m-0 rounded-lg border border-info-line bg-info-soft px-3.5 py-2.5 text-sm leading-normal text-info-ink">
										You're invited to join {site.name} as {invite.role}. Sign in
										with {invite.email} to accept.
									</p>
								) : loaderData && "inviteExpired" in loaderData ? (
									<p className="m-0 rounded-lg border border-warning-line bg-warning-soft px-3.5 py-2.5 text-sm leading-normal text-warning-ink">
										This invite link has expired or was already used. Ask
										whoever invited you to send it again.
									</p>
								) : null}
								<SignInFlow
									key={attempt}
									variant="page"
									initialEmail={invite?.email}
									onSignedIn={(user) => {
										if (invite && !user.role) setMismatch(user.email);
										else setDone(true);
									}}
								/>
							</>
						)}
					</main>
				</section>
			</div>
		</div>
	);
}
