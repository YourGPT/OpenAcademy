ALTER TABLE `certificates` ADD `score` integer;--> statement-breakpoint
ALTER TABLE `certificates` ADD `total` integer;--> statement-breakpoint
ALTER TABLE `certificates` ADD `expires_at` integer;--> statement-breakpoint
ALTER TABLE `certificates` ADD `shared_via` text;--> statement-breakpoint
ALTER TABLE `certificates` ADD `verify_views` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `certificates_course_idx` ON `certificates` (`course_id`,`issued_at`);--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `flags` text;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `option_order` text;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `total` integer;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `reminded_at` integer;--> statement-breakpoint
ALTER TABLE `exam_questions` ADD `lesson_id` text REFERENCES lessons(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `exam_questions` ADD `chapter_id` text REFERENCES chapters(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `exams` ADD `shuffle` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `exams` ADD `review_after_pass` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `exams` ADD `answers_after_fail` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `exams` ADD `design` text;