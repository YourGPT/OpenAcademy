ALTER TABLE `users` ADD `invited_at` integer;--> statement-breakpoint
UPDATE `users` SET `invited_at` = `created_at` WHERE `source` IN ('invite', 'call')
	OR `id` IN (SELECT `user_id` FROM `email_sends` WHERE `kind` = 'learner-invite')
	OR `id` IN (SELECT `user_id` FROM `share_links` WHERE `kind` = 'personal');
