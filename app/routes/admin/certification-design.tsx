import type { Locale } from "@locales/index";
import { getAppContext } from "@server/context";
import { can } from "@server/lib/permissions";
import { loadDesign } from "@server/services/certificates";
import { data, useRevalidator } from "react-router";
import { PageTitle } from "@/components/admin/bits";
import { CertificateDesigner } from "@/components/admin/certificate-designer";
import { AdminHeader } from "@/components/admin/shell";
import { api } from "@/lib/api";
import type { Route } from "./+types/certification-design";

export async function loader({ context }: Route.LoaderArgs) {
	const { db, session, site } = getAppContext(context);
	if (!can(session?.user.role, "certification.edit")) throw data(null, { status: 403 });
	return { design: await loadDesign(db, null), locales: site.locales as Locale[] };
}

export function meta() {
	return [{ title: "Certificate design · Admin" }];
}

/** The academy's certificate: every course uses it unless the course picks its own. */
export default function CertificateDesignPage({ loaderData: d }: Route.ComponentProps) {
	const revalidator = useRevalidator();
	return (
		<>
			<AdminHeader
				crumbs={[
					{ label: "Certification", to: "/admin/certification" },
					{ label: "Certificate design" },
				]}
			/>
			<main className="flex flex-col gap-6 px-8 pt-7 pb-12 max-sm:px-4">
				<PageTitle
					title="Certificate design"
					sub="Every course uses this design unless the course picks its own on its Certification page."
				/>
				<CertificateDesigner
					key={JSON.stringify(d.design)}
					initial={d.design}
					locales={d.locales}
					onSave={async (design) => {
						await api("/admin/certificate-design", {
							method: "PUT",
							body: { scope: "all", design },
						});
						await revalidator.revalidate();
					}}
				/>
			</main>
		</>
	);
}
