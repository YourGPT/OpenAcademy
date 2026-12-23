ALTER TABLE `course_translations` ADD `label` text;--> statement-breakpoint
ALTER TABLE `courses` ADD `newest_first` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `lesson_translations` ADD `questions` text;--> statement-breakpoint
ALTER TABLE `lessons` ADD `folder` text;--> statement-breakpoint
ALTER TABLE `lessons` ADD `upload_id` text;--> statement-breakpoint
ALTER TABLE `uploads` ADD `folder` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `uploads` ADD `mode` text DEFAULT 'r2' NOT NULL;--> statement-breakpoint
ALTER TABLE `uploads` ADD `original_locale` text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE `uploads` ADD `duration_sec` real;--> statement-breakpoint
-- The home page's three learning paths. Rename or translate them in the admin.
INSERT OR IGNORE INTO `learning_paths` (`id`, `slug`, `position`, `created_at`) VALUES
	('path-support', 'support', 0, unixepoch() * 1000),
	('path-sales', 'sales', 1, unixepoch() * 1000),
	('path-operations', 'operations', 2, unixepoch() * 1000);
--> statement-breakpoint
INSERT OR IGNORE INTO `learning_path_translations` (`path_id`, `locale`, `title`, `description`) VALUES
	('path-support', 'en', 'Support', 'Resolve repeated questions end to end and hand the rest to your team.'),
	('path-sales', 'en', 'Sales', 'Qualify visitors, capture leads and book meetings straight into your calendar.'),
	('path-operations', 'en', 'Operations', 'Connect your tools so the agent can look things up and update records.'),
	('path-support', 'es', 'Soporte', 'Resuelve de principio a fin las preguntas repetidas y pasa el resto a tu equipo.'),
	('path-sales', 'es', 'Ventas', 'Califica a los visitantes, capta clientes potenciales y agenda reuniones directamente en tu calendario.'),
	('path-operations', 'es', 'Operaciones', 'Conecta tus herramientas para que el agente pueda consultar datos y actualizar registros.'),
	('path-support', 'hi', 'सपोर्ट', 'बार-बार पूछे जाने वाले सवालों को पूरी तरह हल करें और बाकी अपनी टीम को सौंपें।'),
	('path-sales', 'hi', 'सेल्स', 'विज़िटर्स को परखें, लीड्स जुटाएँ और मीटिंग सीधे अपने कैलेंडर में बुक करें।'),
	('path-operations', 'hi', 'ऑपरेशंस', 'अपने टूल्स जोड़ें ताकि एजेंट जानकारी देख सके और रिकॉर्ड अपडेट कर सके।'),
	('path-support', 'he', 'תמיכה', 'פותרים שאלות חוזרות מקצה לקצה ומעבירים את השאר לצוות.'),
	('path-sales', 'he', 'מכירות', 'מסננים מבקרים, אוספים לידים וקובעים פגישות ישר ביומן.'),
	('path-operations', 'he', 'תפעול', 'מחברים את הכלים שלכם כדי שהסוכן יוכל לחפש מידע ולעדכן רשומות.');
