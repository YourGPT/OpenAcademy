import type { TokenStatus, UpdateState, UpdateStep } from "@server/services/one-click";
import type { UpdateInfo } from "@server/services/updates";
import {
	ArrowUpRight,
	Check,
	Circle,
	CircleCheck,
	CircleX,
	KeyRound,
	Loader2,
	Rocket,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { UPDATE_TOKEN_STEPS } from "@/components/setup/variables";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface UpdateData {
	info: UpdateInfo;
	update: UpdateState | null;
	token: TokenStatus;
	/** The GitHub way: the workflow in the academy's own repo, when they're known. */
	github: { workflow: string | null; addWorkflow: string | null };
}

const README = "https://github.com/YourGPT/OpenAcademy#through-github";
const GOING_BACK = "https://github.com/YourGPT/OpenAcademy#going-back";
/** Cloudflare keeps the database's history this long. After that, a restore point is no use. */
const RESTORE_DAYS = 30;

const STEPS: { id: UpdateStep; label: string }[] = [
	{ id: "check", label: "Check the token and the release" },
	{ id: "download", label: "Download the release" },
	{ id: "upload", label: "Upload it to Cloudflare" },
	{ id: "database", label: "Update the database" },
	{ id: "switch", label: "Switch to the new version" },
	{ id: "schedule", label: "Check the schedule" },
	{ id: "confirm", label: "Wait for the new version to answer" },
];

const day = (ms: number) =>
	`${new Date(ms).toLocaleString("en", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	})} UTC`;
/** The form that `wrangler d1 time-travel restore --timestamp` takes, rounded down. */
const timestamp = (ms: number) =>
	new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

const LOOKS = {
	info: { box: "border-info-line bg-info-soft", icon: "text-info", Icon: Rocket },
	ok: { box: "border-success-line bg-success-soft", icon: "text-success", Icon: CircleCheck },
	warn: { box: "border-warning-line bg-warning-soft", icon: "text-warning", Icon: TriangleAlert },
	error: { box: "border-red-200 bg-red-50", icon: "text-red-700", Icon: CircleX },
};

function Panel({
	look,
	title,
	children,
	actions,
}: {
	look: keyof typeof LOOKS;
	title: string;
	children: React.ReactNode;
	actions?: React.ReactNode;
}) {
	const { box, icon, Icon } = LOOKS[look];
	return (
		<section
			aria-label="Update"
			className={cn("flex flex-wrap items-start gap-x-5 gap-y-3 rounded-xl border p-5", box)}
		>
			<span
				className={cn(
					"flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-white",
					icon,
				)}
			>
				<Icon className="size-5" aria-hidden="true" />
			</span>
			<div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2 text-[13px] leading-normal text-zinc-700">
				<h2 className="m-0 text-sm font-semibold text-foreground">{title}</h2>
				{children}
			</div>
			{actions ? <span className="flex flex-wrap gap-2">{actions}</span> : null}
		</section>
	);
}

const link = "font-medium text-foreground underline underline-offset-2";
const quiet =
	"flex h-8 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] font-medium text-foreground no-underline hover:bg-zinc-50 disabled:opacity-50";
const primary =
	"flex h-8 items-center gap-1.5 rounded-lg bg-info px-3 text-[13px] font-medium text-white no-underline disabled:opacity-50";

function Out({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<a href={href} target="_blank" rel="noreferrer" className={link}>
			{children}
		</a>
	);
}

/** An update through the academy's own GitHub repo, for copies that one click can't update. */
function GitHubSteps({ github }: { github: UpdateData["github"] }) {
	return (
		<>
			<ol className="m-0 flex list-decimal flex-col gap-1 ps-5">
				{github.addWorkflow ? (
					<li>
						Once: <Out href={github.addWorkflow}>add the update workflow</Out> to your
						repo, and choose Commit changes.
					</li>
				) : null}
				<li>
					{github.workflow ? (
						<>
							Open <Out href={github.workflow}>the update workflow</Out> in your
							GitHub repo
						</>
					) : (
						"On GitHub, open your copy of the repo, then Actions › Update academy"
					)}
					, and choose Run workflow.
				</li>
				<li>Read the pull request it opens, then merge it.</li>
				<li>Cloudflare builds and deploys it. Database changes run on their own.</li>
			</ol>
			<span>
				First time? <Out href={README}>Allow it to open pull requests</Out> once.
			</span>
		</>
	);
}

function OrGitHub({ github }: { github: UpdateData["github"] }) {
	return (
		<details>
			<summary className="w-fit cursor-pointer font-medium text-foreground">
				Or update through GitHub
			</summary>
			<div className="mt-2 flex flex-col gap-2">
				<GitHubSteps github={github} />
			</div>
		</details>
	);
}

/** Why one click isn't possible for this release, before the steps for GitHub. */
const REASONS: Partial<Record<UpdateInfo["oneClick"], string>> = {
	customized:
		"This academy's code was changed, and one click would overwrite the changes. Update through GitHub instead, which keeps them:",
	"no-files":
		"The files for a one-click update aren't there yet. Look again in a few minutes, or update through GitHub:",
	unsigned:
		"The release's signature doesn't match, so it can't be installed from here. Read the release on GitHub before you update another way.",
	unsupported: "This release is too big a change for one click. Update through GitHub:",
	unknown:
		"GitHub didn't answer, so one click isn't possible right now. Try again in a few minutes.",
};

function Progress({ update }: { update: UpdateState }) {
	const now = STEPS.findIndex((s) => s.id === update.step);
	return (
		<ol className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Progress">
			{STEPS.map((s, i) => (
				<li
					key={s.id}
					aria-current={i === now ? "step" : undefined}
					className={cn(
						"flex items-center gap-2",
						i === now && "font-medium text-foreground",
						i > now && "text-muted-foreground",
					)}
				>
					{i < now ? (
						<Check className="size-3.5 shrink-0 text-success" aria-label="Done" />
					) : i === now ? (
						<Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
					) : (
						<Circle className="size-3.5 shrink-0 text-zinc-300" aria-hidden="true" />
					)}
					{s.label}
				</li>
			))}
		</ol>
	);
}

function RestorePoint({ update }: { update: UpdateState }) {
	if (!update.restoreAt) return null;
	return (
		<span>
			Restore point:{" "}
			<code className="rounded bg-white/70 px-1 py-0.5 font-mono text-xs text-zinc-900">
				{timestamp(update.restoreAt)}
			</code>
			, just before the database changed. <Out href={GOING_BACK}>How to go back</Out>
		</span>
	);
}

/** A repo that still deploys to this Worker would undo the update with its next push. */
function BuildsNote() {
	return (
		<span>
			If a GitHub repo still deploys to this Worker, its next push puts the old version back.
			Turn that off in Cloudflare: open the Worker, then Settings › Builds › Disconnect. From
			then on, change variables in the Worker's settings too.
		</span>
	);
}

const START_ERRORS: Record<string, string> = {
	already_running: "An update is already running.",
	not_latest: "A newer release came out. Reload the page and look at it first.",
};

/** Settings › System: a new version, an update in progress, and how the last one went. */
export function UpdateCard({ data }: { data: UpdateData }) {
	const { info, token, github } = data;
	const version = info.current;
	const revalidator = useRevalidator();
	const [update, setUpdate] = useState(data.update);
	const [starting, setStarting] = useState(false);
	useEffect(() => setUpdate(data.update), [data.update]);

	const running = update?.status === "running";
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(async () => {
			try {
				const now = await api<{ update: UpdateState | null }>("/admin/system/update");
				// The page still belongs to the old version, and its files are gone.
				if (now.update?.status === "done") window.location.reload();
				else setUpdate(now.update);
			} catch {
				// The academy changes versions in between. Ask again.
			}
		}, 3000);
		return () => clearInterval(timer);
	}, [running]);

	async function start() {
		setStarting(true);
		try {
			const res = await api<{ update: UpdateState }>("/admin/system/update", {
				body: { version: info.latest },
			});
			setUpdate(res.update);
		} catch (error) {
			const code = error instanceof ApiError ? error.code : "";
			toast.error(START_ERRORS[code] ?? "Couldn't start the update. Try again.");
			await revalidator.revalidate();
		} finally {
			setStarting(false);
		}
	}

	const whatsNew = info.url ? (
		<a href={info.url} target="_blank" rel="noreferrer" className={quiet}>
			What's new
			<ArrowUpRight className="size-3.5" aria-hidden="true" />
		</a>
	) : null;
	const button = (label: string) => (
		<button type="button" onClick={start} disabled={starting} className={primary}>
			{starting ? (
				<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
			) : (
				<Rocket className="size-3.5" aria-hidden="true" />
			)}
			{label}
		</button>
	);

	if (update && running)
		return (
			<Panel look="info" title={`Updating to version ${update.to}`}>
				<span role="status">
					{update.message ??
						"The academy stays open. You can leave this page: the update goes on by itself."}
				</span>
				<Progress update={update} />
			</Panel>
		);

	const failed = update?.status === "failed" || update?.status === "stalled";
	// Another version since, installed in another way, settles it.
	if (update && failed && update.from === version && info.newer)
		return (
			<Panel
				look="error"
				title={`The update to version ${update.to} didn't finish`}
				actions={
					<>
						{whatsNew}
						{info.oneClick === "ready" && token.set ? button("Try again") : null}
					</>
				}
			>
				<span role="alert">
					{update.status === "stalled"
						? "It stopped halfway, and hasn't been heard from for more than 10 minutes."
						: update.message}
				</span>
				<span>
					The academy still runs version {version}. Trying again goes on where it stopped.
				</span>
				<RestorePoint update={update} />
				<OrGitHub github={github} />
			</Panel>
		);

	const done = update?.status === "done" ? update : null;
	// Right after an update, the old version can still answer for a moment.
	const justDone =
		done?.finishedAt && done.to === info.latest && Date.now() - done.finishedAt < 5 * 60_000;
	if (info.newer && !justDone) {
		const title = `Version ${info.latest} is out. You're on ${version}.`;
		const throughGitHub = info.oneClick !== "unsigned" && info.oneClick !== "unknown";
		return info.oneClick === "ready" ? (
			<Panel
				look="info"
				title={title}
				actions={
					<>
						{whatsNew}
						{token.set ? (
							button("Update now")
						) : (
							<a href="#update-token" className={primary}>
								<KeyRound className="size-3.5" aria-hidden="true" />
								Add a token
							</a>
						)}
					</>
				}
			>
				<span>
					Your settings, videos and learners stay, and the academy stays open.
					{token.set
						? null
						: " Add an API token once, and you can update from here with one click."}
				</span>
				{token.set ? <BuildsNote /> : <OrGitHub github={github} />}
			</Panel>
		) : (
			<Panel
				look={info.oneClick === "unsigned" ? "warn" : "info"}
				title={title}
				actions={
					<>
						{whatsNew}
						{throughGitHub && github.workflow ? (
							<a
								href={github.workflow}
								target="_blank"
								rel="noreferrer"
								className={primary}
							>
								Open the update workflow
								<ArrowUpRight className="size-3.5" aria-hidden="true" />
							</a>
						) : null}
					</>
				}
			>
				<span>
					{REASONS[info.oneClick] ??
						"Your settings, videos and learners stay. Update through GitHub:"}
				</span>
				{throughGitHub ? <GitHubSteps github={github} /> : null}
			</Panel>
		);
	}

	if (!done?.finishedAt || (done.to !== version && !justDone)) return null;
	if (Date.now() - done.finishedAt > RESTORE_DAYS * 86_400_000) return null;
	return (
		<Panel look="ok" title={`Updated to version ${done.to}`} actions={whatsNew}>
			<span>
				From version {done.from}, on {day(done.finishedAt)}.
			</span>
			{done.message ? <span>{done.message}</span> : null}
			<RestorePoint update={done} />
			<BuildsNote />
		</Panel>
	);
}

/** Settings › System: whether CLOUDFLARE_API_TOKEN can update this academy. */
export function UpdateTokenCard({ initial }: { initial: TokenStatus }) {
	const [token, setToken] = useState(initial);
	const [asking, setAsking] = useState(false);
	useEffect(() => setToken(initial), [initial]);

	useEffect(() => {
		if (!token.checking) return;
		const timer = setInterval(async () => {
			try {
				setToken((await api<{ token: TokenStatus }>("/admin/system/update")).token);
			} catch {
				// Ask again.
			}
		}, 2000);
		return () => clearInterval(timer);
	}, [token.checking]);

	async function check() {
		setAsking(true);
		try {
			const path = "/admin/system/update/check-token";
			setToken((await api<{ token: TokenStatus }>(path, { body: {} })).token);
		} catch {
			toast.error("Couldn't check the token. Try again.");
		} finally {
			setAsking(false);
		}
	}

	const busy = asking || token.checking;
	const [tone, Icon, text] = !token.set
		? (["text-muted-foreground", Circle, "Not set"] as const)
		: token.error
			? (["text-red-700", CircleX, "Doesn't work"] as const)
			: token.checkedAt
				? (["text-success", CircleCheck, `Works, for the Worker ${token.worker}`] as const)
				: (["text-warning", TriangleAlert, "Set, not checked yet"] as const);
	return (
		<section
			aria-labelledby="update-token"
			className="flex flex-col gap-3 rounded-xl border p-5"
		>
			<div className="flex flex-col gap-1">
				<h2 id="update-token" className="m-0 text-base font-semibold">
					One-click updates
				</h2>
				<p className="m-0 text-[13px] leading-[1.55] text-muted-foreground">
					With an API token from Cloudflare, you can install new versions from this page.
					Only you, the Owner, can start one. The token stays a secret of your Worker and
					is never shown.
				</p>
			</div>
			<span
				role="status"
				className={cn("flex items-center gap-1.5 text-sm font-medium", tone)}
			>
				<Icon className="size-3.5 shrink-0" aria-hidden="true" />
				<span className="min-w-0 [overflow-wrap:anywhere]">
					{busy ? "Checking…" : text}
					{!busy && token.checkedAt ? (
						<span className="font-normal text-muted-foreground">
							{" "}
							· checked {day(token.checkedAt)}
						</span>
					) : null}
				</span>
			</span>
			{!busy && token.error ? (
				<p className="m-0 text-[13px] text-red-700">{token.error}</p>
			) : null}
			{token.set ? (
				<button
					type="button"
					onClick={check}
					disabled={busy}
					className={cn(quiet, "self-start")}
				>
					{busy ? (
						<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
					) : (
						<KeyRound className="size-3.5" aria-hidden="true" />
					)}
					Check the token
				</button>
			) : null}
			{!token.set || token.error ? (
				<ol className="m-0 flex list-decimal flex-col gap-1 ps-5 text-[13px] leading-[1.55] text-zinc-600">
					{UPDATE_TOKEN_STEPS.map((step, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed steps
						<li key={i}>{step}</li>
					))}
				</ol>
			) : null}
		</section>
	);
}
