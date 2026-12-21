CREATE TABLE `components` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`section` text,
	`html` text DEFAULT '' NOT NULL,
	`css` text DEFAULT '' NOT NULL,
	`fields` text,
	`created_by` text,
	`updated_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `pages` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `pages` ADD `draft` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `published` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `publish_at` integer;--> statement-breakpoint
ALTER TABLE `pages` ADD `published_at` integer;--> statement-breakpoint
ALTER TABLE `pages` ADD `updated_by` text;--> statement-breakpoint
ALTER TABLE `users` ADD `course_access` text;