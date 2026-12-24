CREATE TABLE `email_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`user_id` text,
	`email` text NOT NULL,
	`reply_to` text,
	`locale` text DEFAULT 'en' NOT NULL,
	`vars` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_sends_dedupe_unique` ON `email_sends` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `email_sends_status_idx` ON `email_sends` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `email_sends_created_idx` ON `email_sends` (`created_at`);--> statement-breakpoint
CREATE INDEX `email_sends_user_idx` ON `email_sends` (`user_id`);--> statement-breakpoint
CREATE TABLE `email_templates` (
	`kind` text PRIMARY KEY NOT NULL,
	`enabled` integer,
	`doc` text,
	`updated_by` text,
	`updated_at` integer NOT NULL
);
