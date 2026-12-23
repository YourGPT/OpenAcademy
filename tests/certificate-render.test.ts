import { describe, expect, it } from "vitest";
import { normalizeDesign, TEMPLATES } from "../server/certificates/design";
import { renderCertificate, renderPreview } from "../server/certificates/render";
import type { CertificateView } from "../server/certificates/templates";

const view: CertificateView = {
	id: "YGA-7K3M-92QD",
	name: "अनन्या शर्मा",
	course: "Launch your first AI agent",
	meta: "10 lessons · 2 h 40 min",
	scorePct: 87,
	date: "18 दिसंबर 2026",
	year: 2026,
	academy: "YourGPT Academy",
	logo: null,
	verifyUrl: "https://academy.example.com/verify/YGA-7K3M-92QD",
	verifyHost: "academy.example.com",
	text: {
		title: "पूर्णता प्रमाणपत्र",
		intro: "प्रमाणित किया जाता है कि",
		completed: "ने यह कोर्स सफलतापूर्वक पूरा किया है",
		awarded: "प्रदान किया गया",
		passed: "अंतिम परीक्षा पास की",
		passedWith: "अंतिम परीक्षा 87% के साथ पास की",
		desc: "सभी 10 पाठ पूरे करने और अंतिम परीक्षा पास करने के लिए।",
		issued: "जारी करने की तारीख",
		issuedShort: "जारी",
		id: "क्रेडेंशियल ID",
		score: "स्कोर",
		scan: "जाँचने के लिए स्कैन करें",
		certified: "प्रमाणित",
		badge: "AI एजेंट बिल्डर",
		skills: ["वेबसाइट और WhatsApp"],
		issuedBy: "जारीकर्ता",
	},
	signers: [{ name: "Meera Iyer", title: "Head of Learning", image: null }],
	background: null,
};

function pngSize(png: Uint8Array) {
	const v = new DataView(png.buffer, png.byteOffset);
	return { width: v.getUint32(16), height: v.getUint32(20) };
}

describe("certificate templates", () => {
	for (const template of TEMPLATES) {
		for (const layout of ["landscape", "portrait"] as const) {
			it(`draws ${template} (${layout}) in Hindi`, async () => {
				const design = normalizeDesign({
					template,
					layout,
					show: { score: true, skills: true },
				});
				const png = await renderPreview(view, design, 600);
				expect(pngSize(png)).toEqual(
					layout === "landscape"
						? { width: 600, height: 424 }
						: { width: 600, height: 849 },
				);
			}, 60_000);
		}
	}

	it("makes the full-size image, the PDF and the preview", async () => {
		const files = await renderCertificate(view, normalizeDesign({ template: "classic" }));
		expect(pngSize(files.png)).toEqual({ width: 3508, height: 2480 });
		expect(pngSize(files.preview).width).toBe(1600);
		expect(new TextDecoder().decode(files.pdf.slice(0, 5))).toBe("%PDF-");
	}, 60_000);
});
