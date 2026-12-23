import type { Locale } from "@locales/index";
import { normalizeDesign, templateChoices } from "@server/certificates/design";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { loadDesign } from "@server/services/certificates";
import { Code2 } from "lucide-react";
import { data, Link } from "react-router";
import { buttonClass, PageTitle } from "@/components/admin/bits";
import { CertificatePreview } from "@/components/admin/certificate-designer";
import { AdminHeader } from "@/components/admin/shell";
import type { Route } from "./+types/certification-templates";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "admin.access")) throw data(null, { status: 403 });
	return {
		design: await loadDesign(db, null),
		locales: site.locales as Locale[],
		canEdit: can(session?.user.role, "certification.edit"),
	};
}

export function meta() {
	return [{ title: "Certificate templates · Admin" }];
}

const SAMPLE_ACCENT: Record<string, string> = { badge: "violet", minimal: "black" };

/** Every built-in template with a sample learner, and how to code your own. */
export default function CertificateTemplates({ loaderData: d }: Route.ComponentProps) {
	return (
		<>
			<AdminHeader
				crumbs={[
					{ label: "Certification", to: "/admin/certification" },
					{ label: "Templates" },
				]}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Certificate templates"
					sub="Four built-in templates, or your own artwork with the fields placed on top. Each one makes the PDF, the 3508 × 2480 image for posts and the public check page."
					actions={
						d.canEdit ? (
							<Link to="/admin/certification/design" className={buttonClass.primary}>
								Customize
							</Link>
						) : null
					}
				/>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(min(340px,100%),1fr))] gap-x-8 gap-y-9">
					{templateChoices().map(({ id: tpl, name, blurb }) => (
						<div key={tpl} className="flex flex-col gap-3">
							<span className="flex items-baseline gap-2.5">
								<span className="text-[15px] font-semibold">{name}</span>
								<span className="text-[13px] text-zinc-600">{blurb}</span>
							</span>
							<CertificatePreview
								design={normalizeDesign({
									...d.design,
									template: tpl,
									accent:
										tpl === d.design.template
											? d.design.accent
											: (SAMPLE_ACCENT[tpl] ?? "theme"),
									show: {
										...d.design.show,
										score: tpl === "modern" || d.design.show.score,
									},
								})}
								width={1000}
								className="rounded"
							/>
						</div>
					))}
					<div className="flex flex-col gap-3">
						<span className="flex items-baseline gap-2.5">
							<span className="text-[15px] font-semibold">Code a template</span>
							<span className="text-[13px] text-zinc-600">
								For developers, in the open-source repo
							</span>
						</span>
						<div className="flex aspect-[3508/2480] flex-col justify-center gap-3 rounded border border-dashed bg-zinc-50 p-6">
							<Code2 className="size-6 text-zinc-500" aria-hidden="true" />
							<p className="m-0 text-sm leading-relaxed text-zinc-700">
								Templates are React components drawn with Satori in the Worker. Add
								one to{" "}
								<code className="rounded bg-white px-1">
									certificates/index.tsx
								</code>{" "}
								in your copy of the repo (start from a built-in one in{" "}
								<code className="rounded bg-white px-1">
									server/certificates/templates.tsx
								</code>
								) and deploy. It shows up here and in the template picker. Fonts
								live in{" "}
								<code className="rounded bg-white px-1">certificates/fonts</code>.
							</p>
						</div>
					</div>
				</div>
			</main>
		</>
	);
}
