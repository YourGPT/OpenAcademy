import type { MessageKey } from "@locales/index";
import type { SessionUser } from "@server/lib/session";
import { ArrowLeft, CircleAlert, History, Loader2, Medal, Sparkle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { CodeInput } from "@/components/code-input";
import { Turnstile } from "@/components/turnstile";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { useLocale, useRootData, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { countdown, waitText } from "@/lib/wait";

/** What opened sign-in. The wording changes with it. */
export type SignInReason = "signin" | "video" | "tutor" | "exam";

type Variant = "dialog" | "sheet" | "page";

const CONTEXT_ICONS = { video: History, tutor: Sparkle, exam: Medal } as const;

function errorMessage(t: ReturnType<typeof useT>, locale: string, error: unknown): string {
	if (!(error instanceof ApiError)) return t("signIn.errors.generic");
	switch (error.code) {
		case "invalid_email":
			return t("signIn.errors.invalidEmail");
		case "bot_check_failed":
			return t("signIn.errors.botCheck");
		case "rate_limited":
			return t("signIn.errors.rateLimited", {
				when: waitText(Number(error.data.retryAfter ?? 3600), locale),
			});
		case "cooldown":
			return t("signIn.errors.cooldown", { seconds: Number(error.data.retryAfter ?? 60) });
		case "mismatch":
			return t("signIn.errors.mismatch", { count: Number(error.data.triesLeft ?? 0) });
		case "expired":
			return t("signIn.errors.expired");
		case "too_many_tries":
			return t("signIn.errors.tooManyTries");
		default:
			return t("signIn.errors.generic");
	}
}

const MARK = "\u0000";

/** Puts the address into a translated sentence, kept left-to-right inside Hebrew. */
function withEmail(text: string, email: string) {
	const [before, after = ""] = text.split(MARK);
	return (
		<>
			{before}
			<span dir="ltr" className="font-medium text-foreground">
				{email}
			</span>
			{after}
		</>
	);
}

/**
 * Email, then the 6-digit code. Used by the popup, the phone bottom sheet and /sign-in.
 * `onSignedIn` runs once the session cookie is set.
 */
export function SignInFlow({
	reason = "signin",
	variant,
	titleId,
	onSignedIn,
	onStepChange,
	initialEmail = "",
}: {
	reason?: SignInReason;
	variant: Variant;
	titleId?: string;
	onSignedIn: (user: SessionUser) => void;
	onStepChange?: (step: "email" | "code") => void;
	/** From a team invite link. */
	initialEmail?: string;
}) {
	const t = useT();
	const locale = useLocale();
	const { emailFrom, turnstileSiteKey } = useRootData();
	const emailId = useId();
	const errorId = useId();
	const [step, setStep] = useState<"email" | "code">("email");
	const [email, setEmail] = useState(initialEmail);
	const [newsOptIn, setNewsOptIn] = useState(false);
	const [code, setCode] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [codeError, setCodeError] = useState<string | null>(null);
	const [needsNewCode, setNeedsNewCode] = useState(false);
	const [busy, setBusy] = useState(false);
	const [resendAt, setResendAt] = useState(0);
	/** False when no sender could deliver the code: never tell people to check their inbox then. */
	const [sent, setSent] = useState(true);
	const [now, setNow] = useState(() => Date.now());
	const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
	const emailRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (step !== "code") return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [step]);

	useEffect(() => onStepChange?.(step), [step, onStepChange]);

	const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));
	const large = variant !== "page";

	async function requestCode(e?: React.FormEvent) {
		e?.preventDefault();
		setError(null);
		const value = email.trim();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
			setError(t("signIn.errors.invalidEmail"));
			emailRef.current?.focus();
			return;
		}
		if (turnstileSiteKey && !turnstileToken) {
			setError(t("signIn.errors.botCheck"));
			return;
		}
		setBusy(true);
		try {
			const res = await api<{ resendAfter: number; sent: boolean }>("/auth/code", {
				body: { email: value, newsOptIn, locale, turnstileToken },
			});
			setResendAt(Date.now() + res.resendAfter * 1000);
			setNow(Date.now());
			setSent(res.sent);
			setCode("");
			setCodeError(null);
			setNeedsNewCode(false);
			setStep("code");
		} catch (err) {
			const message = errorMessage(t, locale, err);
			if (step === "code") setCodeError(message);
			else setError(message);
			if (
				err instanceof ApiError &&
				(err.code === "cooldown" || err.code === "rate_limited")
			) {
				// Asking again before then is refused, so the button waits too.
				setResendAt(Date.now() + Number(err.data.retryAfter ?? 60) * 1000);
				setNow(Date.now());
			}
			if (err instanceof ApiError && err.code === "cooldown") {
				setSent(err.data.sent !== false);
				// The last code can be typed in. One that ran out of tries can't: say how long to wait.
				if (step === "email" && err.data.usable !== false) {
					setCode("");
					setCodeError(null);
					setNeedsNewCode(false);
					setStep("code");
				}
			}
		} finally {
			setBusy(false);
		}
	}

	async function verify(value = code) {
		if (busy || value.length !== 6) return;
		setBusy(true);
		setCodeError(null);
		try {
			const res = await api<{ user: SessionUser }>("/auth/verify", {
				body: { email: email.trim(), code: value },
			});
			onSignedIn(res.user);
		} catch (err) {
			setCodeError(errorMessage(t, locale, err));
			if (
				err instanceof ApiError &&
				(err.code === "expired" || err.code === "too_many_tries")
			) {
				setNeedsNewCode(true);
			}
			setCode("");
		} finally {
			setBusy(false);
		}
	}

	const reasonKey = reason as "signin" | "video" | "tutor" | "exam";
	const ctxText = reason === "signin" ? null : t(`signIn.${reasonKey}.ctx` as MessageKey);
	const ContextIcon = reason === "signin" ? null : CONTEXT_ICONS[reason];

	if (step === "email") {
		return (
			<form
				onSubmit={requestCode}
				noValidate
				className={cn("flex flex-col", large ? "gap-[18px]" : "gap-5")}
			>
				<div className="flex flex-col gap-1.5">
					<h2
						id={titleId}
						className={cn(
							"m-0 font-semibold tracking-[-0.02em]",
							variant === "sheet"
								? "text-xl"
								: variant === "page"
									? "text-2xl"
									: "text-[22px]",
						)}
					>
						{t(`signIn.${reasonKey}.title` as MessageKey)}
					</h2>
					<p
						className={cn(
							"m-0 leading-[1.55]",
							variant === "page"
								? "text-sm text-muted-foreground"
								: "text-sm text-zinc-600",
							variant === "sheet" && "text-[13px]",
						)}
					>
						{t(`signIn.${reasonKey}.sub` as MessageKey)}
					</p>
				</div>

				{ctxText && ContextIcon ? (
					<p className="m-0 flex items-center gap-2.5 rounded-[10px] bg-zinc-100 px-3 py-2.5 text-[13px] text-zinc-700">
						<ContextIcon
							className="size-[15px] shrink-0 text-link"
							aria-hidden="true"
						/>
						{ctxText}
					</p>
				) : null}

				<div className="flex flex-col gap-1.5">
					<label
						htmlFor={emailId}
						className={cn("font-medium", variant === "sheet" && "text-[13px]")}
					>
						{t("signIn.email")}
					</label>
					<Input
						ref={emailRef}
						id={emailId}
						type="email"
						inputMode="email"
						autoComplete="email"
						autoCapitalize="none"
						spellCheck={false}
						autoFocus={variant !== "sheet"}
						dir="ltr"
						placeholder={t("signIn.emailPlaceholder")}
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? errorId : undefined}
						className={cn(
							"rounded-lg border-input px-3 shadow-xs focus-visible:border-zinc-900 focus-visible:ring-[3px] focus-visible:ring-zinc-900/10 rtl:text-right",
							variant === "page"
								? "h-10 text-sm"
								: variant === "sheet"
									? "h-[46px] text-base"
									: "h-[42px] text-[15px]",
						)}
					/>
				</div>

				{turnstileSiteKey ? (
					<Turnstile
						siteKey={turnstileSiteKey}
						onToken={setTurnstileToken}
						language={locale}
					/>
				) : null}

				{error ? (
					<p
						id={errorId}
						role="alert"
						className="-mt-2 m-0 flex items-center gap-1.5 text-[13px] text-red-700"
					>
						<CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
						{error}
					</p>
				) : null}

				<Button
					type="submit"
					disabled={busy}
					className={cn(
						"w-full rounded-lg font-medium",
						variant === "page"
							? "h-10 text-sm"
							: variant === "sheet"
								? "h-12 rounded-[10px] text-base"
								: "h-[42px] text-[15px]",
					)}
				>
					{busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
					{busy ? t("signIn.sending") : t("signIn.sendCode")}
				</Button>

				<label className="flex cursor-pointer gap-2.5 text-[13px] leading-normal text-zinc-700">
					<Checkbox
						checked={newsOptIn}
						onCheckedChange={(v) => setNewsOptIn(v === true)}
						className={cn(
							"mt-px shrink-0 border-zinc-400",
							variant === "sheet" ? "size-[18px]" : "size-4",
						)}
					/>
					<span>
						{variant === "page" ? t("signIn.newsOptInLong") : t("signIn.newsOptIn")}
					</span>
				</label>

				<p
					className={cn(
						"m-0 leading-normal text-muted-foreground",
						variant === "sheet" ? "text-[11px]" : "text-xs",
					)}
				>
					{variant === "page" ? t("signIn.tracking") : t("signIn.noPassword")}
				</p>
			</form>
		);
	}

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void verify();
			}}
			noValidate
			className={cn("flex flex-col", large ? "gap-[18px]" : "gap-5")}
		>
			{variant === "page" ? (
				<button
					type="button"
					onClick={() => setStep("email")}
					className="flex items-center gap-1.5 self-start text-[13px] font-medium text-zinc-600 hover:text-zinc-900"
				>
					<ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
					{t("signIn.useDifferentEmail")}
				</button>
			) : null}
			<div className="flex flex-col gap-1.5">
				<h2
					id={titleId}
					className={cn(
						"m-0 font-semibold tracking-[-0.02em]",
						variant === "sheet"
							? "text-xl"
							: variant === "page"
								? "text-2xl"
								: "text-[22px]",
					)}
				>
					{sent ? t("signIn.checkEmail") : t("signIn.notSentTitle")}
				</h2>
				{variant === "sheet" ? (
					<p className="m-0 text-[13px] leading-normal text-zinc-600">
						{withEmail(
							t(sent ? "signIn.codeSentToShort" : "signIn.notSentTo", {
								email: MARK,
							}),
							email.trim(),
						)}
					</p>
				) : (
					<p className="m-0 text-sm leading-[1.55] text-zinc-600">
						{withEmail(
							t(sent ? "signIn.codeSentTo" : "signIn.notSentTo", { email: MARK }),
							email.trim(),
						)}{" "}
						{variant === "dialog" ? (
							<button
								type="button"
								onClick={() => setStep("email")}
								className="font-medium text-foreground underline underline-offset-2"
							>
								{t("signIn.change")}
							</button>
						) : null}
					</p>
				)}
			</div>

			<CodeInput
				value={code}
				onChange={(v) => {
					setCode(v);
					if (codeError && !needsNewCode) setCodeError(null);
				}}
				onComplete={(v) => void verify(v)}
				invalid={Boolean(codeError)}
				disabled={busy || needsNewCode}
				label={t("signIn.codeLabel")}
				size={variant === "page" ? "md" : "lg"}
				autoFocus
			/>

			{codeError ? (
				<p
					role="alert"
					className="-mt-2 m-0 flex items-center gap-1.5 text-[13px] text-red-700"
				>
					<CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
					{codeError}
				</p>
			) : null}

			{needsNewCode ? (
				<Button
					type="button"
					disabled={busy || secondsLeft > 0}
					onClick={() => void requestCode()}
					className={cn(
						"w-full rounded-lg",
						variant === "sheet" ? "h-12 text-base" : "h-[42px] text-[15px]",
					)}
				>
					{secondsLeft > 0
						? t("signIn.resendIn", { time: countdown(secondsLeft) })
						: t("signIn.resend")}
				</Button>
			) : (
				<Button
					type="submit"
					disabled={busy || code.length !== 6}
					className={cn(
						"w-full rounded-lg font-medium",
						variant === "page"
							? "h-10 text-sm"
							: variant === "sheet"
								? "h-12 rounded-[10px] text-base"
								: "h-[42px] text-[15px]",
					)}
				>
					{busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
					{busy
						? t("signIn.verifying")
						: variant === "page"
							? t("signIn.verifyAndContinue")
							: t("signIn.verify")}
				</Button>
			)}

			{variant === "sheet" && needsNewCode ? null : (
				<div
					className={cn(
						"flex gap-2 text-[13px] text-muted-foreground",
						variant === "sheet" ? "justify-center" : "justify-between",
					)}
				>
					{variant === "sheet" ? null : (
						<span>
							{variant === "page" ? t("signIn.validFor") : t("signIn.pasteHint")}
						</span>
					)}
					{needsNewCode ? null : secondsLeft > 0 ? (
						<span aria-live="polite">
							{t("signIn.resendIn", { time: countdown(secondsLeft) })}
						</span>
					) : (
						<button
							type="button"
							onClick={() => void requestCode()}
							disabled={busy}
							className="font-medium text-foreground underline underline-offset-2"
						>
							{t("signIn.resend")}
						</button>
					)}
				</div>
			)}

			<p
				className={cn(
					"m-0 leading-normal text-muted-foreground",
					variant === "sheet" ? "text-[11px]" : "text-xs",
				)}
			>
				{!sent
					? t("signIn.notSentHelp")
					: variant === "page"
						? t("signIn.spamHintLong", { from: emailFrom })
						: t("signIn.spamHint", { from: emailFrom })}
			</p>
		</form>
	);
}
