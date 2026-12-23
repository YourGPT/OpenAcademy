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
import { ApiError, api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { localizedPath, safeNext } from "@/lib/paths";
import type { RootData } from "@/root";
import type { Route } from "./+types/sign-in";

export const handle = { footer: false };

export async function loader({ request, context }: Route.LoaderArgs) {
	const { session, db } = getAppContext(context);
	const params = new URL(request.url).searchParams;
	// Reading the email link never changes a role. A signed-in learner can accept it here.
	const inviteId = params.get("invite");
	if (inviteId) {
		if (inviteId.length > 64) return { invite: null, inviteExpired: true };
		const invite = await db
			.select()
			.from(teamInvites)
			.where(eq(teamInvites.id, inviteId))
			.get();
		if (invite && !invite.acceptedAt && !inviteExpired(invite))
			return {
				invite: { id: invite.id, email: invite.email, role: ROLE_LABELS[invite.role] },
			};
		return { invite: null, inviteExpired: true };
	}
	if (session) throw redirect(safeNext(params.get("next"), "/"));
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
	const { site, user } = useRootData();
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const [params] = useSearchParams();
	const [done, setDone] = useState(false);
	// A fresh sign-in may have used another address before the root session revalidates.
	const [otherEmail, setOtherEmail] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const home = localizedPath("/", locale, site.defaultLocale);
	const invite = loaderData?.invite ?? null;
	const mismatch =
		otherEmail ?? (invite && user && invite.email !== user.email ? user.email : null);
	const next = safeNext(params.get("next"), invite ? "/admin" : home);

	async function inviteAction(action: "accept-invite" | "sign-out") {
		if (!invite || busy) return;
		setBusy(true);
		setError(null);
		try {
			await api(`/auth/${action}`, {
				method: "POST",
				body: action === "accept-invite" ? { inviteId: invite.id } : undefined,
			});
			if (action === "sign-out") window.location.reload();
			else window.location.replace("/admin");
		} catch (e) {
			setError(
				e instanceof ApiError && (e.status === 409 || e.status === 401)
					? "This invite or your session has changed. Reload the page to check it."
					: "Couldn’t finish that step. Please try again.",
			);
			setBusy(false);
		}
	}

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
						{error && (
							<p className="text-sm text-destructive" role="alert">
								{error}
							</p>
						)}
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
									disabled={busy}
									onClick={() => inviteAction("sign-out")}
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
						) : user && invite ? (
							<>
								<h2 className="m-0 text-2xl font-semibold">
									{user.role
										? "You’re already on the team"
										: `Join ${site.name} as ${invite.role}`}
								</h2>
								<p className="m-0 text-sm text-muted-foreground">
									Signed in as <bdi>{user.email}</bdi>.{" "}
									{user.role
										? "Your current role will stay the same."
										: "Accept the invitation to open the admin."}
								</p>
								{!user.role && (
									<button
										type="button"
										disabled={busy}
										onClick={() => inviteAction("accept-invite")}
										className="flex h-10 items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground disabled:opacity-60"
									>
										{busy ? "Joining…" : "Accept invitation"}
									</button>
								)}
								<Link
									to={user.role ? "/admin" : home}
									className="text-center text-sm underline"
								>
									{user.role ? "Open admin" : "Back to academy"}
								</Link>
							</>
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
								{user ? (
									<Link to={home}>Back to academy</Link>
								) : (
									<SignInFlow
										variant="page"
										initialEmail={invite?.email}
										onSignedIn={(user) => {
											if (invite && user.email !== invite.email)
												setOtherEmail(user.email);
											else if (invite && !user.role) window.location.reload();
											else setDone(true);
										}}
									/>
								)}
							</>
						)}
					</main>
				</section>
			</div>
		</div>
	);
}
