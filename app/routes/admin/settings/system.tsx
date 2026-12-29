import { getAppContext } from "@server/context";
import { APP_VERSION, R2_BUCKET_NAME, siteOrigin, WORKER_NAME } from "@server/env";
import { can } from "@server/lib/permissions";
import type { R2Check } from "@server/lib/r2";
import { getSetting, getSettings } from "@server/lib/settings";
import {
	getEnvRows,
	getHealth,
	getServices,
	liveVariables,
	type Tone,
} from "@server/services/status";
import {
	addWorkflowUrl,
	checkForUpdate,
	ownRepo,
	updateWorkflowUrl,
} from "@server/services/updates";
import { streamSummary } from "@server/services/video-delivery";
import {
	ArrowUpRight,
	ChevronRight,
	CircleCheck,
	CircleDashed,
	CircleX,
	Copy,
	Download,
	FileJson,
	KeyRound,
	Loader2,
	Mail,
	RefreshCw,
	Rocket,
	TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { data, Link, useRevalidator } from "react-router";
import { toast } from "sonner";
import { VideoDeliveryCard } from "@/components/admin/video-delivery-card";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/api";
import { updatePrompt } from "@/lib/update-prompt";
import { cn } from "@/lib/utils";
import type { Route } from "./+types/system";

export async function loader({ request, context }: Route.LoaderArgs) {
	const { env, db, session } = getAppContext(context);
	// Deploy settings belong to the Owner.
	if (!can(session?.user.role, "system.manage")) throw data(null, { status: 403 });
	const [services, health, update, r2Status, componentScripts, video, summary] =
		await Promise.all([
			getServices(env, db),
			getHealth(env, db),
			checkForUpdate(env),
			getSetting(db, "r2.status"),
			getSetting(db, "components.scripts"),
			getSettings(db, ["video.delivery", "video.stream"]),
			streamSummary(db),
		]);
	const stream = video["video.stream"];
	return {
		version: APP_VERSION,
		update,
		updateWorkflow: updateWorkflowUrl(),
		addWorkflow: addWorkflowUrl(),
		repo: ownRepo(),
		worker: WORKER_NAME,
		variables: liveVariables(env),
		env: getEnvRows(env),
		services,
		health,
		r2Status,
		bucket: R2_BUCKET_NAME,
		origin: siteOrigin(env, request),
		email: session!.user.email,
		componentScripts,
		// The signing key stays on the server.
		videoDelivery: {
			delivery: video["video.delivery"],
			hasToken: Boolean(env.STREAM_API_TOKEN),
			stream: {
				accountId: stream.accountId,
				checkedAt: stream.checkedAt,
				ok: stream.ok,
				error: stream.error,
				customerHost: stream.customerHost,
			},
			summary,
		},
	};
}

const INK: Record<Tone, string> = {
	ok: "text-success",
	warn: "text-warning",
	error: "text-red-700",
	off: "text-muted-foreground",
};
const BADGE: Record<Tone, string> = {
	ok: "border-success-line bg-success-soft text-success",
	warn: "border-warning-line bg-warning-soft text-warning",
	error: "border-red-200 bg-red-50 text-red-700",
	off: "border-zinc-200 bg-zinc-100 text-zinc-600",
};

function ToneIcon({ tone, className }: { tone: Tone; className?: string }) {
	const Icon =
		tone === "ok"
			? CircleCheck
			: tone === "warn"
				? TriangleAlert
				: tone === "error"
					? CircleX
					: CircleDashed;
	return <Icon className={cn("size-3.5 shrink-0", className)} aria-hidden="true" />;
}

const ADMIN_SET = [
	{
		t: "Appearance",
		b: "Template, header, footer, colors, fonts, home page",
		to: "/admin/settings/appearance",
	},
	{
		t: "Team members",
		b: "Who can edit, with roles and course access",
		to: "/admin/settings/team",
	},
	{ t: "Languages", b: "Which languages learners can choose", to: "/admin/languages" },
	{ t: "Course tutor", b: "Your chatbot's widget ID and behaviour", to: "/admin/tutor" },
	{ t: "Certification", b: "Exams, certificate design", to: "/admin/certification" },
	{
		t: "General settings",
		b: "Name, domain, who can watch, notifications",
		to: "/admin/settings",
	},
	{ t: "Share links", b: "Pre-call link, booking tools", to: "/admin/share" },
	{ t: "Audiences", b: "Webhooks and automation tools", to: "/admin/audiences" },
];

function Card({
	title,
	sub,
	children,
	className,
}: {
	title: string;
	sub?: string;
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<section className={cn("flex flex-col gap-3 rounded-xl border p-5", className)}>
			<div className="flex flex-col gap-1">
				<h2 className="m-0 text-base font-semibold">{title}</h2>
				{sub ? (
					<p className="m-0 text-[13px] leading-[1.55] text-muted-foreground">{sub}</p>
				) : null}
			</div>
			{children}
		</section>
	);
}

function ScriptsSwitch({ initial }: { initial: boolean }) {
	const [on, setOn] = useState(initial);
	const [busy, setBusy] = useState(false);
	return (
		<label className="flex items-center justify-between gap-4 text-sm">
			<span>{on ? "Scripts run in code components" : "Scripts are off"}</span>
			<Switch
				checked={on}
				disabled={busy}
				onCheckedChange={async (v) => {
					setBusy(true);
					try {
						await api("/admin/system/component-scripts", {
							method: "PUT",
							body: { enabled: v },
						});
						setOn(v);
						toast.success(
							v ? "Scripts now run in code components." : "Scripts are off.",
						);
					} catch {
						toast.error("Couldn't change it.");
					} finally {
						setBusy(false);
					}
				}}
			/>
		</label>
	);
}

export default function SystemSettings({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	const [checking, setChecking] = useState(false);
	const [r2Result, setR2Result] = useState<R2Check | null>(null);
	const [testing, setTesting] = useState(false);
	const keysRow = d.services.find((s) => s.id === "r2keys")!;

	async function checkKeys() {
		setChecking(true);
		try {
			const res = await api<{ result: R2Check }>("/setup/r2", { body: {} });
			setR2Result(res.result);
			if (res.result.state === "ready") toast.success("Upload keys work, and CORS is set");
			await revalidator.revalidate();
		} catch {
			toast.error("Couldn't check the keys. Try again.");
		} finally {
			setChecking(false);
		}
	}

	async function copyUpdatePrompt() {
		try {
			await navigator.clipboard.writeText(
				updatePrompt({
					current: d.update.current,
					latest: d.update.latest!,
					repo: d.repo,
					worker: d.worker,
					address: d.origin,
					variables: d.variables,
				}),
			);
			toast.success("Prompt copied. Paste it into your AI coding tool.");
		} catch {
			toast.error("Your browser didn't let us copy. Try again.");
		}
	}

	async function sendTest() {
		setTesting(true);
		try {
			const res = await api<{ via: string; errors: string[] }>("/admin/system/test-email", {
				body: {},
			});
			if (res.via === "log") {
				toast.warning("No sender could send it, so the code went to the Worker's logs.", {
					description: res.errors.join(" · ") || undefined,
				});
			} else {
				toast.success(
					`Sent to ${d.email} through ${res.via === "smtp" ? "SMTP" : "Email Sending"}`,
				);
			}
			await revalidator.revalidate();
		} catch (error) {
			toast.error(
				error instanceof ApiError && error.code === "cooldown"
					? `Wait ${error.data.retryAfter ?? 60} seconds before sending another.`
					: "Couldn't send the test email.",
			);
		} finally {
			setTesting(false);
		}
	}

	return (
		<>
			<div className="flex max-w-[720px] flex-col gap-1">
				<h2 className="m-0 text-xl font-semibold tracking-[-0.015em]">System</h2>
				<p className="m-0 text-sm leading-[1.55] text-muted-foreground">
					Your academy runs in your own Cloudflare account. A few things are set once at
					deploy. Everything else is changed here in the admin. This is version{" "}
					{d.version}.
				</p>
			</div>

			{d.update.newer ? (
				<section className="flex flex-wrap items-start gap-x-5 gap-y-3 rounded-xl border border-info-line bg-info-soft p-5">
					<span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-white text-info">
						<Rocket className="size-5" aria-hidden="true" />
					</span>
					<span className="flex flex-[1_1_320px] flex-col gap-0.5">
						<span className="font-semibold text-info-ink">
							Version {d.update.latest} is out. You're on {d.update.current}.
						</span>
						<span className="text-[13px] leading-normal text-blue-800">
							Your settings, videos and learners stay.
						</span>
						<ol className="m-0 mt-1.5 flex list-decimal flex-col gap-1 ps-5 text-[13px] leading-normal text-blue-800">
							<li>
								Copy the prompt and paste it into an AI coding tool on your
								computer, such as Claude Code or Codex. It has no secrets.
							</li>
							<li>
								It prepares the update in{" "}
								{d.repo ? (
									<span className="font-medium text-info-ink">{d.repo}</span>
								) : (
									"your copy of the repo"
								)}
								, and tells you what changes.
							</li>
							<li>
								Say OK. Cloudflare deploys it to this same Worker and updates the
								database.
							</li>
						</ol>
						<span className="mt-3 flex flex-wrap gap-2">
							<button
								type="button"
								onClick={copyUpdatePrompt}
								className="flex h-8 items-center gap-1.5 rounded-lg bg-info px-3 text-[13px] font-medium text-white"
							>
								<Copy className="size-3.5" aria-hidden="true" />
								Copy update prompt
							</button>
							{d.update.url ? (
								<a
									href={d.update.url}
									target="_blank"
									rel="noreferrer"
									className="flex h-8 items-center gap-1.5 rounded-lg border border-info-line bg-white px-3 text-[13px] font-medium text-info-ink no-underline"
								>
									What's new
									<ArrowUpRight className="size-3.5" aria-hidden="true" />
								</a>
							) : null}
						</span>
						<details className="mt-3 text-[13px] leading-normal text-blue-800">
							<summary className="w-fit cursor-pointer font-medium text-info-ink">
								Or do it yourself on GitHub
							</summary>
							<ol className="m-0 mt-1.5 flex list-decimal flex-col gap-1 ps-5 text-[13px] leading-normal text-blue-800">
								{d.addWorkflow ? (
									<li>
										Once:{" "}
										<a
											href={d.addWorkflow}
											target="_blank"
											rel="noreferrer"
											className="font-medium text-info-ink underline"
										>
											add the update workflow
										</a>{" "}
										to your repo, and choose Commit changes.
									</li>
								) : null}
								<li>
									{d.updateWorkflow
										? "Open the update workflow in your GitHub repo"
										: "On GitHub, open your copy of the repo, then Actions › Update academy"}
									, and choose Run workflow.
								</li>
								<li>Read the pull request it opens, then merge it.</li>
								<li>
									Cloudflare builds and deploys it. Database changes run on their
									own.
								</li>
							</ol>
							<span className="mt-1.5 block">
								First time?{" "}
								<a
									href="https://github.com/YourGPT/OpenAcademy#updating"
									target="_blank"
									rel="noreferrer"
									className="font-medium text-info-ink underline"
								>
									Allow it to open pull requests
								</a>{" "}
								once.
							</span>
							{d.updateWorkflow ? (
								<a
									href={d.updateWorkflow}
									target="_blank"
									rel="noreferrer"
									className="mt-2 flex h-8 w-fit items-center gap-1.5 rounded-lg border border-info-line bg-white px-3 font-medium text-info-ink no-underline"
								>
									Open the update workflow
									<ArrowUpRight className="size-3.5" aria-hidden="true" />
								</a>
							) : null}
						</details>
					</span>
				</section>
			) : null}

			<div className="flex flex-wrap items-start gap-6">
				<section className="min-w-0 flex-[999_1_520px] overflow-hidden rounded-xl border">
					<div className="flex flex-col gap-1 px-5 pb-2 pt-5">
						<h2 className="m-0 text-base font-semibold">Set at deploy</h2>
						<p className="m-0 text-sm leading-normal text-muted-foreground">
							Asked for by the Deploy to Cloudflare button. Change a variable under{" "}
							<code className="font-mono text-[13px]">vars</code> in{" "}
							<code className="font-mono text-[13px]">wrangler.jsonc</code>, in your
							copy of the repo. Change a secret in your Worker's settings on
							Cloudflare. A variable changed there goes back to the file's value on
							the next deploy.
						</p>
					</div>
					<div className="overflow-x-auto">
						<table className="w-full border-separate border-spacing-0 text-sm">
							<thead>
								<tr>
									<th
										scope="col"
										className="h-10 w-[34%] border-b px-4 text-start font-medium text-muted-foreground"
									>
										Name
									</th>
									<th
										scope="col"
										className="h-10 w-[44%] border-b px-4 text-start font-medium text-muted-foreground"
									>
										What it does
									</th>
									<th
										scope="col"
										className="h-10 w-[22%] border-b px-4 text-start font-medium text-muted-foreground"
									>
										Status
									</th>
								</tr>
							</thead>
							<tbody>
								{d.env.map((e, i) => (
									<tr key={e.name}>
										<th
											scope="row"
											className={cn(
												"px-4 py-3 text-start font-normal",
												i < d.env.length - 1 && "border-b",
											)}
										>
											<span className="flex flex-col gap-0.5">
												<span className="font-mono text-xs font-medium">
													{e.name}
												</span>
												<span className="text-[11px] text-muted-foreground">
													{e.kind}
												</span>
											</span>
										</th>
										<td
											className={cn(
												"px-4 py-3 text-[13px] leading-[1.45] text-zinc-600",
												i < d.env.length - 1 && "border-b",
											)}
										>
											{e.what}
										</td>
										<td
											className={cn(
												"px-4 py-3",
												i < d.env.length - 1 && "border-b",
											)}
										>
											<span className="flex flex-col gap-0.5">
												<span
													className={cn(
														"flex items-center gap-1.5 font-medium",
														e.set
															? "text-success"
															: "text-muted-foreground",
													)}
												>
													<ToneIcon tone={e.set ? "ok" : "off"} />
													{e.set ? "Set" : "Not set"}
												</span>
												{e.value ? (
													<span className="break-all font-mono text-[11px] text-muted-foreground">
														{e.value}
													</span>
												) : null}
											</span>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</section>

				<aside className="flex flex-[1_1_320px] flex-col gap-6">
					<section className="flex flex-col rounded-xl border p-5">
						<h2 className="m-0 mb-1 text-base font-semibold">Changed in the admin</h2>
						<p className="m-0 mb-2 text-[13px] leading-normal text-muted-foreground">
							Saved in your database. No redeploy needed.
						</p>
						{ADMIN_SET.map((a) => (
							<Link
								key={a.t}
								to={a.to}
								className="flex items-center gap-2.5 border-t py-2.5 text-foreground no-underline hover:bg-zinc-50"
							>
								<span className="flex flex-1 flex-col gap-0.5">
									<span className="font-medium">{a.t}</span>
									<span className="text-xs text-muted-foreground">{a.b}</span>
								</span>
								<ChevronRight
									className="size-4 text-zinc-400 rtl:rotate-180"
									aria-hidden="true"
								/>
							</Link>
						))}
					</section>
				</aside>
			</div>

			<Card
				title="Upload keys"
				sub={`Admins upload videos from their browser straight to the R2 bucket ${d.bucket || "(name missing)"}, through links that work for 15 minutes. That needs an R2 API token and a CORS rule for ${d.origin}.`}
			>
				<span className={cn("flex items-center gap-1.5 font-medium", INK[keysRow.tone])}>
					<ToneIcon tone={keysRow.tone} />
					{keysRow.status}
					{d.r2Status.checkedAt ? (
						<span className="font-normal text-muted-foreground">
							· checked{" "}
							{new Date(d.r2Status.checkedAt).toLocaleString("en", {
								timeZone: "UTC",
								month: "short",
								day: "numeric",
								hour: "2-digit",
								minute: "2-digit",
							})}{" "}
							UTC
						</span>
					) : null}
				</span>
				{keysRow.detail ? (
					<p
						className={cn(
							"m-0 text-[13px]",
							keysRow.tone === "error" ? "text-red-700" : "text-muted-foreground",
						)}
					>
						{keysRow.detail}
					</p>
				) : null}
				{r2Result?.state === "cors-needed" ? (
					<div className="flex flex-col gap-2 rounded-lg bg-zinc-50 p-3 text-[13px]">
						<span>
							{r2Result.message} Add this CORS policy in R2 › {d.bucket} › Settings ›
							CORS Policy, or use a token with Admin Read &amp; Write:
						</span>
						<pre className="m-0 overflow-x-auto rounded-md border bg-white p-3 font-mono text-xs">
							{r2Result.corsJson}
						</pre>
					</div>
				) : null}
				{keysRow.status === "Needs setup" ? (
					<ol className="m-0 flex list-decimal flex-col gap-1 ps-5 text-[13px] leading-[1.55] text-zinc-600">
						<li>
							In the Cloudflare dashboard, open R2 › Overview › API Tokens › Manage
							and create an Account API token with <b>Admin Read &amp; Write</b>, so
							the academy can set the CORS rule itself.
						</li>
						<li>
							In <code className="font-mono">wrangler.jsonc</code>, set{" "}
							<code className="font-mono">R2_ACCOUNT_ID</code> and commit. In your
							Worker's Settings › Variables and Secrets, add the secrets{" "}
							<code className="font-mono">R2_ACCESS_KEY_ID</code> and{" "}
							<code className="font-mono">R2_SECRET_ACCESS_KEY</code>.
						</li>
						<li>Come back here and choose Check keys.</li>
					</ol>
				) : null}
				<button
					type="button"
					onClick={checkKeys}
					disabled={checking}
					className="flex h-8 items-center gap-1.5 self-start rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
				>
					{checking ? (
						<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					) : (
						<KeyRound className="size-3.5" aria-hidden="true" />
					)}
					Check keys and set CORS
				</button>
			</Card>

			<VideoDeliveryCard d={d.videoDelivery} />

			<section className="overflow-hidden rounded-xl border">
				<div className="flex flex-col gap-1 px-5 pb-2 pt-5">
					<h2 className="m-0 text-base font-semibold">Cloudflare services</h2>
					<p className="m-0 text-sm text-muted-foreground">
						Billed by Cloudflare to your account. Usage is in your Cloudflare dashboard.
					</p>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full border-separate border-spacing-0 text-sm">
						<thead>
							<tr>
								<th
									scope="col"
									className="h-10 w-[24%] border-b px-4 text-start font-medium text-muted-foreground"
								>
									Service
								</th>
								<th
									scope="col"
									className="h-10 w-[46%] border-b px-4 text-start font-medium text-muted-foreground"
								>
									Holds
								</th>
								<th
									scope="col"
									className="h-10 w-[30%] border-b px-4 text-start font-medium text-muted-foreground"
								>
									Status
								</th>
							</tr>
						</thead>
						<tbody>
							{d.services.map((r, i) => (
								<tr key={r.id}>
									<th
										scope="row"
										className={cn(
											"px-4 py-3 text-start font-normal",
											i < d.services.length - 1 && "border-b",
										)}
									>
										<span className="flex flex-col">
											<span className="font-medium">{r.name}</span>
											<span className="text-xs text-muted-foreground">
												{r.cf}
											</span>
										</span>
									</th>
									<td
										className={cn(
											"px-4 py-3 text-zinc-600",
											i < d.services.length - 1 && "border-b",
										)}
									>
										{r.usedFor}
									</td>
									<td
										className={cn(
											"px-4 py-3",
											i < d.services.length - 1 && "border-b",
										)}
									>
										<span
											className={cn(
												"whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium",
												BADGE[r.tone],
											)}
										>
											{r.status}
										</span>
										{r.detail ? (
											<span className="mt-1 block break-words text-xs text-muted-foreground">
												{r.detail}
											</span>
										) : null}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<div className="flex flex-wrap items-stretch gap-6">
				<Card
					className="flex-[1_1_360px]"
					title="Backups"
					sub="D1 can restore the database to any minute in the last 30 days (Time Travel). Download a full copy to move hosts."
				>
					<span className="flex flex-wrap gap-2">
						<a
							href="/api/admin/system/export/database"
							className="flex h-[34px] items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							<Download className="size-3.5" aria-hidden="true" />
							Download database
						</a>
						<a
							href="/api/admin/system/export/settings"
							className="flex h-[34px] items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50"
						>
							<FileJson className="size-3.5" aria-hidden="true" />
							Export settings as JSON
						</a>
					</span>
					<span className="text-xs text-muted-foreground">
						The database download leaves out sign-in sessions and codes. For large
						academies, <code className="font-mono">wrangler d1 export</code> is faster.
					</span>
				</Card>
				<Card
					className="flex-[1_1_360px]"
					title="Scripts in code components"
					sub="Code components are HTML and CSS in a sandbox. Turn this on to let their scripts run too. Even then they can't reach sessions, cookies or the admin."
				>
					<ScriptsSwitch initial={d.componentScripts} />
				</Card>
				<Card className="flex-[1_1_360px]" title="Health">
					{d.health.map((h) => (
						<span key={h.label} className="flex items-center gap-2.5 text-[13px]">
							<ToneIcon tone={h.tone} className={INK[h.tone]} />
							<span className="flex-1">{h.label}</span>
							<span className="text-end text-muted-foreground">{h.value}</span>
						</span>
					))}
					<p className="m-0 text-xs leading-relaxed text-muted-foreground">
						Sign-in codes go through Cloudflare Email Sending first. If it can’t send,
						we try SMTP when configured. If neither can send, check the Worker logs.
					</p>
					<span className="flex flex-wrap gap-2">
						<button
							type="button"
							onClick={sendTest}
							disabled={testing}
							className="flex h-8 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium hover:bg-zinc-50 disabled:opacity-50"
						>
							{testing ? (
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
							) : (
								<Mail className="size-3.5" aria-hidden="true" />
							)}
							Send a test code to me
						</button>
						<button
							type="button"
							onClick={() => void revalidator.revalidate()}
							className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-zinc-600 hover:bg-zinc-100"
						>
							<RefreshCw className="size-3.5" aria-hidden="true" />
							Check again
						</button>
					</span>
				</Card>
			</div>
		</>
	);
}
