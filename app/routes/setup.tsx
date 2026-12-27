import { LOCALES, type Locale, localeName } from "@locales/index";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { getSetupState } from "@server/services/setup";
import type { ServiceRow, Tone } from "@server/services/status";
import {
	ArrowLeft,
	ArrowRight,
	Check,
	CircleCheck,
	CircleDashed,
	CircleX,
	FolderUp,
	Globe,
	KeyRound,
	Loader2,
	MailWarning,
	Palette,
	PartyPopper,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, redirect, useNavigate, useRevalidator } from "react-router";
import { toast } from "sonner";
import { BrandMark } from "@/components/brand";
import { CodeInput } from "@/components/code-input";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { countdown, waitText } from "@/lib/wait";
import type { Route } from "./+types/setup";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { env, db, session } = getAppContext(context);
	const state = await getSetupState(env, db, session, request);
	if (state.complete) throw redirect(can(session?.user.role, "admin.access") ? "/admin" : "/");
	return state;
}

export function meta() {
	return [{ title: "Set up your academy" }, { name: "robots", content: "noindex" }];
}

const STEPS = [
	"Check your deploy",
	"Confirm you're the admin",
	"Name your academy",
	"Add your chatbot",
	"Done",
] as const;

const TEMPLATES = [
	{ id: "classic", label: "Classic", bg: "#FFFFFF", fg: "#18181B", accent: "#18181B" },
	{ id: "editorial", label: "Editorial", bg: "#FAF7F2", fg: "#1C1917", accent: "#14532D" },
	{ id: "studio", label: "Studio", bg: "#09090B", fg: "#FAFAFA", accent: "#7C3AED" },
] as const;

const TONE_INK: Record<Tone, string> = {
	ok: "text-success",
	warn: "text-warning",
	off: "text-muted-foreground",
	error: "text-red-700",
};

function ToneIcon({ tone }: { tone: Tone }) {
	const Icon =
		tone === "ok"
			? CircleCheck
			: tone === "warn"
				? TriangleAlert
				: tone === "error"
					? CircleX
					: CircleDashed;
	return <Icon className="size-3.5 shrink-0" aria-hidden="true" />;
}

function ServicesTable({ rows }: { rows: ServiceRow[] }) {
	return (
		<div className="overflow-hidden rounded-[10px] border">
			<table className="w-full border-separate border-spacing-0 text-sm">
				<thead>
					<tr>
						<th
							scope="col"
							className="h-10 w-[34%] border-b px-4 text-start font-medium text-muted-foreground"
						>
							Service
						</th>
						<th
							scope="col"
							className="h-10 w-[40%] border-b px-4 text-start font-medium text-muted-foreground"
						>
							Used for
						</th>
						<th
							scope="col"
							className="h-10 w-[26%] border-b px-4 text-start font-medium text-muted-foreground"
						>
							Status
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r, i) => (
						<tr key={r.id}>
							<th
								scope="row"
								className={cn(
									"px-4 py-3 text-start font-normal",
									i < rows.length - 1 && "border-b",
								)}
							>
								<span className="flex flex-col">
									<span className="font-medium">{r.name}</span>
									<span className="text-xs text-muted-foreground">{r.cf}</span>
								</span>
							</th>
							<td
								className={cn(
									"px-4 py-3 text-zinc-600",
									i < rows.length - 1 && "border-b",
								)}
							>
								{r.usedFor}
							</td>
							<td className={cn("px-4 py-3", i < rows.length - 1 && "border-b")}>
								<span
									className={cn(
										"flex items-center gap-1.5 font-medium",
										TONE_INK[r.tone],
									)}
								>
									<ToneIcon tone={r.tone} />
									{r.status}
								</span>
								{r.detail ? (
									<span className="mt-0.5 block break-words text-xs text-muted-foreground">
										{r.detail}
									</span>
								) : null}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function Notice({
	icon: Icon,
	title,
	children,
	tone = "warn",
}: {
	icon: typeof MailWarning;
	title: string;
	children: React.ReactNode;
	tone?: "warn" | "info";
}) {
	return (
		<div
			className={cn(
				"flex gap-3 rounded-[10px] border px-4 py-3.5",
				tone === "warn"
					? "border-warning-line bg-warning-soft"
					: "border-info-line bg-info-soft",
			)}
		>
			<Icon
				className={cn(
					"mt-px size-4 shrink-0",
					tone === "warn" ? "text-warning" : "text-info",
				)}
				aria-hidden="true"
			/>
			<div
				className={cn(
					"flex flex-col gap-1 text-[13px] leading-[1.55]",
					tone === "warn" ? "text-warning-ink" : "text-info-ink",
				)}
			>
				<span className="font-semibold">{title}</span>
				{children}
			</div>
		</div>
	);
}

function Heading({ title, sub }: { title: string; sub: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1.5">
			<h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">{title}</h1>
			<p className="m-0 text-sm leading-[1.55] text-muted-foreground">{sub}</p>
		</div>
	);
}

export default function Setup({ loaderData: state }: Route.ComponentProps) {
	const navigate = useNavigate();
	const revalidator = useRevalidator();
	const [step, setStep] = useState(state.ownerSignedIn ? 3 : 1);
	const [busy, setBusy] = useState(false);

	// Step 2: the admin's code.
	const [codeSent, setCodeSent] = useState(false);
	const [code, setCode] = useState("");
	const [codeError, setCodeError] = useState<string | null>(null);
	/** Whether the code was emailed; null until it's asked for. */
	const [emailed, setEmailed] = useState<boolean | null>(null);
	const [resendAt, setResendAt] = useState(0);
	const [now, setNow] = useState(() => Date.now());
	const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));
	const sendingRef = useRef(false);

	useEffect(() => {
		if (step !== 2) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [step]);

	// Step 3: name, logo, template, languages.
	const [name, setName] = useState(state.academy.name);
	const [template, setTemplate] = useState<string>(state.academy.template);
	const [locales, setLocales] = useState<Locale[]>(state.academy.locales);
	const [logoUrl, setLogoUrl] = useState(state.academy.logoUrl);
	const fileRef = useRef<HTMLInputElement>(null);

	// Step 4: chatbot widget code.
	const [widgetCode, setWidgetCode] = useState(state.tutor.widgetCode ?? "");
	const [widgetError, setWidgetError] = useState<string | null>(null);

	const maxStep = state.ownerSignedIn ? 5 : 2;
	const host = (() => {
		try {
			return new URL(state.siteOrigin).host;
		} catch {
			return state.siteOrigin;
		}
	})();
	const emailRow = state.services.find((s) => s.id === "email");
	const emailNeedsSetup = emailRow && emailRow.tone !== "ok";

	function waitToResend(seconds: number) {
		setResendAt(Date.now() + seconds * 1000);
		setNow(Date.now());
	}

	async function sendSetupCode() {
		if (sendingRef.current) return;
		sendingRef.current = true;
		setCodeError(null);
		try {
			const res = await api<{ sent: boolean; resendAfter: number }>("/auth/code", {
				body: { purpose: "setup", locale: "en" },
			});
			setCodeSent(true);
			setEmailed(res.sent);
			waitToResend(res.resendAfter);
		} catch (error) {
			if (error instanceof ApiError && error.data.retryAfter)
				waitToResend(Number(error.data.retryAfter));
			if (error instanceof ApiError && error.code === "cooldown") {
				setCodeSent(true);
				setEmailed(error.data.sent !== false);
				setCodeError(
					`A code was made less than a minute ago. Use that one, or wait ${error.data.retryAfter ?? 60} seconds for another.`,
				);
			} else if (error instanceof ApiError && error.code === "rate_limited") {
				setCodeError(
					`Too many codes were asked for. Try again ${waitText(Number(error.data.retryAfter ?? 3600), "en")}.`,
				);
			} else {
				setCodeError("Couldn't send the code. Try again.");
			}
		} finally {
			sendingRef.current = false;
		}
	}

	// Send the admin's code when they reach step 2. sendSetupCode guards against double sends.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on step changes only
	useEffect(() => {
		if (step === 2 && !codeSent && !state.ownerSignedIn) void sendSetupCode();
	}, [step, codeSent, state.ownerSignedIn]);

	async function verifyAdmin(value = code) {
		if (value.length !== 6 || busy) return;
		setBusy(true);
		setCodeError(null);
		try {
			await api("/auth/verify", { body: { purpose: "setup", code: value } });
			if (state.r2Keys.all) await api("/setup/r2", { body: {} }).catch(() => {});
			await revalidator.revalidate();
			setStep(3);
		} catch (error) {
			setCode("");
			if (error instanceof ApiError && error.code === "mismatch") {
				const left = Number(error.data.triesLeft ?? 0);
				setCodeError(
					`That code doesn't match. ${left} ${left === 1 ? "try" : "tries"} left.`,
				);
			} else if (
				error instanceof ApiError &&
				(error.code === "expired" || error.code === "too_many_tries")
			) {
				setCodeError("That code can't be used any more. Send a new one.");
			} else {
				setCodeError("Couldn't check the code. Try again.");
			}
		} finally {
			setBusy(false);
		}
	}

	async function saveAcademy() {
		if (!name.trim()) {
			toast.error("Give your academy a name.");
			return;
		}
		setBusy(true);
		try {
			await api("/setup/academy", { body: { name: name.trim(), template, locales } });
			setStep(4);
		} catch {
			toast.error("Couldn't save. Try again.");
		} finally {
			setBusy(false);
		}
	}

	async function uploadLogo(file: File) {
		const form = new FormData();
		form.append("logo", file);
		try {
			const res = await api<{ logoUrl: string }>("/setup/logo", { body: form });
			setLogoUrl(res.logoUrl);
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "too_large"
					? "The logo must be under 1 MB."
					: error instanceof ApiError && error.code === "unsupported_type"
						? "Use a PNG, JPG, WebP or SVG file."
						: "Couldn't upload the logo.",
			);
		}
	}

	async function saveChatbot(skip: boolean) {
		setBusy(true);
		setWidgetError(null);
		try {
			if (!skip || widgetCode.trim()) {
				await api("/setup/chatbot", { body: { widgetCode: skip ? null : widgetCode } });
			}
			await api("/setup/finish", { body: {} });
			setStep(5);
		} catch (error) {
			setWidgetError(
				error instanceof ApiError && error.code === "widget_id_not_found"
					? "We couldn't find a widget ID in that code. Paste the whole snippet from your chatbot's install page."
					: "Couldn't save. Try again.",
			);
		} finally {
			setBusy(false);
		}
	}

	function next() {
		if (step === 1) setStep(2);
		else if (step === 2) void verifyAdmin();
		else if (step === 3) void saveAcademy();
		else if (step === 4) void saveChatbot(false);
		else navigate("/admin");
	}

	const nextLabel = step === 5 ? "Open the admin" : step === 2 ? "Verify" : "Continue";

	return (
		<div className="flex min-h-svh flex-col bg-zinc-50">
			<header className="flex h-[60px] items-center gap-2.5 border-b bg-white px-8 max-sm:px-4">
				<BrandMark size={30} />
				<span className="font-semibold">Academy setup</span>
				<span className="text-xs text-muted-foreground max-sm:hidden">
					· shown once, right after deploy
				</span>
				<span className="flex-1" />
				<span className="font-mono text-xs text-muted-foreground max-sm:hidden">
					{host}
				</span>
			</header>

			<main className="mx-auto box-border flex w-full max-w-[1080px] flex-1 flex-wrap items-start gap-8 px-8 pb-14 pt-10 max-sm:px-4">
				<nav aria-label="Setup steps" className="flex flex-[1_1_220px] flex-col gap-1">
					{STEPS.map((label, i) => {
						const n = i + 1;
						const done = n < step;
						const current = n === step;
						const reachable =
							n <= maxStep && n !== 5 && !(n === 2 && state.ownerSignedIn);
						return (
							<button
								key={label}
								type="button"
								disabled={!reachable && !current}
								aria-current={current ? "step" : undefined}
								onClick={() => reachable && setStep(n)}
								className={cn(
									"flex h-11 items-center gap-3 rounded-[10px] px-3 text-start text-sm disabled:cursor-default",
									current ? "bg-white font-semibold shadow-xs" : "font-medium",
								)}
							>
								<span
									className={cn(
										"flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
										done
											? "border-success-line bg-success-soft text-success"
											: current
												? "border-zinc-900 bg-zinc-900 text-zinc-50"
												: "border-zinc-300 bg-white text-zinc-600",
									)}
								>
									{done ? (
										<Check className="size-[13px]" aria-hidden="true" />
									) : (
										n
									)}
								</span>
								{label}
							</button>
						);
					})}
				</nav>

				<section className="flex min-w-0 flex-[999_1_560px] flex-col gap-[22px] rounded-xl border bg-white p-7 shadow-xs max-sm:p-5">
					{step === 1 ? (
						<>
							<Heading
								title="Your academy is running on Cloudflare"
								sub="The Deploy to Cloudflare button created these in your Cloudflare account. Nothing runs on our servers."
							/>
							<ServicesTable rows={state.services} />
							{state.adminEmailIsExample ? (
								<Notice
									icon={TriangleAlert}
									title="ADMIN_EMAIL is still the example address"
								>
									Set ADMIN_EMAIL to your own address in your Worker's settings
									(Variables and Secrets), then deploy again. Only that address
									can finish setup.
								</Notice>
							) : null}
							{emailNeedsSetup ? (
								<Notice
									icon={MailWarning}
									title="Sign-in codes need an email sender"
								>
									<span>
										Cloudflare Email Sending needs your domain on Cloudflare
										DNS, with EMAIL_FROM on that domain. If Email Sending can’t
										send, we try SMTP_URL when configured. If both are
										unavailable, codes appear in the Worker logs.
									</span>
								</Notice>
							) : null}
							{!state.r2Keys.all ? (
								<Notice
									icon={KeyRound}
									title="Uploads need an R2 API token"
									tone="info"
								>
									<span>
										The Deploy button can't make one, so uploads stay off until
										you add it. You can finish setup now.
									</span>
									<ol className="m-0 flex list-decimal flex-col gap-1 ps-5">
										<li>
											In the Cloudflare dashboard, open R2 › Manage API tokens
											› Create API token. Choose <b>Admin Read &amp; Write</b>{" "}
											so the academy can set the bucket's CORS rule for {host}{" "}
											itself.
										</li>
										<li>
											In your Worker's Settings › Variables and Secrets, add{" "}
											<code className="font-mono">R2_ACCOUNT_ID</code> as a
											variable, and{" "}
											<code className="font-mono">R2_ACCESS_KEY_ID</code> and{" "}
											<code className="font-mono">R2_SECRET_ACCESS_KEY</code>{" "}
											as secrets.
										</li>
										<li>
											Then open Settings › System in the admin and choose
											Check keys.
										</li>
									</ol>
									<span className="text-xs">
										Missing:{" "}
										{[
											!state.r2Keys.accountId && "R2_ACCOUNT_ID",
											!state.r2Keys.accessKeyId && "R2_ACCESS_KEY_ID",
											!state.r2Keys.secretAccessKey && "R2_SECRET_ACCESS_KEY",
										]
											.filter(Boolean)
											.join(", ")}
									</span>
								</Notice>
							) : null}
						</>
					) : null}

					{step === 2 ? (
						<>
							<Heading
								title="Confirm you're the admin"
								sub={
									<>
										{emailed === false
											? "We couldn't email a code to the ADMIN_EMAIL you set at deploy,"
											: emailed
												? "We sent a code to the ADMIN_EMAIL you set at deploy,"
												: "Enter the code for the ADMIN_EMAIL you set at deploy,"}{" "}
										<span dir="ltr" className="font-medium text-foreground">
											{state.adminEmail}
										</span>
										.
									</>
								}
							/>
							<div className="max-w-[360px]">
								<CodeInput
									value={code}
									onChange={(v) => {
										setCode(v);
										setCodeError(null);
									}}
									onComplete={(v) => void verifyAdmin(v)}
									invalid={Boolean(codeError)}
									disabled={busy}
									label="6-digit code"
									autoFocus
								/>
							</div>
							{codeError ? (
								<p role="alert" className="-mt-2 m-0 text-[13px] text-red-700">
									{codeError}
								</p>
							) : null}
							<div className="flex flex-col gap-2 text-[13px] leading-normal text-muted-foreground">
								<span>
									Only this email can finish setup. Add more admins later in
									Settings.
								</span>
								<span
									className={cn(
										emailed === false && "font-medium text-foreground",
									)}
								>
									{emailed === false
										? "No email sender could send it, so"
										: "No email yet? Until a sender is set up,"}{" "}
									the code is in your Worker's logs (Workers &amp; Pages › your
									Worker › Logs). In local development, it's in the terminal
									running <code className="font-mono">npm run dev</code>.
								</span>
								<button
									type="button"
									disabled={secondsLeft > 0}
									onClick={() => void sendSetupCode()}
									className="self-start font-medium text-foreground underline underline-offset-2 disabled:text-muted-foreground disabled:no-underline"
								>
									{secondsLeft > 0
										? `Send a new code in ${countdown(secondsLeft)}`
										: "Send a new code"}
								</button>
							</div>
						</>
					) : null}

					{step === 3 ? (
						<>
							<Heading
								title="Name your academy"
								sub="Change any of it later in Settings › Appearance and Languages."
							/>
							<div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-4">
								<label className="flex flex-col gap-1.5">
									<span className="font-medium">Academy name</span>
									<Input
										value={name}
										onChange={(e) => setName(e.target.value)}
										maxLength={80}
										className="h-[38px] rounded-lg"
									/>
								</label>
								<div className="flex flex-col gap-1.5">
									<span className="font-medium">Logo</span>
									<span className="flex h-[38px] items-center gap-2.5">
										<BrandMark logoUrl={logoUrl} size={32} />
										<button
											type="button"
											onClick={() => fileRef.current?.click()}
											className="h-8 rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50"
										>
											Upload
										</button>
										<input
											ref={fileRef}
											type="file"
											accept="image/png,image/jpeg,image/webp,image/svg+xml"
											className="hidden"
											onChange={(e) => {
												const file = e.target.files?.[0];
												if (file) void uploadLogo(file);
												e.target.value = "";
											}}
										/>
									</span>
								</div>
							</div>
							<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
								<legend className="mb-2 font-medium">Template</legend>
								<div
									role="radiogroup"
									aria-label="Template"
									className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5"
								>
									{TEMPLATES.map((tpl) => (
										// biome-ignore lint/a11y/useSemanticElements: picture cards, as in the design
										<button
											key={tpl.id}
											type="button"
											role="radio"
											aria-checked={template === tpl.id}
											onClick={() => setTemplate(tpl.id)}
											className={cn(
												"flex flex-col gap-2 rounded-[10px] border-2 bg-white p-2.5 text-start text-[13px] font-medium",
												template === tpl.id
													? "border-zinc-900"
													: "border-zinc-200",
											)}
										>
											<span
												className="flex h-14 flex-col gap-[5px] rounded-md p-2"
												style={{ background: tpl.bg }}
											>
												<span
													className="h-[5px] w-[40%] rounded-xs"
													style={{ background: tpl.fg }}
												/>
												<span
													className="h-2 w-[70%] rounded-xs opacity-80"
													style={{ background: tpl.fg }}
												/>
												<span
													className="h-2.5 w-8 rounded-[3px]"
													style={{ background: tpl.accent }}
												/>
											</span>
											{tpl.label}
										</button>
									))}
								</div>
							</fieldset>
							<fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
								<legend className="mb-2 font-medium">Languages</legend>
								<span className="flex flex-wrap gap-2">
									{LOCALES.map((l) => {
										const on = locales.includes(l);
										return (
											<button
												key={l}
												type="button"
												aria-pressed={on}
												lang={l}
												onClick={() =>
													setLocales((prev) =>
														prev.includes(l)
															? prev.length > 1
																? prev.filter((x) => x !== l)
																: prev
															: [...prev, l],
													)
												}
												className={cn(
													"flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium",
													on
														? "border-zinc-900 bg-zinc-900 text-zinc-50"
														: "border-zinc-200 bg-white text-zinc-950",
												)}
											>
												{on ? (
													<Check
														className="size-[13px]"
														aria-hidden="true"
													/>
												) : null}
												{localeName(l)}
											</button>
										);
									})}
								</span>
								<span className="text-xs text-muted-foreground">
									The first one you pick is the default (
									{localeName(locales[0] ?? "en")}). More languages can be added
									later.
								</span>
							</fieldset>
						</>
					) : null}

					{step === 4 ? (
						<>
							<Heading
								title="Add your YourGPT chatbot"
								sub="It becomes the tutor beside every video. Paste its widget code, or skip and add it later."
							/>
							<label className="flex flex-col gap-1.5">
								<span className="sr-only">Widget code</span>
								<Textarea
									value={widgetCode}
									onChange={(e) => setWidgetCode(e.target.value)}
									placeholder="Paste the widget code from your chatbot's install page in YourGPT"
									spellCheck={false}
									className="min-h-24 rounded-[10px] bg-zinc-50 font-mono text-xs leading-[1.7]"
								/>
							</label>
							{widgetError ? (
								<p role="alert" className="-mt-2 m-0 text-[13px] text-red-700">
									{widgetError}
								</p>
							) : null}
							<span className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-[13px] text-zinc-600">
								<span>No chatbot yet?</span>
								<a
									href="https://yourgpt.ai/"
									target="_blank"
									rel="noreferrer"
									className="font-medium text-foreground"
								>
									Create one free in YourGPT
								</a>
								<span className="text-zinc-400">·</span>
								<span>Train it on your docs, then come back.</span>
							</span>
						</>
					) : null}

					{step === 5 ? (
						<>
							<span className="flex size-11 items-center justify-center rounded-full bg-success-soft text-success">
								<PartyPopper className="size-[22px]" aria-hidden="true" />
							</span>
							<Heading
								title="Your academy is ready"
								sub="Three things most people do next."
							/>
							<div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3">
								{[
									{
										to: "/admin/courses",
										icon: FolderUp,
										title: "Upload your first video",
										sub: "Drop a CoAnimator export folder.",
									},
									{
										to: "/admin/settings/appearance",
										icon: Palette,
										title: "Make it yours",
										sub: "Header, footer, colors and home page.",
									},
									{
										to: "/admin/settings",
										icon: Globe,
										title: "Add your domain",
										sub: "academy.yourcompany.com, set in Cloudflare.",
									},
								].map((card) => (
									<Link
										key={card.to}
										to={card.to}
										className="flex flex-col gap-1.5 rounded-[10px] border p-4 text-foreground no-underline hover:bg-zinc-50"
									>
										<card.icon
											className="size-[18px] text-link"
											aria-hidden="true"
										/>
										<span className="font-semibold">{card.title}</span>
										<span className="text-[13px] leading-normal text-muted-foreground">
											{card.sub}
										</span>
									</Link>
								))}
							</div>
						</>
					) : null}

					<div className="flex items-center gap-2 border-t pt-[18px]">
						{step > 1 && step < 5 ? (
							<button
								type="button"
								onClick={() =>
									setStep((s) => (s === 3 && state.ownerSignedIn ? 1 : s - 1))
								}
								className="flex h-[38px] items-center gap-1.5 rounded-lg border bg-white px-3.5 font-medium hover:bg-zinc-50"
							>
								<ArrowLeft className="size-3.5" aria-hidden="true" />
								Back
							</button>
						) : null}
						<span className="flex-1" />
						{step === 4 ? (
							<button
								type="button"
								onClick={() => void saveChatbot(true)}
								disabled={busy}
								className="h-[38px] rounded-lg px-3.5 font-medium text-zinc-600 hover:bg-zinc-100"
							>
								Skip for now
							</button>
						) : null}
						<button
							type="button"
							onClick={next}
							disabled={
								busy ||
								(step === 2 && code.length !== 6) ||
								(step === 1 && state.adminEmailIsExample)
							}
							className="flex h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-4 font-medium text-zinc-50 hover:bg-zinc-800 disabled:opacity-50"
						>
							{busy ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : null}
							{nextLabel}
							{step === 5 ? null : (
								<ArrowRight
									className="size-3.5 rtl:rotate-180"
									aria-hidden="true"
								/>
							)}
						</button>
					</div>
				</section>
			</main>
		</div>
	);
}
