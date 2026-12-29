-- One open attempt per learner and exam. Older data may have several: the newest stays, which is
-- the one the exam page shows. The others were never handed in, so no result is lost.
DELETE FROM `exam_attempts`
WHERE `submitted_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `exam_attempts` newer
    WHERE newer.`user_id` = `exam_attempts`.`user_id`
      AND newer.`exam_id` = `exam_attempts`.`exam_id`
      AND newer.`submitted_at` IS NULL
      AND (newer.`started_at`, newer.`rowid`) > (`exam_attempts`.`started_at`, `exam_attempts`.`rowid`)
  );
--> statement-breakpoint
CREATE UNIQUE INDEX `exam_attempts_open_unique` ON `exam_attempts` (`exam_id`,`user_id`) WHERE submitted_at IS NULL;
