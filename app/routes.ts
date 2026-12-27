import { index, layout, type RouteConfig, route } from "@react-router/dev/routes";

export default [
	route("robots.txt", "routes/robots.ts"),
	route("sitemap.xml", "routes/sitemap.ts"),
	route("setup", "routes/setup.tsx"),
	// Full-screen editors, without the admin's sidebar.
	layout("routes/admin/editor-layout.tsx", [
		route("admin/appearance", "routes/admin/appearance-editor.tsx"),
		route("admin/pages/:pageId", "routes/admin/page-builder.tsx"),
		route("admin/emails/:kind", "routes/admin/email-editor.tsx"),
		route("admin/components/:componentId", "routes/admin/component-editor.tsx"),
	]),
	route("admin", "routes/admin/layout.tsx", [
		index("routes/admin/overview.tsx"),
		route("courses", "routes/admin/courses.tsx"),
		route("courses/:courseId", "routes/admin/course.tsx"),
		route("upload", "routes/admin/upload.tsx"),
		route("uploads/:uploadId", "routes/admin/review.tsx"),
		route("languages", "routes/admin/languages.tsx"),
		route("tutor", "routes/admin/tutor.tsx"),
		route("learners", "routes/admin/learners.tsx"),
		route("audiences", "routes/admin/audiences.tsx"),
		route("share", "routes/admin/share.tsx"),
		route("certification", "routes/admin/certification.tsx"),
		route("certification/templates", "routes/admin/certification-templates.tsx"),
		route("certification/design", "routes/admin/certification-design.tsx"),
		route("certification/:courseId", "routes/admin/certification-course.tsx"),
		route("settings", "routes/admin/settings/layout.tsx", [
			index("routes/admin/settings/general.tsx"),
			route("appearance", "routes/admin/settings/appearance.tsx"),
			route("pages", "routes/admin/settings/pages.tsx"),
			route("components", "routes/admin/settings/components.tsx"),
			route("assets", "routes/admin/settings/assets.tsx"),
			route("emails", "routes/admin/settings/emails.tsx"),
			route("api", "routes/admin/settings/api.tsx"),
			route("team", "routes/admin/settings/team.tsx"),
			route("system", "routes/admin/settings/system.tsx"),
			route(":section", "routes/admin/settings/later.tsx"),
		]),
		route(":section", "routes/admin/later.tsx"),
	]),
	// The default language stays at the root; others get a prefix, such as /es/sign-in.
	route(":lang?", "routes/site/layout.tsx", [
		index("routes/site/home.tsx"),
		route("sign-in", "routes/site/sign-in.tsx"),
		route("unsubscribe", "routes/site/unsubscribe.tsx"),
		route("my-learning", "routes/site/my-learning.tsx"),
		route("courses/:courseSlug", "routes/site/course.tsx"),
		route("courses/:courseSlug/exam", "routes/site/exam.tsx"),
		route("courses/:courseSlug/:lessonSlug", "routes/site/lesson.tsx"),
		route("certificates/:certId", "routes/site/certificate.tsx"),
		route("verify/:certId?", "routes/site/verify.tsx"),
		route("before-your-call", "routes/site/before-call.tsx", { id: "before-call" }),
		route("b/:token", "routes/site/before-call.tsx", { id: "before-call-personal" }),
		route("courses", "routes/site/courses.tsx"),
		// Pages made in the page builder, in other languages (/es/webinar). At the root, the
		// home route draws them (/webinar), since /:lang? takes the first segment.
		route(":pageSlug", "routes/site/page.tsx"),
		route("*", "routes/site/not-found.tsx"),
	]),
] satisfies RouteConfig;
