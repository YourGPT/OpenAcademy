/**
 * The D1 schema for every goal area: accounts, the learner site, the tutor, certification
 * and the admin. M1 uses the accounts, settings and job tables; later milestones fill the rest.
 * After changing this file, run `npm run db:generate` to write a migration.
 */
import { sql } from "drizzle-orm";
import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { ASSET_KINDS } from "../server/lib/asset-model";
import type { EmailDoc } from "../server/lib/email-model";
import { ROLES, type Role } from "../server/lib/permissions";

const id = () =>
	text("id")
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID());
const createdAt = (name = "created_at") =>
	integer(name, { mode: "timestamp_ms" })
		.notNull()
		.$defaultFn(() => new Date());
const updatedAt = () =>
	integer("updated_at", { mode: "timestamp_ms" })
		.notNull()
		.$defaultFn(() => new Date())
		.$onUpdateFn(() => new Date());
const ts = (name: string) => integer(name, { mode: "timestamp_ms" });
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();
const bool = (name: string) => integer(name, { mode: "boolean" });

export { ROLES, type Role };

// ---------------------------------------------------------------------------
// Accounts and sign-in (goal 3)
// ---------------------------------------------------------------------------

/** Learners and team members. A team member has a role; a learner's role is null. */
export const users = sqliteTable(
	"users",
	{
		id: id(),
		email: text("email").notNull(),
		name: text("name"),
		locale: text("locale").notNull().default("en"),
		/** Course news by email. Starts unticked. */
		newsOptIn: bool("news_opt_in").notNull().default(false),
		role: text("role", { enum: ROLES }),
		/** How they arrived: the website, a booked call, an admin's invite, or a share link. */
		source: text("source", { enum: ["website", "call", "invite", "link"] })
			.notNull()
			.default("website"),
		/** The share link that brought them, if any. */
		sourceLinkId: text("source_link_id"),
		/** An admin invited them, or they booked a call. Lets them watch when it's invite only. */
		invitedAt: ts("invited_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		lastSignInAt: ts("last_sign_in_at"),
		/** Last watched, asked or signed in. */
		lastActiveAt: ts("last_active_at"),
		/** Team members with the Editor role: the course IDs they may edit. Null means all courses. */
		courseAccess: json<string[]>("course_access"),
	},
	(t) => [uniqueIndex("users_email_unique").on(t.email), index("users_role_idx").on(t.role)],
);

/** One row per signed-in device. The cookie carries a signed token; this row holds its hash. */
export const sessions = sqliteTable(
	"sessions",
	{
		id: text("id").primaryKey(), // SHA-256 of the cookie token
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: createdAt(),
		expiresAt: ts("expires_at").notNull(),
		lastUsedAt: ts("last_used_at"),
		userAgent: text("user_agent"),
		revokedAt: ts("revoked_at"),
	},
	(t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

/** 6-digit codes. Only an HMAC of the code is stored. Valid 10 minutes, 3 tries. */
export const loginCodes = sqliteTable(
	"login_codes",
	{
		id: id(),
		email: text("email").notNull(),
		codeHash: text("code_hash").notNull(),
		/** signin: learners and team. setup: the first admin. test: System's test email. */
		purpose: text("purpose", { enum: ["signin", "setup", "test"] })
			.notNull()
			.default("signin"),
		attempts: integer("attempts").notNull().default(0),
		newsOptIn: bool("news_opt_in").notNull().default(false),
		locale: text("locale").notNull().default("en"),
		createdAt: createdAt(),
		expiresAt: ts("expires_at").notNull(),
		consumedAt: ts("consumed_at"),
	},
	(t) => [index("login_codes_email_idx").on(t.email, t.createdAt)],
);

/** Fixed-window counters for rate limits (per email, per IP). */
export const rateLimits = sqliteTable("rate_limits", {
	key: text("key").primaryKey(),
	count: integer("count").notNull(),
	resetAt: integer("reset_at").notNull(),
});

/** Team invitations (Settings › Team). The ID is the token in the sign-in link; it lasts 7 days. */
export const teamInvites = sqliteTable(
	"team_invites",
	{
		id: id(),
		email: text("email").notNull(),
		role: text("role", { enum: ROLES }).notNull(),
		/** Course IDs this person may edit; null means all courses. */
		courseAccess: json<string[]>("course_access"),
		invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
		createdAt: createdAt(),
		acceptedAt: ts("accepted_at"),
	},
	(t) => [index("team_invites_email_idx").on(t.email)],
);

// ---------------------------------------------------------------------------
// Settings and languages (goal 5)
// ---------------------------------------------------------------------------

/** Key-value settings changed in the admin. Values are JSON. */
export const settings = sqliteTable("settings", {
	key: text("key").primaryKey(),
	value: json<unknown>("value").notNull(),
	updatedAt: updatedAt(),
	updatedBy: text("updated_by"),
});

/** Languages learners can choose. Menus come from locales/; course text is translated by hand. */
export const languages = sqliteTable("languages", {
	code: text("code").primaryKey(),
	enabled: bool("enabled").notNull().default(true),
	isDefault: bool("is_default").notNull().default(false),
	position: integer("position").notNull().default(0),
	createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Learner site: paths, courses, lessons, media, progress (goal 1)
// ---------------------------------------------------------------------------

export const learningPaths = sqliteTable("learning_paths", {
	id: id(),
	slug: text("slug").notNull().unique(),
	position: integer("position").notNull().default(0),
	createdAt: createdAt(),
});

export const learningPathTranslations = sqliteTable(
	"learning_path_translations",
	{
		pathId: text("path_id")
			.notNull()
			.references(() => learningPaths.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		title: text("title").notNull(),
		description: text("description"),
	},
	(t) => [primaryKey({ columns: [t.pathId, t.locale] })],
);

export const courses = sqliteTable(
	"courses",
	{
		id: id(),
		slug: text("slug").notNull(),
		pathId: text("path_id").references(() => learningPaths.id, { onDelete: "set null" }),
		originalLocale: text("original_locale").notNull().default("en"),
		visibility: text("visibility", { enum: ["public", "link", "hidden"] })
			.notNull()
			.default("hidden"),
		position: integer("position").notNull().default(0),
		coverKey: text("cover_key"),
		/** New uploads go to the top (for courses like monthly product updates). */
		newestFirst: bool("newest_first").notNull().default(false),
		createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("courses_slug_unique").on(t.slug)],
);

export const courseTranslations = sqliteTable(
	"course_translations",
	{
		courseId: text("course_id")
			.notNull()
			.references(() => courses.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		title: text("title").notNull(),
		/** A short tag shown on the course card, such as "Start here". */
		label: text("label"),
		summary: text("summary"),
		description: text("description"),
	},
	(t) => [primaryKey({ columns: [t.courseId, t.locale] })],
);

/** A video lesson. Status is per video: Draft, In review or Published. */
export const lessons = sqliteTable(
	"lessons",
	{
		id: id(),
		courseId: text("course_id")
			.notNull()
			.references(() => courses.id, { onDelete: "cascade" }),
		slug: text("slug").notNull(),
		position: integer("position").notNull().default(0),
		status: text("status", { enum: ["draft", "review", "published"] })
			.notNull()
			.default("draft"),
		originalLocale: text("original_locale").notNull().default("en"),
		durationSec: real("duration_sec"),
		/** R2 key of the .mp4 (muted when per-language audio exists). */
		videoKey: text("video_key"),
		/** Cloudflare Stream video UID: a copy of videoKey, made when delivery is Stream. */
		streamUid: text("stream_uid"),
		/** copying: Stream is fetching or encoding it. ready: it plays. failed: see streamError. */
		streamStatus: text("stream_status", { enum: ["copying", "ready", "failed"] }),
		streamError: text("stream_error"),
		/** The R2 key that was copied. A replaced video plays from R2 until it's copied again. */
		streamKey: text("stream_key"),
		/** The Stream account the copy is in. A copy in another account doesn't count. */
		streamAccount: text("stream_account"),
		/** The copy job that holds this lesson (its run ID), so two jobs never copy it twice. */
		streamClaim: text("stream_claim"),
		streamClaimedAt: ts("stream_claimed_at"),
		/** When a ready copy was last seen on Stream (the hourly job checks a few at a time). */
		streamCheckedAt: ts("stream_checked_at"),
		posterKey: text("poster_key"),
		storyboardKey: text("storyboard_key"),
		/** The uploaded folder's name, such as what-shipped-2026-07. */
		folder: text("folder"),
		uploadId: text("upload_id"),
		publishedAt: ts("published_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		uniqueIndex("lessons_course_slug_unique").on(t.courseId, t.slug),
		index("lessons_course_idx").on(t.courseId, t.position),
		/** A folder upload becomes one lesson; deleting it removes the folder's files. */
		uniqueIndex("lessons_upload_unique").on(t.uploadId),
	],
);

export const lessonTranslations = sqliteTable(
	"lesson_translations",
	{
		lessonId: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		title: text("title").notNull(),
		description: text("description"),
		/** Transcript built from the VTT, as JSON [{ s: seconds, t: text }], rendered into the page. */
		transcript: json<{ s: number; t: string }[]>("transcript"),
		/** Not used since 1.3.0: suggested questions are set in YourGPT. Kept with what was saved. */
		questions: json<string[]>("questions"),
	},
	(t) => [primaryKey({ columns: [t.lessonId, t.locale] })],
);

/** Per-language files for a lesson: audio (.m4a), captions (.vtt) and chapter images. */
export const lessonMedia = sqliteTable(
	"lesson_media",
	{
		id: id(),
		lessonId: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		locale: text("locale"),
		kind: text("kind", { enum: ["audio", "captions", "chapter_image"] }).notNull(),
		key: text("key").notNull(),
		bytes: integer("bytes"),
		createdAt: createdAt(),
	},
	(t) => [index("lesson_media_lesson_idx").on(t.lessonId, t.kind, t.locale)],
);

export const chapters = sqliteTable(
	"chapters",
	{
		id: id(),
		lessonId: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		position: integer("position").notNull(),
		startSec: real("start_sec").notNull(),
		imageKey: text("image_key"),
	},
	(t) => [index("chapters_lesson_idx").on(t.lessonId, t.position)],
);

export const chapterTranslations = sqliteTable(
	"chapter_translations",
	{
		chapterId: text("chapter_id")
			.notNull()
			.references(() => chapters.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		title: text("title").notNull(),
	},
	(t) => [primaryKey({ columns: [t.chapterId, t.locale] })],
);

/** A folder upload: files go straight to R2, then the admin reviews the result. */
export const uploads = sqliteTable(
	"uploads",
	{
		id: id(),
		courseId: text("course_id").references(() => courses.id, { onDelete: "cascade" }),
		lessonId: text("lesson_id").references(() => lessons.id, { onDelete: "set null" }),
		status: text("status", { enum: ["uploading", "checking", "ready", "failed", "published"] })
			.notNull()
			.default("uploading"),
		/** The uploaded folder's name. Files are stored under uploads/<id>/. */
		folder: text("folder").notNull().default(""),
		/** "r2": straight to R2 through presigned URLs. "worker": through the Worker (local development). */
		mode: text("mode", { enum: ["r2", "worker"] })
			.notNull()
			.default("r2"),
		originalLocale: text("original_locale").notNull().default("en"),
		durationSec: real("duration_sec"),
		/** Files found in the folder, with checks and problems. */
		manifest: json<Record<string, unknown>>("manifest"),
		createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index("uploads_status_idx").on(t.status)],
);

export const progress = sqliteTable(
	"progress",
	{
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		lessonId: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		positionSec: real("position_sec").notNull().default(0),
		watchedSec: real("watched_sec").notNull().default(0),
		locale: text("locale"),
		completedAt: ts("completed_at"),
		updatedAt: updatedAt(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.lessonId] }),
		index("progress_user_idx").on(t.userId, t.updatedAt),
	],
);

// ---------------------------------------------------------------------------
// AI tutor (goal 2)
// ---------------------------------------------------------------------------

/** Not used since 1.3.0: the chatbot reads the open video instead of being trained on captions. */
export const captionSyncs = sqliteTable(
	"caption_syncs",
	{
		lessonId: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		status: text("status", { enum: ["pending", "synced", "failed"] })
			.notNull()
			.default("pending"),
		externalId: text("external_id"),
		error: text("error"),
		syncedAt: ts("synced_at"),
		updatedAt: updatedAt(),
	},
	(t) => [primaryKey({ columns: [t.lessonId, t.locale] })],
);

/** Questions asked of the tutor, for the admin's "Asked by learners". */
export const tutorQuestions = sqliteTable(
	"tutor_questions",
	{
		id: id(),
		userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
		lessonId: text("lesson_id").references(() => lessons.id, { onDelete: "set null" }),
		chapterId: text("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
		locale: text("locale"),
		atSec: real("at_sec"),
		question: text("question").notNull(),
		answered: bool("answered").notNull().default(true),
		/** Not used since 1.3.0: handing over to a person is set in YourGPT. */
		handedOff: bool("handed_off").notNull().default(false),
		createdAt: createdAt(),
	},
	(t) => [index("tutor_questions_lesson_idx").on(t.lessonId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Certification (goal 4)
// ---------------------------------------------------------------------------

export const exams = sqliteTable("exams", {
	id: id(),
	courseId: text("course_id")
		.notNull()
		.unique()
		.references(() => courses.id, { onDelete: "cascade" }),
	questionCount: integer("question_count").notNull().default(15),
	passMark: integer("pass_mark").notNull().default(12),
	maxAttempts: integer("max_attempts").notNull().default(3),
	cooldownHours: integer("cooldown_hours").notNull().default(24),
	enabled: bool("enabled").notNull().default(false),
	/** Shuffle the questions and their answers for each attempt. */
	shuffle: bool("shuffle").notNull().default(true),
	/** Show missed questions, with the right answer, after passing. */
	reviewAfterPass: bool("review_after_pass").notNull().default(true),
	/** Show the right answers to people who fail. */
	answersAfterFail: bool("answers_after_fail").notNull().default(false),
	/** This course's certificate design; null uses the academy's. */
	design: json<Record<string, unknown>>("design"),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

export const examQuestions = sqliteTable(
	"exam_questions",
	{
		id: id(),
		examId: text("exam_id")
			.notNull()
			.references(() => exams.id, { onDelete: "cascade" }),
		position: integer("position").notNull().default(0),
		/** Index of the right option, the same in every language. */
		correctOption: integer("correct_option").notNull(),
		/** Where to rewatch the answer. */
		lessonId: text("lesson_id").references(() => lessons.id, { onDelete: "set null" }),
		chapterId: text("chapter_id").references(() => chapters.id, { onDelete: "set null" }),
		createdAt: createdAt(),
	},
	(t) => [index("exam_questions_exam_idx").on(t.examId, t.position)],
);

export const examQuestionTranslations = sqliteTable(
	"exam_question_translations",
	{
		questionId: text("question_id")
			.notNull()
			.references(() => examQuestions.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		prompt: text("prompt").notNull(),
		options: json<string[]>("options").notNull(),
		explanation: text("explanation"),
	},
	(t) => [primaryKey({ columns: [t.questionId, t.locale] })],
);

export const examAttempts = sqliteTable(
	"exam_attempts",
	{
		id: id(),
		examId: text("exam_id")
			.notNull()
			.references(() => exams.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		questionIds: json<string[]>("question_ids").notNull(),
		answers: json<Record<string, number>>("answers"),
		flags: json<string[]>("flags"),
		/** Answer order per question when shuffled: shown position → stored option index. */
		optionOrder: json<Record<string, number[]>>("option_order"),
		score: integer("score"),
		total: integer("total"),
		passed: bool("passed"),
		startedAt: createdAt("started_at"),
		submittedAt: ts("submitted_at"),
		/** When the "you can try again" email went out. */
		remindedAt: ts("reminded_at"),
	},
	(t) => [
		index("exam_attempts_user_idx").on(t.userId, t.examId, t.startedAt),
		/** One open attempt per learner and exam. */
		uniqueIndex("exam_attempts_open_unique")
			.on(t.examId, t.userId)
			.where(sql`submitted_at IS NULL`),
	],
);

/** Built-in and custom certificate designs. Fields are draggable in the designer. */
export const certificateTemplates = sqliteTable("certificate_templates", {
	id: id(),
	name: text("name").notNull(),
	kind: text("kind", { enum: ["builtin", "custom"] })
		.notNull()
		.default("custom"),
	design: json<Record<string, unknown>>("design").notNull(),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

/**
 * Issued certificates. The ID (YGA-XXXX-XXXX) is random, and looking it up here is the proof.
 * It is not signed with SESSION_SECRET.
 */
export const certificates = sqliteTable(
	"certificates",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		courseId: text("course_id")
			.notNull()
			.references(() => courses.id, { onDelete: "cascade" }),
		attemptId: text("attempt_id").references((): AnySQLiteColumn => examAttempts.id, {
			onDelete: "set null",
		}),
		templateId: text("template_id").references(() => certificateTemplates.id, {
			onDelete: "set null",
		}),
		nameOnCertificate: text("name_on_certificate").notNull(),
		/** The learner can fix their name until this time (7 days after issue). */
		nameEditableUntil: ts("name_editable_until").notNull(),
		locale: text("locale").notNull().default("en"),
		pdfKey: text("pdf_key"),
		imageKey: text("image_key"),
		score: integer("score"),
		total: integer("total"),
		expiresAt: ts("expires_at"),
		/** Where the learner shared it: linkedin-profile, linkedin, x, facebook, link. */
		sharedVia: json<string[]>("shared_via"),
		/** Visits to the public verify page. */
		verifyViews: integer("verify_views").notNull().default(0),
		issuedAt: createdAt("issued_at"),
		revokedAt: ts("revoked_at"),
		revokedReason: text("revoked_reason"),
	},
	(t) => [
		index("certificates_user_idx").on(t.userId),
		index("certificates_course_idx").on(t.courseId, t.issuedAt),
		uniqueIndex("certificates_user_course_unique").on(t.userId, t.courseId),
	],
);

// ---------------------------------------------------------------------------
// Admin: audiences, share links, pages, components, analytics (goal 5)
// ---------------------------------------------------------------------------

export const audiences = sqliteTable("audiences", {
	id: id(),
	name: text("name").notNull(),
	/** What the audience is for, shown under its name. */
	description: text("description"),
	/** Rule-based filters, such as course progress, language or opt-in. */
	rules: json<Record<string, unknown>>("rules").notNull(),
	destination: text("destination", { enum: ["webhook", "n8n", "zapier", "make", "csv"] })
		.notNull()
		.default("csv"),
	destinationUrl: text("destination_url"),
	signingSecret: text("signing_secret"),
	enabled: bool("enabled").notNull().default(true),
	lastSentAt: ts("last_sent_at"),
	lastStatus: text("last_status"),
	/** People in it at the last count, and how many can be emailed. */
	lastCount: integer("last_count"),
	lastEmailable: integer("last_emailable"),
	createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

export const audienceSends = sqliteTable(
	"audience_sends",
	{
		id: id(),
		audienceId: text("audience_id")
			.notNull()
			.references(() => audiences.id, { onDelete: "cascade" }),
		status: text("status", { enum: ["queued", "sent", "failed"] })
			.notNull()
			.default("queued"),
		count: integer("count").notNull().default(0),
		added: integer("added").notNull().default(0),
		removed: integer("removed").notNull().default(0),
		attempts: integer("attempts").notNull().default(0),
		/** The destination's HTTP status. */
		httpStatus: integer("http_status"),
		error: text("error"),
		createdAt: createdAt(),
		finishedAt: ts("finished_at"),
	},
	(t) => [index("audience_sends_audience_idx").on(t.audienceId, t.createdAt)],
);

/** Who was in an audience at its last successful send, to send who joined and who left. */
export const audienceMembers = sqliteTable(
	"audience_members",
	{
		audienceId: text("audience_id")
			.notNull()
			.references(() => audiences.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		addedAt: createdAt("added_at"),
	},
	(t) => [primaryKey({ columns: [t.audienceId, t.userId] })],
);

export interface MeetingInfo {
	title: string | null;
	startsAt: number | null;
	endsAt: number | null;
	timeZone: string | null;
	joinUrl: string | null;
	hostName: string | null;
	hostEmail: string | null;
	cancelUrl: string | null;
	rescheduleUrl: string | null;
}

/**
 * Share links. A `link` has a slug (/webinar-dec) and opens "Before your call" or a course, in a
 * language. A `personal` link (/b/<slug>) is made for each booked call by Calendly or Cal.com and
 * tracks the invitee's watching without them signing in.
 */
export const shareLinks = sqliteTable(
	"share_links",
	{
		id: id(),
		slug: text("slug").notNull(),
		kind: text("kind", { enum: ["link", "personal"] })
			.notNull()
			.default("link"),
		name: text("name"),
		/** What it opens. */
		target: text("target", { enum: ["before_call", "course"] })
			.notNull()
			.default("before_call"),
		courseId: text("course_id").references(() => courses.id, { onDelete: "set null" }),
		/** A language code, or null to match the visitor's browser. */
		locale: text("locale"),
		requireEmail: bool("require_email").notNull().default(false),
		showTutor: bool("show_tutor").notNull().default(true),
		expiresAt: ts("expires_at"),
		enabled: bool("enabled").notNull().default(true),
		visits: integer("visits").notNull().default(0),
		lastVisitAt: ts("last_visit_at"),
		/** Personal links: the invitee and their booking. */
		userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
		recipientName: text("recipient_name"),
		recipientEmail: text("recipient_email"),
		bookingProvider: text("booking_provider", {
			enum: ["calendly", "cal", "google", "manual"],
		}),
		bookingRef: text("booking_ref"),
		meetingAt: ts("meeting_at"),
		meeting: json<MeetingInfo>("meeting"),
		/** What the invitee asked the host to focus on. */
		focus: json<Record<string, unknown>>("focus"),
		openedAt: ts("opened_at"),
		cancelClickedAt: ts("cancel_clicked_at"),
		cancelledAt: ts("cancelled_at"),
		courseIds: json<string[]>("course_ids"),
		createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("share_links_slug_unique").on(t.slug),
		index("share_links_kind_idx").on(t.kind, t.createdAt),
		index("share_links_booking_idx").on(t.bookingProvider, t.bookingRef),
	],
);

/**
 * Pages built in the page builder: custom pages (/webinar) and the built-in pages that take
 * sections (slugs starting with "@": @home, @courses, @before-call, @course/<id>). `draft` is the
 * builder's working copy; `published` is what learners see. See server/lib/page-model.ts.
 */
export const pages = sqliteTable(
	"pages",
	{
		id: id(),
		slug: text("slug").notNull(),
		kind: text("kind", { enum: ["custom", "builtin"] })
			.notNull()
			.default("custom"),
		name: text("name").notNull().default(""),
		status: text("status", { enum: ["draft", "published"] })
			.notNull()
			.default("draft"),
		draft: json<unknown>("draft"),
		published: json<unknown>("published"),
		/** A published page goes live at this time (null: at once). */
		publishAt: ts("publish_at"),
		publishedAt: ts("published_at"),
		updatedBy: text("updated_by"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("pages_slug_unique").on(t.slug)],
);

/** A published page resolved for one language: the JSON sections learners get, cached in KV. */
export const pageContents = sqliteTable(
	"page_contents",
	{
		pageId: text("page_id")
			.notNull()
			.references(() => pages.id, { onDelete: "cascade" }),
		locale: text("locale").notNull(),
		title: text("title").notNull(),
		description: text("description"),
		sections: json<unknown[]>("sections").notNull(),
		updatedAt: updatedAt(),
	},
	(t) => [primaryKey({ columns: [t.pageId, t.locale] })],
);

/**
 * Reusable components. "section": a section saved from the page builder, shared by every page that
 * uses it. "code": sandboxed HTML and CSS with fields editors fill in. Scripts stay off unless the
 * Owner turns them on in System.
 */
export const components = sqliteTable("components", {
	id: id(),
	name: text("name").notNull(),
	kind: text("kind", { enum: ["section", "code"] }).notNull(),
	description: text("description").notNull().default(""),
	/** kind "section": the section (type, style, data and text per language). */
	section: json<unknown>("section"),
	/** kind "code": the HTML, CSS and fields. */
	html: text("html").notNull().default(""),
	css: text("css").notNull().default(""),
	fields: json<unknown[]>("fields"),
	createdBy: text("created_by"),
	updatedBy: text("updated_by"),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

/**
 * The asset library: images, PDFs and fonts for pages, components, emails and the appearance. The
 * files are in R2. See server/lib/asset-model.ts for their addresses.
 */
export const assets = sqliteTable(
	"assets",
	{
		id: id(),
		kind: text("kind", { enum: ASSET_KINDS }).notNull(),
		/** In R2: assets/<id>, or pages/<name> for images from before the library. */
		key: text("key").notNull(),
		/** Changes when the file is replaced. Empty: an image from before the library, as it was. */
		version: text("version").notNull(),
		/** The readable end of its address. Renaming the file in the library doesn't change it. */
		fileName: text("file_name").notNull(),
		name: text("name").notNull(),
		type: text("type").notNull(),
		bytes: integer("bytes").notNull(),
		/** What an image shows, per language. */
		alt: json<Record<string, string>>("alt")
			.notNull()
			.$defaultFn(() => ({})),
		/** Fonts: one file has every weight. */
		variable: bool("variable").notNull().default(false),
		uploadedBy: text("uploaded_by"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("assets_key_unique").on(t.key)],
);

/** Raw analytics events, kept 90 days. */
export const events = sqliteTable(
	"events",
	{
		id: id(),
		type: text("type").notNull(),
		userId: text("user_id"),
		courseId: text("course_id"),
		lessonId: text("lesson_id"),
		locale: text("locale"),
		data: json<Record<string, unknown>>("data"),
		createdAt: createdAt(),
	},
	(t) => [
		index("events_created_idx").on(t.createdAt),
		index("events_type_idx").on(t.type, t.createdAt),
		index("events_user_idx").on(t.userId, t.createdAt),
	],
);

/** Daily rollups read by Overview and Learners. */
export const dailyStats = sqliteTable(
	"daily_stats",
	{
		day: text("day").notNull(), // YYYY-MM-DD
		metric: text("metric").notNull(),
		dimension: text("dimension").notNull().default(""),
		value: real("value").notNull().default(0),
	},
	(t) => [primaryKey({ columns: [t.day, t.metric, t.dimension] })],
);

/** Admin actions, for the record. */
export const auditLog = sqliteTable(
	"audit_log",
	{
		id: id(),
		actorId: text("actor_id"),
		action: text("action").notNull(),
		target: text("target"),
		data: json<Record<string, unknown>>("data"),
		/** The API key the change was made with; null when it was made in the admin. */
		apiKeyId: text("api_key_id"),
		createdAt: createdAt(),
	},
	(t) => [
		index("audit_log_created_idx").on(t.createdAt),
		// Settings › API keys lists only these.
		index("audit_log_key_idx").on(t.createdAt).where(sql`${t.apiKeyId} is not null`),
	],
);

/**
 * API keys for the management API (/api/v1) and the MCP server (/api/mcp). Only a hash is kept.
 * A key acts as the person who made it, with the role and courses they have now.
 */
export const apiKeys = sqliteTable(
	"api_keys",
	{
		id: id(),
		name: text("name").notNull(),
		/** The key's first characters, to tell keys apart. */
		prefix: text("prefix").notNull(),
		/** SHA-256 of the key, which has 256 random bits. */
		keyHash: text("key_hash").notNull(),
		access: text("access", { enum: ["read", "write"] })
			.notNull()
			.default("read"),
		createdBy: text("created_by")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: createdAt(),
		/** Null: until it's revoked. */
		expiresAt: ts("expires_at"),
		lastUsedAt: ts("last_used_at"),
		revokedAt: ts("revoked_at"),
	},
	(t) => [
		uniqueIndex("api_keys_hash_unique").on(t.keyHash),
		index("api_keys_creator_idx").on(t.createdBy),
	],
);

// ---------------------------------------------------------------------------
// Emails (Settings › Emails)
// ---------------------------------------------------------------------------

/** What the admin changed about an email: its switch and its template. No row: the built-in one. */
export const emailTemplates = sqliteTable("email_templates", {
	/** An email in server/lib/email-model.ts, such as "welcome". */
	kind: text("kind").primaryKey(),
	/** Null: the default. Some switches live in settings instead (see server/services/emails.ts). */
	enabled: bool("enabled"),
	/** The edited template; null uses the built-in one. */
	doc: json<EmailDoc>("doc"),
	updatedBy: text("updated_by"),
	updatedAt: updatedAt(),
});

/**
 * Every email an event asked for, one row each. The row is written first and a queue message sends
 * it. `dedupeKey` names the event, so an event that runs twice still makes one email. Sign-in codes
 * aren't kept here.
 */
export const emailSends = sqliteTable(
	"email_sends",
	{
		id: id(),
		kind: text("kind").notNull(),
		dedupeKey: text("dedupe_key").notNull(),
		userId: text("user_id"),
		/** Emptied after 90 days. */
		email: text("email").notNull(),
		replyTo: text("reply_to"),
		locale: text("locale").notNull().default("en"),
		/** The template's variables. Emptied once the email is done. */
		vars: json<Record<string, string>>("vars"),
		/** logged: no sender is set up. skipped: switched off or unsubscribed before it went out. */
		status: text("status", {
			enum: ["queued", "sending", "sent", "logged", "skipped", "failed"],
		})
			.notNull()
			.default("queued"),
		attempts: integer("attempts").notNull().default(0),
		error: text("error"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		uniqueIndex("email_sends_dedupe_unique").on(t.dedupeKey),
		index("email_sends_status_idx").on(t.status, t.updatedAt),
		index("email_sends_created_idx").on(t.createdAt),
		index("email_sends_user_idx").on(t.userId),
	],
);

/** Background job runs from the hourly cron and the queue. */
export const jobRuns = sqliteTable(
	"job_runs",
	{
		id: id(),
		kind: text("kind").notNull(),
		status: text("status", { enum: ["queued", "running", "done", "failed"] })
			.notNull()
			.default("queued"),
		detail: text("detail"),
		startedAt: createdAt("started_at"),
		finishedAt: ts("finished_at"),
	},
	(t) => [index("job_runs_kind_idx").on(t.kind, t.startedAt)],
);

/**
 * One-click updates (server/services/one-click.ts). A retry goes on with the same row. The old and
 * the new version both use this table during an update, so only add nullable columns to it.
 */
export const updates = sqliteTable(
	"updates",
	{
		id: id(),
		fromVersion: text("from_version").notNull(),
		toVersion: text("to_version").notNull(),
		status: text("status", { enum: ["running", "done", "failed"] }).notNull(),
		step: text("step").notNull(),
		/** New on every start, so messages from an earlier try are ignored. */
		runToken: text("run_token").notNull(),
		/** Why it failed or is waiting, in words for the Owner. */
		message: text("message"),
		/** The Cloudflare account and Worker, found by the first step. */
		accountId: text("account_id"),
		workerName: text("worker_name"),
		/** Cloudflare's IDs of the Worker version that was live before, and of the new one. */
		fromVersionId: text("from_version_id"),
		toVersionId: text("to_version_id"),
		/** Just before the first database change: the time to restore the database to. */
		restoreAt: ts("restore_at"),
		startedBy: text("started_by"),
		startedAt: createdAt("started_at"),
		/** The last sign of life. A run that's silent for long has died. */
		updatedAt: updatedAt(),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		// Only one update at a time, also when two clicks arrive together.
		uniqueIndex("updates_one_running").on(t.status).where(sql`${t.status} = 'running'`),
	],
);
