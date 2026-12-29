CREATE TABLE `updates` (
	`id` text PRIMARY KEY NOT NULL,
	`from_version` text NOT NULL,
	`to_version` text NOT NULL,
	`status` text NOT NULL,
	`step` text NOT NULL,
	`run_token` text NOT NULL,
	`message` text,
	`account_id` text,
	`worker_name` text,
	`from_version_id` text,
	`to_version_id` text,
	`restore_at` integer,
	`started_by` text,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `updates_one_running` ON `updates` (`status`) WHERE "updates"."status" = 'running';