CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`access` text DEFAULT 'read' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_hash_unique` ON `api_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `api_keys_creator_idx` ON `api_keys` (`created_by`);--> statement-breakpoint
ALTER TABLE `audit_log` ADD `api_key_id` text;--> statement-breakpoint
CREATE INDEX `audit_log_key_idx` ON `audit_log` (`created_at`) WHERE "audit_log"."api_key_id" is not null;