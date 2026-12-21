CREATE TABLE `audience_members` (
	`audience_id` text NOT NULL,
	`user_id` text NOT NULL,
	`added_at` integer NOT NULL,
	PRIMARY KEY(`audience_id`, `user_id`),
	FOREIGN KEY (`audience_id`) REFERENCES `audiences`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
DROP INDEX `events_type_idx`;--> statement-breakpoint
CREATE INDEX `events_user_idx` ON `events` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `events_type_idx` ON `events` (`type`,`created_at`);--> statement-breakpoint
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_share_links` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`kind` text DEFAULT 'link' NOT NULL,
	`name` text,
	`target` text DEFAULT 'before_call' NOT NULL,
	`course_id` text,
	`locale` text,
	`require_email` integer DEFAULT false NOT NULL,
	`show_tutor` integer DEFAULT true NOT NULL,
	`expires_at` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`visits` integer DEFAULT 0 NOT NULL,
	`last_visit_at` integer,
	`user_id` text,
	`recipient_name` text,
	`recipient_email` text,
	`booking_provider` text,
	`booking_ref` text,
	`meeting_at` integer,
	`meeting` text,
	`focus` text,
	`opened_at` integer,
	`cancel_clicked_at` integer,
	`cancelled_at` integer,
	`course_ids` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_share_links`("id", "slug", "kind", "require_email", "recipient_name", "recipient_email", "booking_provider", "booking_ref", "meeting_at", "opened_at", "course_ids", "created_by", "created_at") SELECT "id", "slug", CASE "kind" WHEN 'personal' THEN 'personal' ELSE 'link' END, "require_email", "recipient_name", "recipient_email", "booking_provider", "booking_ref", "meeting_at", "opened_at", "course_ids", "created_by", "created_at" FROM `share_links`;--> statement-breakpoint
DROP TABLE `share_links`;--> statement-breakpoint
ALTER TABLE `__new_share_links` RENAME TO `share_links`;--> statement-breakpoint
CREATE UNIQUE INDEX `share_links_slug_unique` ON `share_links` (`slug`);--> statement-breakpoint
CREATE INDEX `share_links_kind_idx` ON `share_links` (`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `share_links_booking_idx` ON `share_links` (`booking_provider`,`booking_ref`);--> statement-breakpoint
ALTER TABLE `audience_sends` ADD `added` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `audience_sends` ADD `removed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `audience_sends` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `audience_sends` ADD `http_status` integer;--> statement-breakpoint
ALTER TABLE `audiences` ADD `description` text;--> statement-breakpoint
ALTER TABLE `audiences` ADD `last_count` integer;--> statement-breakpoint
ALTER TABLE `audiences` ADD `last_emailable` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `source` text DEFAULT 'website' NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `source_link_id` text;--> statement-breakpoint
ALTER TABLE `users` ADD `last_active_at` integer;--> statement-breakpoint
INSERT OR IGNORE INTO `share_links` (`id`, `slug`, `kind`, `name`, `target`, `created_at`) VALUES ('pre-call', 'before-your-call', 'link', 'Pre-call link', 'before_call', unixepoch() * 1000);
