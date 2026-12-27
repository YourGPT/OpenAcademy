# YourGPT Academy: goals

**Build** an open-source (MIT) video academy with an AI tutor beside every lesson. It runs in the deployer's own Cloudflare account and deploys with one "Deploy to Cloudflare" button.

**Design (source of truth for the look):** https://claude.ai/code/artifact/c20b0429-2d95-41dc-8669-c4e3093923f4. It is a Design canvas with 40 screens. `project/canvas.json` names them. Before building a screen, read its `project/<Screen>.dc.html` with `read_file`.
- Fonts: Geist and Geist Mono. Instrument Serif for the Editorial template only.
- Colors: zinc neutrals (`#09090B`, `#71717A`, `#E4E4E7`).
- Scripts: Noto Sans Devanagari and Noto Sans Hebrew, with full right-to-left layout for עברית.

**Plan (source of truth for decisions):** https://claude.ai/artifact/PBNafL8A3VGt76NbehFPgr. Everything below was confirmed there on 2026-12-20. Don't reopen a decision without asking.

**Repo:** `yourgpt-academy/`. It has git (no commits yet), the LICENSE, the README and a `.gitignore`.

## Stack (confirmed)
- **Plan:** Workers Paid ($5 a month) is required. Say so in the README.
- **Code:** one npm package (no monorepo). Folders: `app/` (pages), `server/` (API), `db/`, `locales/`, `themes/`, `components/`, `certificates/`.
- **Worker:** one Worker. Hono serves `/api/*` and passes every other request to React Router v7 in framework mode, which renders pages on the server and then hydrates them. Cloudflare's own templates don't pair the two, so write the Worker entry yourself or use `react-router-hono-server`.
- **Build and UI:** Vite with `@cloudflare/vite-plugin`, Tailwind v4, shadcn/ui on Radix, and lucide icons.
- **Data:** D1 through Drizzle. Migrations run on deploy.
- **Storage:** R2 for videos, captions, audio, images and certificate files. KV for the theme, menus and cached public pages.
- **Background jobs:** a Cron Trigger every hour puts work on a Queue, and the same Worker processes it. Work: audience sends, exam reminders, caption sync and the daily analytics rollup. Retries go to a dead-letter queue.
- **Tests:** Vitest in the Workers runtime (`@cloudflare/vitest-pool-workers`). Playwright covers 5 flows: sign-in, playback, tutor, exam and verify.
- **CI:** GitHub Actions run lint (Biome), typecheck and tests on every pull request. Workers Builds deploys, so no Cloudflare token is stored in the repo.
- **Conventions:** copy `../yourgpt-mcp-cloudflare` (wrangler.jsonc, Hono, Biome) and `../yourgpt-app` (shadcn new-york, Radix, lucide).
- **Bindings:** D1, R2, KV, Queue (producer and consumer), the email-sending binding, and the cron schedule.
- **Variables:** `ADMIN_EMAIL`, `SITE_URL`, `EMAIL_FROM` and `R2_ACCOUNT_ID`, all required.
- **Secrets:** `SESSION_SECRET` is generated at deploy. `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` are required for uploads.
- **Optional secrets:** `SMTP_URL`, `YOURGPT_API_KEY`, `STREAM_API_TOKEN`, `TURNSTILE_SECRET`.

## Decisions by area (confirmed)
- **Video:**
  - Plays from R2. When `STREAM_API_TOKEN` is set, it plays from Stream instead.
  - Per-language audio on R2 is a muted video plus a synced `.m4a` file, re-synced on play, seek and stall.
- **Uploads:**
  - The admin's browser uploads straight to R2 through presigned URLs: multipart for large files, signed with `aws4fetch`. URLs expire after 15 minutes, are limited to one file path, and only go to roles that may upload.
  - The Deploy button can't create R2 API tokens. The setup wizard checks for the keys, explains how to create a token, and sets the bucket's CORS rule for `SITE_URL` itself.
  - Uploads stay off until the keys are set.
- **Languages:**
  - The language is in the URL path (`/es/...`) with hreflang links. The default language stays at the root.
  - Menus and buttons come from one JSON file per language in `locales/`, with plurals from `Intl`. No i18n library.
- **SEO:**
  - Public pages are server-rendered: home, course, lesson, `/verify/:id`, custom pages and "Before your call". Each has a title, description, canonical link, Open Graph image and JSON-LD (Course, VideoObject). Lesson transcripts are in the HTML.
  - `sitemap.xml` and `robots.txt` list public courses only. Link only and Hidden courses get `noindex`.
- **Sign-in:**
  - Our own email-code flow, with no auth library.
  - Sessions are a signed cookie plus a sessions table in D1, so they can be revoked at once.
  - Email goes through Cloudflare Email Sending, else `SMTP_URL`, else the code is written to the Worker's logs.
  - Rate limits per email and per IP, plus Turnstile when its secret is set.
- **Tutor:**
  - YourGPT only in v1, behind a small interface.
  - A script widget with its launcher hidden, opened in the side panel. Context goes through `$yourgptChatbot.set("session:data", …)`.
  - Captions sync to the chatbot on publish when `YOURGPT_API_KEY` is set.
  - **Blocker before M2:** the SDK docs don't cover docking the widget inside the page or hiding its launcher. Confirm a supported way with the YourGPT team.
- **Certificates:**
  - Rendered in the Worker: Satori, then resvg for the PNG, then pdf-lib for the PDF. One renderer serves the PDF, the social image and the verify page.
  - Credential IDs are random and stored in D1, and the lookup is the proof. Don't sign them with `SESSION_SECRET`, and change that line on the System screen.
- **Analytics:** events go in D1, rolled up daily, with raw events kept 90 days.
- **Code components:** a sandboxed iframe with a strict content policy.
- **Pages builder:** JSON sections per page and language in D1, cached in KV.
- **Extensions:** themes, components and certificate templates come from both repo folders and admin uploads.
- **Open source:**
  - MIT license. The repo goes public in the YourGPT GitHub organization once M1 works end to end.
  - Releases use semantic versions and a changelog, and the admin checks GitHub for a newer release.
  - Ship a sample video folder to download, plus seed data for local development.

## Design changes these decisions need
- **Setup and System screens:** add rows for the R2 keys (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`).
- **System screen:** `SESSION_SECRET` signs sessions only, not certificate IDs.
- **Background jobs:** Queues are not a Setup screen row. They are created by the Deploy button.

## Product rules (from the design, all kept)
1. **Home page:** 3 templates (Classic, Editorial, Studio), learning paths (Support, Sales, Operations), ⌘K search and a language switcher.
2. **Launch languages:** English, Español, हिन्दी and עברית, with full right-to-left layout for Hebrew. Nothing is machine-translated. Menus ship translated, and course text is translated by hand.
3. **Language fallback:** with no audio in a language, play the original audio with that language's captions. With neither, use English.
4. **Upload folder:** one `.mp4` is required. Captions for the original language are needed before publishing: the academy makes them from the video's sound if they're missing, and a video where nobody speaks can go without. Extra-language audio, chapter images, `poster.webp` and `storyboard.webp` are optional. CoAnimator exports work as they are.
5. **Course visibility:** Public, Link only or Hidden. **Video status:** Draft, In review or Published.
6. **Sign-in:**
   - A 6-digit code in the email subject. It's valid for 10 minutes and allows 3 tries, with a resend cooldown.
   - A popup first, `/sign-in` as the fallback, and a bottom sheet on phones.
   - The course-news opt-in starts unticked.
7. **My learning:** progress, certificates, data export and account deletion.
8. **Tutor:** gets the lesson, chapter, time and language. Its answers link to chapters, and "Talk to a person" hands off with the chat so far.
9. **Exam:** 15 questions drawn from a 24-question bank. 12 right (80%) passes. 3 tries, 24 hours apart. An exam is offered in a language only when every question is translated.
10. **Certificate:**
    - A PDF and a social image at 3508 × 2480, from 4 built-in templates or a custom design.
    - IDs look like `YGA-XXXX-XXXX`. The learner can fix their name for 7 days.
    - Share to LinkedIn, X and Facebook. A public `/verify/:id` page. Revocation.
11. **Roles:** Owner, Admin, Editor, Support and Viewer.
12. **Audiences:** rule-based lists, re-sent every hour to a webhook, n8n, Zapier or Make, or exported as CSV. Only opted-in learners can be emailed.
13. **Share links:** personal links and the "Before your call" page, through Calendly, Cal.com or Google Calendar.
14. **Code components:** HTML and CSS only, sandboxed. Scripts stay off unless the Owner turns them on.
15. **Updates:** sync the fork and Workers Builds redeploys. Data and settings survive.

## Milestones (each one deploys; v1.0 = M1 to M3, then M4 and M5 ship as 1.x)
- **M1 Foundation** (7 screens: Setup, Sign-in popup, Sign-in page, Phone sign-in, Account menu, Settings General, Settings System).
  - Builds: the scaffold, the Worker (Hono plus server-rendered pages), schema and migrations, all bindings, the Deploy button, the setup wizard (R2 key check and CORS included), email-code sign-in, and the admin shell with roles.
  - Done when a fresh fork deploys through the button, setup finishes, and the admin signs in with an emailed code. The repo goes public after this.
- **M2 Learning** (10 screens: Home Classic, Course page, Lesson player, My learning, Courses, Course editor, Upload, Upload review, Languages, Course tutor).
  - Done when an admin uploads a folder straight to R2 and a learner watches it in Español. The learner sees captions, resumes later and asks the tutor.
- **M3 Certification** (8 screens: Exam, Certificate, Verify, Certifications, Exam tab, Certificate design, Issued, Templates).
  - Done when a learner passes, downloads the PDF, shares the image and the verify page confirms it. A revoked ID shows as revoked. **This is v1.0.**
- **M4 Growth** (5 screens: Overview, Learners, Audiences, Share links, Before your call).
  - Done when an audience reaches an n8n webhook within the hour, through the queue with retries, and a share link opens the "Before your call" page.
- **M5 Customization** (10 screens: Appearance, Appearance editor, Editorial template, Studio template, Pages, Page builder, Section settings, Components, Component editor, Team).
  - Done when a non-developer rebrands the academy, builds a page in two languages and invites a teammate with a role.

**v1.0 is done when** a fresh fork deploys through the button and setup finishes. A learner can then sign in, watch a lesson in Español, ask the tutor, pass the exam and check the certificate at `/verify/:id`.
