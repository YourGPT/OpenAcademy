/**
 * Your own certificate templates, in code. Each one shows in the admin's template picker next to
 * the built-in ones, and draws the PDF, the image for posts and the verify page like they do.
 *
 * A template is a React component drawn with Satori (https://github.com/vercel/satori): flexbox
 * only, every element with more than one child needs `display: "flex"`, and sizes in `em` are a
 * percent of the page width. Start from a built-in one in server/certificates/templates.tsx.
 */
import type { CodeTemplate } from "../server/certificates/templates";

export const codeTemplates: Record<string, CodeTemplate> = {
	// ribbon: {
	// 	name: "Ribbon",
	// 	blurb: "A band of color across the top.",
	// 	render: ({ view, accent }) => (
	// 		<div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", background: "#fff" }}>
	// 			<div style={{ display: "flex", height: "12em", background: accent }} />
	// 			<div style={{ display: "flex", flexDirection: "column", padding: "6em", gap: "1em" }}>
	// 				<span style={{ fontSize: "6em", fontFamily: "Instrument Serif" }}>{view.name}</span>
	// 				<span style={{ fontSize: "2.4em" }}>{view.course}</span>
	// 			</div>
	// 		</div>
	// 	),
	// },
};
