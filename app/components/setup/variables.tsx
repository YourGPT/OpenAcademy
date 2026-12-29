import type { SetupVariable } from "@server/services/status";
import { ChevronDown, ExternalLink } from "lucide-react";
import { Pill } from "@/components/admin/bits";

const code = "rounded bg-zinc-100 px-1 py-0.5 font-mono text-[12px] text-zinc-900";

function Out({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer"
			className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
		>
			{children}
			<ExternalLink className="size-3" aria-hidden="true" />
		</a>
	);
}

const dash = (path: string) => `https://dash.cloudflare.com/?to=/:account/${path}`;

const R2_TOKEN_STEPS = [
	<>
		In Cloudflare, open <Out href={dash("r2/overview")}>R2 › Overview</Out>. Under Account
		Details, choose <b>Manage</b> next to API Tokens.
	</>,
	<>
		Choose <b>Create Account API token</b> with the permission <b>Admin Read &amp; Write</b>, so
		the academy can also set the bucket's CORS rule itself.
	</>,
];

/** Cloudflare's page for a new token, with the one permission it needs already chosen. */
const updateToken = `api-tokens&permissionGroupKeys=${encodeURIComponent('[{"key":"workers_scripts","type":"edit"}]')}&name=Academy%20updates`;

/** How to make CLOUDFLARE_API_TOKEN: here and in Settings › System. */
export const UPDATE_TOKEN_STEPS = [
	<>
		In the Cloudflare account your academy runs in, open{" "}
		<Out href={dash(updateToken)}>a new API token</Out>. The permission{" "}
		<b>Workers Scripts: Edit</b> is already chosen. Create the token and copy it.
	</>,
	<>
		Open <Out href={dash("workers-and-pages")}>Workers &amp; Pages</Out>, then your Worker ›
		Settings › Variables and Secrets › Add. Choose the type <b>Secret</b>, name it{" "}
		<code className={code}>CLOUDFLARE_API_TOKEN</code>, paste the token and deploy.
	</>,
	"The token can change every Worker in that account, with their settings and secrets. If you run other Workers, keep the academy in an account of its own.",
];

/** Where each value comes from, as steps. */
function howTo(name: string, origin: string): React.ReactNode[] {
	switch (name) {
		case "ADMIN_EMAIL":
			return [
				"Use your own email address. The setup code goes there, and it becomes the academy's Owner.",
			];
		case "SITE_URL":
			return [
				<>
					Use the address your academy opens at. Right now that's{" "}
					<code className={code}>{origin}</code>.
				</>,
				"Change it when you add your own domain.",
			];
		case "EMAIL_FROM":
			return [
				<>
					In Cloudflare, open{" "}
					<Out href={dash("email-service/sending")}>Email Service › Email Sending</Out>,
					choose <b>Onboard Domain</b> and pick your domain.
				</>,
				<>
					Use any address on that domain, such as{" "}
					<code className={code}>academy@yourdomain.com</code>.
				</>,
				<>
					Domain not on Cloudflare? Set <code className={code}>SMTP_URL</code> too, and
					use an address your email provider lets you send from.
				</>,
			];
		case "R2_ACCOUNT_ID":
			return [
				<>
					In Cloudflare, open{" "}
					<Out href={dash("workers-and-pages")}>Workers &amp; Pages</Out> and copy{" "}
					<b>Account ID</b> under Account Details.
				</>,
			];
		case "R2_ACCESS_KEY_ID":
			return [
				...R2_TOKEN_STEPS,
				<>
					Copy the <b>Access Key ID</b>. Copy the Secret Access Key at the same time:
					Cloudflare shows it only once.
				</>,
			];
		case "R2_SECRET_ACCESS_KEY":
			return [
				<>
					It's the <b>Secret Access Key</b> of the same token as{" "}
					<code className={code}>R2_ACCESS_KEY_ID</code>. Cloudflare shows it only once,
					so make a new token if you didn't copy it.
				</>,
				<>
					When all three are set, finish setup, then open Settings › System in the admin
					and choose <b>Check keys and set CORS</b>.
				</>,
			];
		case "SMTP_URL":
			return [
				"Find the SMTP server, port, user and password in your email provider's settings.",
				<>
					Write them as one address:{" "}
					<code className={code}>smtps://user:password@smtp.example.com:465</code>
				</>,
			];
		case "STREAM_API_TOKEN":
			return [
				<>
					In Cloudflare, open{" "}
					<Out href="https://dash.cloudflare.com/profile/api-tokens">
						My Profile › API Tokens
					</Out>{" "}
					and create a custom token with the permission <b>Account › Stream › Edit</b>.
				</>,
				"Then turn Stream on in Settings › System.",
			];
		case "CLOUDFLARE_API_TOKEN":
			return UPDATE_TOKEN_STEPS;
		case "TURNSTILE_SITE_KEY":
			return [
				<>
					In Cloudflare, open <Out href={dash("turnstile")}>Turnstile</Out>, choose{" "}
					<b>Add widget</b> and enter your academy's domain.
				</>,
				<>
					Copy the <b>Site Key</b>. The bot check needs{" "}
					<code className={code}>TURNSTILE_SECRET</code> too.
				</>,
			];
		case "TURNSTILE_SECRET":
			return [
				<>
					Copy the <b>Secret Key</b> of the same Turnstile widget as{" "}
					<code className={code}>TURNSTILE_SITE_KEY</code>.
				</>,
			];
		default:
			return [];
	}
}

const GROUPS = [
	{ need: "required", title: "Required", sub: "The academy needs these to work properly." },
	{
		need: "uploads",
		title: "For uploading videos",
		sub: "Uploads stay off until all three are set. You can finish setup first.",
	},
	{ need: "optional", title: "Optional", sub: "Add these any time." },
] as const;

function Status({ v }: { v: SetupVariable }) {
	if (v.state === "set") return <Pill tone="ok">Set</Pill>;
	if (v.need === "optional") return <Pill tone="off">Not set</Pill>;
	return <Pill tone="warn">{v.state === "example" ? "Still the example" : "Missing"}</Pill>;
}

/** Every variable and secret the academy reads: what it's for, whether it's set, and where to get it. */
export function SetupVariables({
	variables,
	origin,
}: {
	variables: SetupVariable[];
	origin: string;
}) {
	const local = /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin);
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-col gap-2 rounded-[10px] bg-zinc-50 px-4 py-3.5 text-[13px] leading-[1.55] text-zinc-600">
				<span className="font-semibold text-foreground">Where to put them</span>
				<span>
					<b className="font-medium text-foreground">Variables</b> go in your copy of the
					repo on GitHub: open <code className={code}>wrangler.jsonc</code>, change the
					value under <code className={code}>vars</code> and commit. Cloudflare deploys it
					again on its own. A variable changed in the Cloudflare dashboard goes back to
					the file's value on the next deploy.
				</span>
				<span>
					<b className="font-medium text-foreground">Secrets</b> go in Cloudflare: open{" "}
					<Out href={dash("workers-and-pages")}>Workers &amp; Pages</Out>, then your
					Worker › Settings › Variables and Secrets › Add. Choose the type <b>Secret</b>,
					then Deploy.
				</span>
				{local ? (
					<span>
						Running it on your computer? Put both in{" "}
						<code className={code}>.dev.vars</code> and start{" "}
						<code className={code}>npm run dev</code> again.
					</span>
				) : null}
			</div>
			{GROUPS.map((g) => (
				<section key={g.need} aria-label={g.title} className="flex flex-col gap-2">
					<div className="flex flex-col gap-0.5">
						<h3 className="m-0 text-sm font-semibold">{g.title}</h3>
						<span className="text-[13px] text-muted-foreground">{g.sub}</span>
					</div>
					<div className="overflow-hidden rounded-[10px] border">
						{variables
							.filter((v) => v.need === g.need)
							.map((v) => (
								<details
									key={v.name}
									open={v.need === "required" && v.state !== "set"}
									className="group border-b last:border-b-0"
								>
									<summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-zinc-50 [&::-webkit-details-marker]:hidden">
										<span className="flex min-w-0 flex-1 flex-col gap-0.5">
											<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
												<code className="break-all font-mono text-[13px] font-medium">
													{v.name}
												</code>
												<span className="text-xs text-muted-foreground">
													{v.secret ? "Secret" : "Variable"}
												</span>
											</span>
											<span className="text-[13px] leading-normal text-muted-foreground">
												{v.what}
											</span>
										</span>
										<Status v={v} />
										<ChevronDown
											className="size-4 shrink-0 text-zinc-400 transition-transform group-open:rotate-180"
											aria-hidden="true"
										/>
									</summary>
									<div className="px-4 pb-3.5 text-[13px] leading-[1.6] text-zinc-600">
										<span className="font-medium text-foreground">
											How to get it
										</span>
										<ol className="m-0 mt-1 flex list-decimal flex-col gap-1 ps-5">
											{howTo(v.name, origin).map((step, i) => (
												// biome-ignore lint/suspicious/noArrayIndexKey: fixed steps
												<li key={i}>{step}</li>
											))}
										</ol>
									</div>
								</details>
							))}
					</div>
				</section>
			))}
		</div>
	);
}
