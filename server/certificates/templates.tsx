/**
 * The four built-in certificate templates and the custom one, drawn for Satori. Sizes are in `em`
 * of one percent of the page width, as in the design, so the same layout fits the PDF, the social
 * image and the previews. Satori supports a subset of CSS: every element with more than one child
 * is a flex box, and there is no grid.
 */
import type { CSSProperties, ReactNode } from "react";
import { codeTemplates } from "../../certificates";
import { ACCENTS, type CertificateDesign, type Slot, type SlotName } from "./design";
import { LANDSCAPE, PORTRAIT } from "./engine";
import { qrDataUri } from "./qr";

/** Everything a template prints. Strings are already in the certificate's language. */
export interface CertificateView {
	id: string;
	name: string;
	course: string;
	/** "10 lessons · 2 h 40 min" */
	meta: string;
	scorePct: number;
	date: string;
	year: number;
	academy: string;
	/** The academy's logo as a data URI, or null for the built-in mark. */
	logo: string | null;
	verifyUrl: string;
	verifyHost: string;
	text: {
		title: string;
		intro: string;
		completed: string;
		awarded: string;
		passed: string;
		passedWith: string;
		desc: string;
		issued: string;
		issuedShort: string;
		id: string;
		score: string;
		scan: string;
		certified: string;
		badge: string;
		skills: string[];
		issuedBy: string;
	};
	signers: { name: string; title: string; image: string | null }[];
	/** The custom template's artwork as a data URI. */
	background: string | null;
}

/** A template from the certificates/ folder. See certificates/index.tsx. */
export interface CodeTemplate {
	name: string;
	blurb: string;
	render: (props: {
		view: CertificateView;
		design: CertificateDesign;
		portrait: boolean;
		accent: string;
		deep: string;
		light: string;
		width: number;
		height: number;
	}) => ReactNode;
}

const SERIF = "Instrument Serif, Noto Sans Devanagari, Noto Sans Hebrew";
const SANS = "Geist, Noto Sans Devanagari, Noto Sans Hebrew";
const MONO = "Geist Mono, Geist";

export function pageSize(design: CertificateDesign) {
	return design.layout === "portrait" ? PORTRAIT : LANDSCAPE;
}

/** The certificate as a Satori element, sized for `pageSize(design)`. */
export function certificateElement(view: CertificateView, design: CertificateDesign): ReactNode {
	const portrait = design.layout === "portrait";
	const size = pageSize(design);
	const u = portrait ? size.width * 0.016 : size.width / 100;
	const [accent, deep, light] = ACCENTS[design.accent].colors;
	const c: Ctx = {
		view,
		design,
		portrait,
		u,
		accent,
		deep,
		light,
		W: size.width,
		H: size.height,
	};
	const code = design.template.startsWith("code:")
		? codeTemplates[design.template.slice(5)]
		: undefined;
	const body = code
		? code.render({
				view,
				design,
				portrait,
				accent,
				deep,
				light,
				width: size.width,
				height: size.height,
			})
		: design.template === "modern"
			? modern(c)
			: design.template === "badge"
				? badge(c)
				: design.template === "minimal"
					? minimal(c)
					: design.template === "custom"
						? custom(c)
						: classic(c);
	return (
		<div
			style={{
				width: size.width,
				height: size.height,
				display: "flex",
				position: "relative",
				overflow: "hidden",
				fontSize: u,
				lineHeight: 1.3,
				fontFamily: SANS,
			}}
		>
			{body}
		</div>
	);
}

interface Ctx {
	view: CertificateView;
	design: CertificateDesign;
	portrait: boolean;
	/** Pixels per em. */
	u: number;
	accent: string;
	deep: string;
	light: string;
	W: number;
	H: number;
}

const fill: CSSProperties = {
	position: "absolute",
	top: 0,
	left: 0,
	right: 0,
	bottom: 0,
	boxSizing: "border-box",
};

function nameStyle(c: Ctx, serifSize: number, sansSize: number, color: string): CSSProperties {
	const serif = c.design.nameFont === "serif";
	return {
		fontFamily: serif ? SERIF : SANS,
		fontWeight: serif ? 400 : 600,
		fontSize: `${fitSize(c.view.name, serif ? serifSize : sansSize, 22)}em`,
		lineHeight: 1.12,
		letterSpacing: serif ? 0 : "-0.035em",
		color,
		textAlign: "center",
	};
}

/** Letter-spacing pulls Devanagari and Hebrew letters apart, so only Latin text is tracked. */
function latin(text: string): boolean {
	return !/[\u0590-\u05FF\u0900-\u097F]/.test(text);
}

/** Shrinks long text so it stays on the page. */
function fitSize(text: string, size: number, longest: number): number {
	return text.length > longest ? Math.max(size * 0.55, (size * longest) / text.length) : size;
}

function metaLine(c: Ctx) {
	return `${c.view.meta} · ${c.design.show.score ? c.view.text.passedWith : c.view.text.passed}`;
}

/* ---------------------------------------------------------------- shared pieces */

const CAP_PATHS = [
	"M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z",
	"M22 10v6",
	"M6 12.5V16a6 3 0 0 0 12 0v-3.5",
];
const AWARD_PATHS = [
	"m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526",
];

function icon(paths: string[], px: number, color: string, stroke = 1.8, circle?: boolean) {
	return (
		<svg
			width={px}
			height={px}
			viewBox="0 0 24 24"
			fill="none"
			stroke={color}
			strokeWidth={stroke}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{paths.map((d) => (
				<path key={d} d={d} />
			))}
			{circle ? <circle cx="12" cy="8" r="6" /> : null}
		</svg>
	);
}

function Logo({ c, tile, mark, text }: { c: Ctx; tile: string; mark: string; text: string }) {
	if (c.view.logo) {
		return (
			<div style={{ display: "flex", height: "3em", alignItems: "center" }}>
				<img
					src={c.view.logo}
					height={3 * c.u}
					style={{ height: "3em", maxWidth: "16em", objectFit: "contain" }}
				/>
			</div>
		);
	}
	return (
		<div style={{ display: "flex", alignItems: "center", gap: "0.9em" }}>
			<div
				style={{
					width: "3em",
					height: "3em",
					borderRadius: "0.75em",
					background: tile,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				{icon(CAP_PATHS, 1.8 * c.u, mark)}
			</div>
			<span
				style={{
					fontSize: "1.7em",
					fontWeight: 600,
					letterSpacing: "-0.01em",
					color: text,
				}}
			>
				{c.view.academy}
			</span>
		</div>
	);
}

function Qr({
	c,
	px,
	ink,
	border,
	radius,
}: {
	c: Ctx;
	px: number;
	ink: string;
	border?: string;
	radius?: number;
}) {
	return (
		<div
			style={{
				width: px,
				height: px,
				display: "flex",
				boxSizing: "border-box",
				padding: px * 0.07,
				background: "#FFFFFF",
				border: border ? `${0.1 * c.u}px solid ${border}` : undefined,
				borderRadius: radius ?? 0,
			}}
		>
			<img src={qrDataUri(c.view.verifyUrl, ink)} width={px * 0.86} height={px * 0.86} />
		</div>
	);
}

function Field({
	label,
	value,
	labelColor,
	color,
	mono,
}: {
	label: string;
	value: string;
	labelColor: string;
	color: string;
	mono?: boolean;
}) {
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: "0.35em" }}>
			<span
				style={{
					fontSize: "0.95em",
					fontWeight: 600,
					letterSpacing: latin(label) ? "0.14em" : 0,
					textTransform: "uppercase",
					color: labelColor,
				}}
			>
				{label}
			</span>
			<span
				style={{
					fontSize: "1.35em",
					fontWeight: 600,
					color,
					fontFamily: mono ? MONO : SANS,
				}}
			>
				{value}
			</span>
		</div>
	);
}

function Skills({
	c,
	border,
	color,
	bg,
	justify,
}: {
	c: Ctx;
	border: string;
	color: string;
	bg: string;
	justify: CSSProperties["justifyContent"];
}) {
	const skills = c.view.text.skills;
	if (!c.design.show.skills || !skills.length) return null;
	return (
		<div
			style={{
				display: "flex",
				marginTop: "1.4em",
				flexWrap: "wrap",
				justifyContent: justify,
				gap: "0.7em",
			}}
		>
			{skills.map((s) => (
				<span
					key={s}
					style={{
						fontSize: "1.1em",
						padding: "0.35em 1em",
						borderRadius: 999,
						border: `${0.09 * c.u}px solid ${border}`,
						color,
						background: bg,
					}}
				>
					{s}
				</span>
			))}
		</div>
	);
}

/** A signature: the uploaded image, or the name written in italic serif. */
function Signature({
	c,
	signer,
	align,
	width,
	line,
	nameColor,
	titleColor,
	ink,
	small,
}: {
	c: Ctx;
	signer: CertificateView["signers"][number];
	align: "center" | "flex-start";
	width: number;
	line: string;
	nameColor: string;
	titleColor: string;
	ink: string;
	small?: boolean;
}) {
	const h = small ? 3.4 : 4.2;
	return (
		<div
			style={{
				width: `${width}em`,
				display: "flex",
				flexDirection: "column",
				alignItems: align,
			}}
		>
			<div style={{ height: `${h}em`, display: "flex", alignItems: "flex-end" }}>
				{signer.image ? (
					<img
						src={signer.image}
						height={h * c.u}
						style={{ height: `${h}em`, maxWidth: `${width}em`, objectFit: "contain" }}
					/>
				) : (
					<span
						style={{
							fontFamily: "Instrument Serif",
							fontStyle: "italic",
							fontSize: `${h * 0.62}em`,
							lineHeight: 1.1,
							color: ink,
						}}
					>
						{signer.name}
					</span>
				)}
			</div>
			<div
				style={{
					alignSelf: "stretch",
					height: 0.1 * c.u,
					marginTop: "0.25em",
					background: line,
				}}
			/>
			<span
				style={{ marginTop: "0.7em", fontSize: "1.3em", fontWeight: 600, color: nameColor }}
			>
				{signer.name}
			</span>
			<span
				style={{
					marginTop: "0.15em",
					fontSize: "1.05em",
					color: titleColor,
					textAlign: align === "center" ? "center" : "left",
				}}
			>
				{signer.title}
			</span>
		</div>
	);
}

/** Star burst outline for the seals, 200 × 200. */
const BURST = (() => {
	let d = "";
	const n = 48;
	for (let i = 0; i < n * 2; i++) {
		const r = i % 2 === 0 ? 96 : 88.9;
		const a = (Math.PI * i) / n - Math.PI / 2;
		d += `${i === 0 ? "M" : "L"}${(100 + r * Math.cos(a)).toFixed(1)} ${(100 + r * Math.sin(a)).toFixed(1)}`;
	}
	return `${d}Z`;
})();

function sealText(c: Ctx) {
	// Letters go around the ring one by one, which only reads well in Latin script.
	const latin = (s: string) => /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}]+$/u.test(s);
	const word = latin(c.view.text.certified) ? c.view.text.certified : "Certified";
	const academy = latin(c.view.academy) ? c.view.academy : "Academy";
	return `${academy.toUpperCase()} • ${word.toUpperCase()} • ${c.view.year} •`;
}

/**
 * Text around a seal (Satori has no <textPath>): each letter is its own <text>, rotated about the
 * center (100, 100). The text starts at the left and runs clockwise over the top.
 */
function ringText(text: string, fill: string) {
	const r = 63;
	const size = 11;
	const spacing = 2.4;
	const advance = (ch: string) =>
		(ch === " "
			? 0.28
			: ch === "•"
				? 0.42
				: /[MW]/.test(ch)
					? 0.86
					: /[I1]/.test(ch)
						? 0.34
						: 0.68) *
			size +
		spacing;
	const chars = [...text];
	const total = chars.reduce((sum, ch) => sum + advance(ch), 0);
	const scale = Math.min(1, (2 * Math.PI * r * 0.98) / total);
	let at = 0;
	return chars.map((ch, i) => {
		const w = advance(ch) * scale;
		const angle = -90 + ((at + w / 2) / r) * (180 / Math.PI);
		at += w;
		return (
			<text
				// biome-ignore lint/suspicious/noArrayIndexKey: letters repeat; their order is fixed.
				key={i}
				x="100"
				y={100 - r}
				textAnchor="middle"
				transform={`rotate(${angle.toFixed(2)} 100 100)`}
				fontFamily="Geist"
				fontSize={size}
				fontWeight="600"
				fill={fill}
			>
				{ch}
			</text>
		);
	});
}

/** Gold seal with ribbons (classic), 200 × 248. */
function goldSeal(c: Ctx, px: number) {
	return (
		<svg width={px} height={px * 1.24} viewBox="0 0 200 248">
			<defs>
				<radialGradient id="g" cx="38%" cy="32%" r="78%">
					<stop offset="0" stopColor="#F3E2A6" />
					<stop offset="0.5" stopColor="#D2AE5C" />
					<stop offset="1" stopColor="#9F7A2E" />
				</radialGradient>
			</defs>
			<path d="M77 150L58 244L72 232L86 246L99 160Z" fill={c.deep} />
			<path d="M123 150L142 244L128 232L114 246L101 160Z" fill={c.accent} />
			<path
				d={BURST}
				fill="url(#g)"
				stroke="#8A6A26"
				strokeOpacity="0.35"
				strokeWidth="0.8"
			/>
			<circle
				cx="100"
				cy="100"
				r="79"
				fill="none"
				stroke="#FFF6D6"
				strokeOpacity="0.7"
				strokeWidth="1.2"
			/>
			<circle
				cx="100"
				cy="100"
				r="76"
				fill="none"
				stroke="#7C5C1E"
				strokeOpacity="0.4"
				strokeWidth="0.8"
			/>
			<circle
				cx="100"
				cy="100"
				r="50"
				fill="none"
				stroke="#7C5C1E"
				strokeOpacity="0.45"
				strokeWidth="0.8"
			/>
			<circle
				cx="100"
				cy="100"
				r="47"
				fill="none"
				stroke="#FFF6D6"
				strokeOpacity="0.6"
				strokeWidth="1"
			/>
			{ringText(sealText(c), "#5B4310")}
			<g
				transform="translate(73 73) scale(2.25)"
				fill="none"
				stroke="#5B4310"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				{CAP_PATHS.map((d) => (
					<path key={d} d={d} />
				))}
			</g>
		</svg>
	);
}

/** Flat seal in the accent color (modern), 200 × 200. */
function flatSeal(c: Ctx, px: number) {
	return (
		<svg width={px} height={px} viewBox="0 0 200 200">
			<path d={BURST} fill={c.accent} />
			<circle
				cx="100"
				cy="100"
				r="78"
				fill="none"
				stroke="#FFFFFF"
				strokeOpacity="0.55"
				strokeWidth="1.2"
			/>
			<circle
				cx="100"
				cy="100"
				r="49"
				fill="none"
				stroke="#FFFFFF"
				strokeOpacity="0.55"
				strokeWidth="1.2"
			/>
			{ringText(sealText(c), "#FFFFFF")}
			<g
				transform="translate(76 76) scale(2)"
				fill="none"
				stroke="#FFFFFF"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				{AWARD_PATHS.map((d) => (
					<path key={d} d={d} />
				))}
				<circle cx="12" cy="8" r="6" />
			</g>
		</svg>
	);
}

/* ---------------------------------------------------------------- classic */

function classic(c: Ctx) {
	const { view, design, W, H } = c;
	const r = (i: number) => `M${i} ${i}H${W - i}V${H - i}H${i}Z`;
	const k = W / 1414;
	const at = (n: number) => n * k;
	const dia = (x: number, y: number, s: number) =>
		`M${x} ${y - s}L${x + s} ${y}L${x} ${y + s}L${x - s} ${y}Z`;
	const corners = [
		[at(41), at(41)],
		[W - at(41), at(41)],
		[at(41), H - at(41)],
		[W - at(41), H - at(41)],
	];
	const band = `${r(at(30))}M${at(52)} ${at(52)}V${H - at(52)}H${W - at(52)}V${at(52)}Z`;
	const two = view.signers.length > 1;
	const first = view.signers[0];
	const second = view.signers[1];
	const dateBlock = (
		<div
			style={{
				width: "16em",
				display: "flex",
				flexDirection: "column",
				alignItems: "center",
			}}
		>
			<div style={{ height: "4.2em", display: "flex", alignItems: "flex-end" }}>
				<span
					style={{
						fontFamily: SERIF,
						fontSize: "2.2em",
						lineHeight: 1.1,
						color: "#1C1917",
					}}
				>
					{view.date}
				</span>
			</div>
			<div
				style={{
					alignSelf: "stretch",
					height: 0.1 * c.u,
					marginTop: "0.25em",
					background: "#A8A29E",
				}}
			/>
			<span
				style={{ marginTop: "0.7em", fontSize: "1.3em", fontWeight: 600, color: "#1C1917" }}
			>
				{view.text.issued}
			</span>
			<span style={{ marginTop: "0.15em", fontSize: "1.05em", color: "#78716C" }}>
				{view.academy}
			</span>
		</div>
	);
	const sign = (s: CertificateView["signers"][number]) => (
		<Signature
			c={c}
			signer={s}
			align="center"
			width={16}
			line="#A8A29E"
			nameColor="#1C1917"
			titleColor="#78716C"
			ink="#1E293B"
		/>
	);
	return (
		<div
			style={{
				...fill,
				display: "flex",
				background: "radial-gradient(circle at 50% 42%, #FFFEFA 0%, #F7F3E8 100%)",
				color: "#1C1917",
			}}
		>
			<svg
				width={W}
				height={H}
				viewBox={`0 0 ${W} ${H}`}
				style={{ position: "absolute", top: 0, left: 0 }}
			>
				<defs>
					<pattern id="p" width={at(16)} height={at(16)} patternUnits="userSpaceOnUse">
						<g fill="none" stroke={c.accent} strokeWidth={at(0.8)}>
							<circle cx={at(8)} cy={at(8)} r={at(8)} />
							<circle cx="0" cy="0" r={at(8)} />
							<circle cx={at(16)} cy="0" r={at(8)} />
							<circle cx="0" cy={at(16)} r={at(8)} />
							<circle cx={at(16)} cy={at(16)} r={at(8)} />
						</g>
					</pattern>
				</defs>
				<path d={band} fillRule="evenodd" fill="url(#p)" opacity="0.55" />
				<path d={r(at(22))} fill="none" stroke={c.deep} strokeWidth={at(5)} />
				<path d={r(at(60))} fill="none" stroke={c.deep} strokeWidth={at(1.5)} />
				<path d={corners.map(([x, y]) => dia(x, y, at(13))).join("")} fill={c.deep} />
				<path d={corners.map(([x, y]) => dia(x, y, at(5))).join("")} fill="#F7F3E8" />
			</svg>
			<div
				style={{
					...fill,
					padding: "6.6em 8.4em 5.8em",
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
				}}
			>
				<div
					style={{
						width: "100%",
						display: "flex",
						alignItems: "flex-start",
						justifyContent: "space-between",
						gap: "2em",
					}}
				>
					<div
						style={{
							flex: 1,
							display: "flex",
							flexDirection: "column",
							alignItems: "flex-start",
							gap: "0.8em",
						}}
					>
						{design.show.id ? (
							<Field
								label={view.text.id}
								value={view.id}
								labelColor="#78716C"
								color="#44403C"
								mono
							/>
						) : null}
						{two ? (
							<Field
								label={view.text.issuedShort}
								value={view.date}
								labelColor="#78716C"
								color="#44403C"
							/>
						) : null}
					</div>
					{design.show.logo ? (
						<Logo c={c} tile={c.deep} mark="#FFFFFF" text="#1C1917" />
					) : null}
					<div style={{ flex: 1, display: "flex", justifyContent: "flex-end" }}>
						{design.show.qr ? (
							<div style={{ display: "flex", alignItems: "center", gap: "1em" }}>
								<span
									style={{
										fontSize: "1.05em",
										lineHeight: 1.35,
										color: "#78716C",
										textAlign: "right",
										maxWidth: "8em",
									}}
								>
									{view.text.scan}
								</span>
								<Qr c={c} px={5.2 * c.u} ink="#1C1917" border="#D6D3D1" />
							</div>
						) : null}
					</div>
				</div>
				<div
					style={{
						flex: 1,
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						justifyContent: "center",
						padding: "1em 0",
						textAlign: "center",
					}}
				>
					<span
						style={{
							fontFamily: SERIF,
							fontSize: "4.4em",
							lineHeight: 1.05,
							color: c.deep,
						}}
					>
						{view.text.title}
					</span>
					<div
						style={{
							marginTop: "1.3em",
							display: "flex",
							alignItems: "center",
							gap: "0.9em",
						}}
					>
						<div
							style={{
								width: "7em",
								height: 0.1 * c.u,
								background: c.accent,
								opacity: 0.45,
							}}
						/>
						<div
							style={{
								width: "0.7em",
								height: "0.7em",
								transform: "rotate(45deg)",
								background: c.accent,
							}}
						/>
						<div
							style={{
								width: "7em",
								height: 0.1 * c.u,
								background: c.accent,
								opacity: 0.45,
							}}
						/>
					</div>
					<span
						style={{
							marginTop: "2em",
							fontSize: "1.15em",
							fontWeight: 600,
							letterSpacing: latin(view.text.intro) ? "0.2em" : 0,
							textTransform: "uppercase",
							color: "#78716C",
						}}
					>
						{view.text.intro}
					</span>
					<span style={{ marginTop: "0.3em", ...nameStyle(c, 6.4, 5.2, "#1C1917") }}>
						{view.name}
					</span>
					<div
						style={{
							marginTop: "0.4em",
							width: "44em",
							height: 0.1 * c.u,
							background: "#CFC8BB",
						}}
					/>
					<span style={{ marginTop: "1.4em", fontSize: "1.4em", color: "#57534E" }}>
						{view.text.completed}
					</span>
					<span
						style={{
							marginTop: "0.4em",
							fontSize: `${fitSize(view.course, 2.4, 48)}em`,
							fontWeight: 600,
							lineHeight: 1.2,
							letterSpacing: "-0.015em",
							color: "#1C1917",
						}}
					>
						{view.course}
					</span>
					<span style={{ marginTop: "0.7em", fontSize: "1.2em", color: "#78716C" }}>
						{metaLine(c)}
					</span>
					<Skills c={c} border="#D6D3D1" color="#44403C" bg="#FFFFFF" justify="center" />
				</div>
				<div
					style={{ width: "100%", display: "flex", alignItems: "flex-end", gap: "2.4em" }}
				>
					<div style={{ flex: 1, display: "flex", justifyContent: "center" }}>
						{first ? sign(first) : dateBlock}
					</div>
					<div style={{ width: "9.6em", display: "flex", justifyContent: "center" }}>
						{design.show.seal ? goldSeal(c, 9.6 * c.u) : null}
					</div>
					<div style={{ flex: 1, display: "flex", justifyContent: "center" }}>
						{second ? sign(second) : first ? dateBlock : null}
					</div>
				</div>
			</div>
		</div>
	);
}

/* ---------------------------------------------------------------- modern */

function modern(c: Ctx) {
	const { view, design, portrait } = c;
	const rings = Array.from({ length: 13 }, (_, i) => 30 + i * 14);
	return (
		<div
			style={{
				...fill,
				display: "flex",
				flexDirection: portrait ? "column" : "row",
				background: "#FFFFFF",
				color: "#09090B",
			}}
		>
			<div
				style={{
					position: "relative",
					width: portrait ? "100%" : "36%",
					height: portrait ? "40%" : "100%",
					overflow: "hidden",
					boxSizing: "border-box",
					backgroundImage: `linear-gradient(160deg, ${c.accent} 0%, ${c.deep} 100%)`,
					color: "#FFFFFF",
					padding: "5em 4.6em",
					display: "flex",
					flexDirection: "column",
				}}
			>
				<svg
					width={60 * c.u}
					height={60 * c.u}
					viewBox="0 0 400 400"
					style={{
						position: "absolute",
						right: -28 * c.u,
						bottom: -28 * c.u,
						opacity: 0.16,
					}}
				>
					<g fill="none" stroke="#FFFFFF" strokeWidth="1">
						{rings.map((r) => (
							<circle key={r} cx="200" cy="200" r={r} />
						))}
					</g>
				</svg>
				<div style={{ display: "flex" }}>
					{design.show.logo ? (
						<Logo c={c} tile="#FFFFFF" mark={c.deep} text="#FFFFFF" />
					) : null}
				</div>
				<div style={{ flex: 1, minHeight: "1.5em", display: "flex" }} />
				<span
					style={{
						fontSize: "1.1em",
						fontWeight: 600,
						letterSpacing: latin(view.text.title) ? "0.2em" : 0,
						textTransform: "uppercase",
						opacity: 0.78,
					}}
				>
					{view.text.title}
				</span>
				<span
					style={{
						marginTop: "0.5em",
						fontSize: `${fitSize(view.course, 3.2, 40)}em`,
						fontWeight: 600,
						lineHeight: 1.12,
						letterSpacing: "-0.02em",
					}}
				>
					{view.course}
				</span>
				<span style={{ marginTop: "1em", fontSize: "1.25em", opacity: 0.82 }}>
					{view.meta}
				</span>
				<div style={{ flex: 1, minHeight: "1.5em", display: "flex" }} />
				{design.show.qr ? (
					<div
						style={{
							alignSelf: "flex-start",
							display: "flex",
							alignItems: "center",
							gap: "1.2em",
							padding: "0.9em 1.6em 0.9em 0.9em",
							borderRadius: "0.9em",
							background: c.deep,
							border: `${0.1 * c.u}px solid rgba(255,255,255,0.16)`,
						}}
					>
						<Qr c={c} px={6 * c.u} ink="#09090B" radius={0.5 * c.u} />
						<div style={{ display: "flex", flexDirection: "column", gap: "0.3em" }}>
							<span style={{ fontSize: "1.2em", fontWeight: 600 }}>
								{view.text.scan}
							</span>
							<span style={{ fontSize: "1.05em", opacity: 0.78 }}>
								{view.verifyHost}
							</span>
						</div>
					</div>
				) : null}
			</div>
			<div
				style={{
					flex: 1,
					boxSizing: "border-box",
					padding: "5.2em 6em 4.8em",
					display: "flex",
					flexDirection: "column",
				}}
			>
				<div
					style={{
						flex: 1,
						display: "flex",
						flexDirection: "column",
						justifyContent: "center",
						alignItems: "flex-start",
					}}
				>
					<span
						style={{
							fontSize: "1.15em",
							fontWeight: 600,
							letterSpacing: latin(view.text.awarded) ? "0.2em" : 0,
							textTransform: "uppercase",
							color: c.accent,
						}}
					>
						{view.text.awarded}
					</span>
					<span
						style={{
							marginTop: "0.3em",
							...nameStyle(c, 7.2, 6, "#09090B"),
							textAlign: "left",
						}}
					>
						{view.name}
					</span>
					<div
						style={{
							marginTop: "1.5em",
							width: "5em",
							height: "0.4em",
							borderRadius: 999,
							background: c.accent,
						}}
					/>
					<span
						style={{
							marginTop: "1.5em",
							maxWidth: "92%",
							fontSize: "1.7em",
							lineHeight: 1.55,
							color: "#52525B",
						}}
					>
						{view.text.desc}
					</span>
					<Skills
						c={c}
						border="#E4E4E7"
						color="#3F3F46"
						bg="#FAFAFA"
						justify="flex-start"
					/>
				</div>
				<div
					style={{
						display: "flex",
						alignItems: "flex-end",
						justifyContent: "space-between",
						gap: "3em",
					}}
				>
					<div style={{ display: "flex", gap: "3em" }}>
						{view.signers.map((s) => (
							<Signature
								key={s.name}
								c={c}
								signer={s}
								align="flex-start"
								width={15}
								line="#D4D4D8"
								nameColor="#09090B"
								titleColor="#71717A"
								ink="#1E293B"
							/>
						))}
					</div>
					{design.show.seal ? (
						<div style={{ display: "flex", width: "8.4em" }}>
							{flatSeal(c, 8.4 * c.u)}
						</div>
					) : null}
				</div>
				<div
					style={{
						marginTop: "2.2em",
						paddingTop: "1.6em",
						borderTop: `${0.1 * c.u}px solid #E4E4E7`,
						display: "flex",
						flexWrap: "wrap",
						gap: "1.2em 4em",
					}}
				>
					<Field
						label={view.text.issued}
						value={view.date}
						labelColor="#71717A"
						color="#09090B"
					/>
					{design.show.id ? (
						<Field
							label={view.text.id}
							value={view.id}
							labelColor="#71717A"
							color="#09090B"
							mono
						/>
					) : null}
					{design.show.score ? (
						<Field
							label={view.text.score}
							value={`${view.scorePct}%`}
							labelColor="#71717A"
							color="#09090B"
						/>
					) : null}
				</div>
			</div>
		</div>
	);
}

/* ---------------------------------------------------------------- badge */

function badge(c: Ctx) {
	const { view, design, portrait } = c;
	const align = portrait ? "center" : "flex-start";
	const badgeName = view.text.badge;
	return (
		<div
			style={{
				...fill,
				display: "flex",
				overflow: "hidden",
				background: "#09090F",
				color: "#FAFAFA",
			}}
		>
			<div
				style={{
					...fill,
					backgroundImage: `radial-gradient(circle at ${portrait ? "50% 24%" : "24% 52%"}, ${c.accent}73 0%, rgba(9,9,15,0) 45%)`,
				}}
			/>
			<div
				style={{
					...fill,
					backgroundImage: `radial-gradient(circle, rgba(255,255,255,0.09) ${0.11 * c.u}px, rgba(255,255,255,0) ${0.12 * c.u}px)`,
					backgroundSize: `${2.2 * c.u}px ${2.2 * c.u}px`,
				}}
			/>
			<div
				style={{
					...fill,
					padding: "5.6em 6.4em",
					display: "flex",
					flexDirection: portrait ? "column" : "row",
					alignItems: "center",
					gap: portrait ? "3em" : "5.5em",
				}}
			>
				<div
					style={{
						width: portrait ? "24em" : "27em",
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						gap: "3em",
					}}
				>
					{portrait && design.show.logo ? (
						<Logo c={c} tile="#FAFAFA" mark="#09090B" text="#FAFAFA" />
					) : null}
					<div style={{ position: "relative", width: "100%", display: "flex" }}>
						{hexBadge(c, (portrait ? 24 : 27) * c.u)}
						<div
							style={{
								position: "absolute",
								left: "17%",
								right: "17%",
								top: "39%",
								height: "21%",
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								textAlign: "center",
								fontSize: `${fitSize(badgeName, 1.9, 22)}em`,
								fontWeight: 600,
								lineHeight: 1.15,
								letterSpacing: "-0.01em",
								color: "#FAFAFA",
							}}
						>
							{badgeName}
						</div>
					</div>
				</div>
				<div
					style={{
						flex: 1,
						alignSelf: "stretch",
						display: "flex",
						flexDirection: "column",
						alignItems: align,
						textAlign: portrait ? "center" : "left",
					}}
				>
					{!portrait && design.show.logo ? (
						<Logo c={c} tile="#FAFAFA" mark="#09090B" text="#FAFAFA" />
					) : null}
					<div
						style={{
							flex: 1,
							display: "flex",
							flexDirection: "column",
							justifyContent: "center",
							alignItems: align,
							padding: "1.6em 0",
						}}
					>
						<span
							style={{
								fontSize: "1.15em",
								fontWeight: 600,
								letterSpacing: latin(view.text.title) ? "0.2em" : 0,
								textTransform: "uppercase",
								color: c.light,
							}}
						>
							{view.text.title}
						</span>
						<span
							style={{
								marginTop: "0.4em",
								...nameStyle(c, 7, 5.8, "#FFFFFF"),
								textAlign: portrait ? "center" : "left",
							}}
						>
							{view.name}
						</span>
						<span style={{ marginTop: "1.3em", fontSize: "1.45em", color: "#A1A1AA" }}>
							{view.text.completed}
						</span>
						<span
							style={{
								marginTop: "0.3em",
								fontSize: `${fitSize(view.course, 2.4, 44)}em`,
								fontWeight: 600,
								lineHeight: 1.2,
								letterSpacing: "-0.015em",
								color: "#FFFFFF",
							}}
						>
							{view.course}
						</span>
						<span style={{ marginTop: "0.7em", fontSize: "1.2em", color: "#A1A1AA" }}>
							{metaLine(c)}
						</span>
						<Skills
							c={c}
							border="rgba(255,255,255,0.18)"
							color="#E4E4E7"
							bg="rgba(255,255,255,0.04)"
							justify={align}
						/>
					</div>
					<div
						style={{
							alignSelf: "stretch",
							display: "flex",
							alignItems: "flex-end",
							justifyContent: "space-between",
							gap: "2.4em",
							paddingTop: "1.8em",
							borderTop: `${0.1 * c.u}px solid rgba(255,255,255,0.14)`,
							textAlign: "left",
						}}
					>
						<div style={{ display: "flex", flexWrap: "wrap", gap: "1em 3em" }}>
							<Field
								label={view.text.issuedShort}
								value={view.date}
								labelColor="#A1A1AA"
								color="#FAFAFA"
							/>
							{design.show.id ? (
								<Field
									label={view.text.id}
									value={view.id}
									labelColor="#A1A1AA"
									color="#FAFAFA"
									mono
								/>
							) : null}
							{design.show.score ? (
								<Field
									label={view.text.score}
									value={`${view.scorePct}%`}
									labelColor="#A1A1AA"
									color="#FAFAFA"
								/>
							) : null}
						</div>
						{design.show.qr ? (
							<Qr c={c} px={5.6 * c.u} ink="#09090B" radius={0.4 * c.u} />
						) : null}
					</div>
				</div>
			</div>
		</div>
	);
}

function hexBadge(c: Ctx, px: number) {
	return (
		<svg width={px} height={(px * 270) / 240} viewBox="0 0 240 270">
			<defs>
				<linearGradient id="h" x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stopColor={c.light} />
					<stop offset="0.55" stopColor={c.accent} />
					<stop offset="1" stopColor={c.deep} />
				</linearGradient>
			</defs>
			<g fill="none" stroke="#FFFFFF" strokeOpacity="0.07" strokeWidth="1">
				<circle cx="120" cy="135" r="150" />
				<circle cx="120" cy="135" r="172" />
				<circle cx="120" cy="135" r="194" />
			</g>
			<path d="M120 8L230 71.5V198.5L120 262L10 198.5V71.5Z" fill="url(#h)" />
			<path d="M120 22L217.9 78.5V191.5L120 248L22.1 191.5V78.5Z" fill="#101017" />
			<path
				d="M120 32L209.3 83.5V186.5L120 238L30.7 186.5V83.5Z"
				fill="none"
				stroke={c.light}
				strokeOpacity="0.35"
				strokeWidth="1"
			/>
			<g
				transform="translate(97 50) scale(1.9167)"
				fill="none"
				stroke={c.light}
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				{AWARD_PATHS.map((d) => (
					<path key={d} d={d} />
				))}
				<circle cx="12" cy="8" r="6" />
			</g>
			<path d="M-10 166H250L238 183L250 200H-10L2 183Z" fill={c.accent} />
			<text
				x="120"
				y="188"
				textAnchor="middle"
				fontFamily="Geist, Noto Sans Devanagari, Noto Sans Hebrew"
				fontSize="13"
				fontWeight="600"
				letterSpacing={latin(c.view.text.certified) ? 4 : 0}
				fill="#FFFFFF"
			>
				{c.view.text.certified.toUpperCase()}
			</text>
			<text
				x="120"
				y="224"
				textAnchor="middle"
				fontFamily="Geist"
				fontSize="11"
				fontWeight="600"
				letterSpacing="3"
				fill={c.light}
				opacity="0.85"
			>
				{String(c.view.year)}
			</text>
		</svg>
	);
}

/* ---------------------------------------------------------------- minimal */

function minimal(c: Ctx) {
	const { view, design, portrait } = c;
	return (
		<div
			style={{
				...fill,
				display: "flex",
				flexDirection: "column",
				background: "#FFFFFF",
				color: "#09090B",
				padding: "6.2em 7em 5.4em",
			}}
		>
			<div
				style={{
					position: "absolute",
					left: 0,
					top: 0,
					right: 0,
					height: "0.7em",
					background: c.accent,
				}}
			/>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "2em",
				}}
			>
				{design.show.logo ? (
					<Logo c={c} tile="#09090B" mark="#FFFFFF" text="#09090B" />
				) : (
					<div style={{ display: "flex" }} />
				)}
				{design.show.id ? (
					<span
						style={{ fontFamily: MONO, fontSize: "1.15em", color: "#71717A" }}
					>{`No. ${view.id}`}</span>
				) : null}
			</div>
			<div
				style={{
					flex: 1,
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					alignItems: "flex-start",
				}}
			>
				<span style={{ fontSize: "1.6em", fontWeight: 600, color: c.accent }}>
					{view.text.title}
				</span>
				<span
					style={{
						marginTop: "0.2em",
						...nameStyle(c, portrait ? 9.4 : 10, portrait ? 7.8 : 8.6, "#09090B"),
						lineHeight: 1.02,
						textAlign: "left",
					}}
				>
					{view.name}
				</span>
				<span
					style={{
						marginTop: "1.2em",
						fontSize: `${fitSize(view.course, 2.5, 52)}em`,
						lineHeight: 1.25,
						letterSpacing: "-0.015em",
						color: "#3F3F46",
					}}
				>
					{view.course}
				</span>
				<span style={{ marginTop: "0.8em", fontSize: "1.35em", color: "#71717A" }}>
					{metaLine(c)}
				</span>
				<Skills c={c} border="#E4E4E7" color="#3F3F46" bg="#FFFFFF" justify="flex-start" />
			</div>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "flex-end",
					gap: portrait ? "2em 2.6em" : "2em 4.4em",
					paddingTop: "2em",
					borderTop: `${0.1 * c.u}px solid #E4E4E7`,
				}}
			>
				<Field
					label={view.text.issued}
					value={view.date}
					labelColor="#71717A"
					color="#09090B"
				/>
				{design.show.score ? (
					<Field
						label={view.text.score}
						value={`${view.scorePct}%`}
						labelColor="#71717A"
						color="#09090B"
					/>
				) : null}
				{view.signers.map((s) => (
					<Signature
						key={s.name}
						c={c}
						signer={s}
						align="flex-start"
						width={14}
						line="#E4E4E7"
						nameColor="#09090B"
						titleColor="#71717A"
						ink="#1E293B"
						small
					/>
				))}
				<div style={{ flex: 1, display: "flex" }} />
				{design.show.qr ? (
					<div style={{ display: "flex", alignItems: "center", gap: "1em" }}>
						{portrait ? null : (
							<span
								style={{
									fontSize: "1.05em",
									lineHeight: 1.35,
									color: "#71717A",
									textAlign: "right",
									maxWidth: "8em",
								}}
							>
								{view.text.scan}
							</span>
						)}
						<Qr c={c} px={5.6 * c.u} ink="#09090B" border="#E4E4E7" />
					</div>
				) : null}
			</div>
		</div>
	);
}

/* ---------------------------------------------------------------- custom */

function slotValue(c: Ctx, name: SlotName): string {
	const v = c.view;
	switch (name) {
		case "name":
			return v.name;
		case "course":
			return v.course;
		case "date":
			return v.date;
		case "id":
			return v.id;
		case "score":
			return `${v.text.score} ${v.scorePct}%`;
		default:
			return "";
	}
}

function custom(c: Ctx) {
	const { design, W, H } = c;
	const slots = Object.entries(design.custom.slots) as [SlotName, Slot][];
	return (
		<div style={{ ...fill, display: "flex", background: "#0E1A3A" }}>
			{c.view.background ? (
				<img
					src={c.view.background}
					width={W}
					height={H}
					style={{ position: "absolute", top: 0, left: 0, objectFit: "cover" }}
				/>
			) : null}
			{slots.map(([name, s]) => {
				const box: CSSProperties = {
					position: "absolute",
					left: (s.x / 100) * W,
					top: (s.y / 100) * H,
					width: (s.w / 100) * W,
					height: (s.h / 100) * H,
					display: "flex",
					alignItems: "center",
					justifyContent:
						s.align === "left"
							? "flex-start"
							: s.align === "right"
								? "flex-end"
								: "center",
				};
				if (name === "qr") {
					const px = Math.min(box.width as number, box.height as number);
					return (
						<div key={name} style={box}>
							<Qr c={c} px={px} ink="#0A1430" />
						</div>
					);
				}
				const value = slotValue(c, name);
				return (
					<div key={name} style={box}>
						<span
							style={{
								fontFamily:
									name === "id" ? MONO : s.font === "serif" ? SERIF : SANS,
								fontWeight: s.font === "serif" ? 400 : 600,
								fontSize: `${name === "name" || name === "course" ? fitSize(value, s.size, 30) : s.size}em`,
								lineHeight: 1.1,
								color: s.color,
								textAlign: s.align,
							}}
						>
							{value}
						</span>
					</div>
				);
			})}
		</div>
	);
}
