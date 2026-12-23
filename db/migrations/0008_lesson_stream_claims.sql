ALTER TABLE `lessons` ADD `stream_account` text;--> statement-breakpoint
ALTER TABLE `lessons` ADD `stream_claim` text;--> statement-breakpoint
ALTER TABLE `lessons` ADD `stream_claimed_at` integer;--> statement-breakpoint
ALTER TABLE `lessons` ADD `stream_checked_at` integer;--> statement-breakpoint
-- Copies made before this migration are in the account Settings › System checked last.
UPDATE `lessons` SET `stream_account` = (SELECT json_extract(`value`, '$.accountId') FROM `settings` WHERE `key` = 'video.stream') WHERE `stream_uid` IS NOT NULL;
