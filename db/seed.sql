-- Sample team members for local development, one per role, plus a learner.
-- Run after finishing the setup wizard: npm run db:seed
-- Sign in as any of them with an emailed code (shown in the npm run dev terminal).
INSERT OR IGNORE INTO users (id, email, name, locale, news_opt_in, role, created_at, updated_at) VALUES
	('seed-admin',   'admin.seed@example.com',   'Ada Admin',     'en', 0, 'admin',   unixepoch() * 1000, unixepoch() * 1000),
	('seed-editor',  'editor.seed@example.com',  'Eli Editor',    'en', 0, 'editor',  unixepoch() * 1000, unixepoch() * 1000),
	('seed-support', 'support.seed@example.com', 'Sam Support',   'es', 0, 'support', unixepoch() * 1000, unixepoch() * 1000),
	('seed-viewer',  'viewer.seed@example.com',  'Vic Viewer',    'hi', 0, 'viewer',  unixepoch() * 1000, unixepoch() * 1000),
	('seed-learner', 'learner.seed@example.com', 'Lee Learner',   'he', 1, NULL,      unixepoch() * 1000, unixepoch() * 1000);
