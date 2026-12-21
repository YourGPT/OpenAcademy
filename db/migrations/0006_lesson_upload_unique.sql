-- One lesson per folder upload. Older data may have two lessons from one upload (published
-- twice): the first keeps the link; the others keep their files' keys but drop the link.
UPDATE `lessons` SET `upload_id` = NULL
WHERE `upload_id` IS NOT NULL
  AND `id` NOT IN (SELECT `id` FROM `lessons` l WHERE l.`upload_id` = `lessons`.`upload_id` ORDER BY l.`created_at`, l.`id` LIMIT 1);
--> statement-breakpoint
CREATE UNIQUE INDEX `lessons_upload_unique` ON `lessons` (`upload_id`);
