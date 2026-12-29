# Changelog

This project uses [semantic versioning](https://semver.org). The admin's Settings › System page checks GitHub releases for a newer version.

## Unreleased: one-click updates

- **Settings › System › Update now** installs a signed release from the admin, without GitHub, and shows a restore point. Settings, secrets, videos, learners and variables changed in Cloudflare stay. Only the Owner can start it.
- It needs a new optional secret, `CLOUDFLARE_API_TOKEN`. The setup wizard and Settings › System say how to make it.
- An academy whose code was changed updates through GitHub, as before. An academy on 1.3 needs one last update that way to get the button.

## 1.3.1

- The home page says "Ask, and keep learning."

## 1.3.0: video delivery

- Settings › System › Video delivery: R2 (the default) or Cloudflare Stream. Stream needs `STREAM_API_TOKEN` and a "Check Stream", which finds the account and makes the key that signs playback tokens. The key is never exported.
- With Stream chosen, a queue job copies each published video from R2 to Stream: Stream fetches a signed link, and a check job follows the copy until it's ready (hourly as a backstop). The R2 copy stays. "Send existing videos to Stream" copies the rest, and failed copies again.
- A lesson plays from Stream (adaptive HLS with a signed token, under the same access rules as R2) when Stream is chosen and its copy is ready and matches the lesson's current video. Otherwise it plays from R2, and the player falls back to R2 at the same moment if HLS fails. Per-language audio, captions, chapters and progress are unchanged. Safari plays HLS natively; other browsers load hls.js only when needed.
- Deleting a lesson deletes its Stream copy, and replacing its folder deletes the old copy.
- Lessons get `stream_status`, `stream_error` and `stream_key` (migration `0007`).
- Copies never repeat: one job claims each lesson (`stream_claim`), Stream's UID is saved the moment Stream accepts the copy, and a retry of the same job carries on with that copy. Checks carry the copy's UID, so an old check can't touch a newer copy. Each copy records its Stream account, and copies in another account don't count (migration `0008`).
- The hourly job follows copies in progress, releases claims left by a job that died, and looks up a few ready copies on Stream: a copy deleted there goes back to R2 until it's sent again. A check that finds the copy gone does the same.
- The player: hls.js fetches no video until Play (Stream bills what it delivers); a refreshed page keeps the links the player started with, so playback doesn't restart; and if HLS fails, the MP4 picks up where it was (or at the saved place, if playback hadn't started).
- The SQL database download keeps the Stream settings without the private signing key. Successful empty answers from Stream (such as some DELETEs) count as success.
- Switching Stream accounts leaves the copies in the old account alone; only failed or outdated copies in the account in use are deleted. A check job that started before the switch saves only the playback host, and only for its own account, so it can't put back the old account or key. If the host is lost, the hourly job sets it again.
- A copy whose lesson got a new video while Stream was accepting it (replaced by a draft too) is deleted instead of kept. Stream's rate limits (429) and timeouts (408) are retried, not treated as refusals, and a retry after the owner switched accounts records the copy in the account it's really in.
- The player: "Start over" and other jumps before playback starts (to 0 too) beat the saved place, on hls.js, Safari's HLS and the MP4. A lesson whose video is replaced while the page is open gets a fresh player on the new video, while new links to the same video still don't restart it. Switching to the MP4 after an HLS error keeps playing even when the browser already shows the video as paused.
- README: how to turn Stream on, and what R2 and Stream cost.

### Adding a video

- **Add video** takes a single MP4 as well as a folder. The browser makes its cover and scrub pictures, and the academy makes captions from its sound with Workers AI (a new `AI` binding, on your own Cloudflare account). Folders work as before, and one without original captions gets them the same way.
- The review page has a caption editor: click a time to hear a line, fix its words, add or remove lines, or use a .vtt or .srt file. It works for published videos too, and learners get the change at once.
- The caption editor has its own play bar. A new line goes where the video is, also where another line is showing. Every line's start and end can be typed over.
- One language switch for the whole page, so the preview always plays the language you're working on, and says which one that is. The video stays in view while you scroll.
- A language's audio shows its file name and length, how far an upload is, and why one failed, with a button to try again.
- **Edit video**, in a video's menu, changes everything about it without uploading it again: add or remove a language, its audio and its captions; titles and descriptions in every language; the cover; chapters and their pictures. Audio can be an .m4a, or another audio file or dubbed .mp4 that the browser turns into one. Editing a published video never takes it offline.
- Replacing a video says which languages its new upload lacks, before they're deleted.
- Fixed: saving a video again cut the link between exam questions and its chapters.
- A video needs captions in its own language before it's saved as a lesson. A video where nobody speaks can go without, if you say so.
- **Do more with CoAnimator** on the review page lists what a video still lacks, and copies a prompt that has CoAnimator make a folder with chapters, translations and pictures.
- Folders can have a `lesson.json` with titles, a description and chapter times in every language. `/tools/check-video-folder.mjs` checks a folder before it's uploaded.
- The "ready for review" email waits until the captions are made.

### Setup and the course tutor

- The setup wizard's first step lists every variable and secret: what it's for, whether it's set, where to get it and where to put it. Values are never shown there.
- Picking a template in the wizard shows your own home page in it, with sample courses.
- The chatbot is connected with its **widget ID** instead of its widget code, in the wizard and in Course tutor, with your chatbot shown next to it. Chatbots that are already connected keep working.
- The chat opens inside the lesson page, in the tutor panel, instead of in a floating window. It stays in view beside the video as the page scrolls, keeps its place from lesson to lesson, and loads only for learners who are signed in.
- The chat fills the whole panel, under the chatbot's own title bar.
- A chat bubble on the pages without a video (home, courses, My learning, your own pages) opens the same chat, and the conversation goes on in the lesson. The tutor knows what the page says and where its links go, and helps the learner pick a course. A lesson it links to opens in the same tab. The exam and sign-in have no bubble.
- The chatbot reads what the learner has open instead of being trained on every video. It calls two YourGPT AI Copilot Actions that the page answers: `get_current_page` (in a lesson its chapters, transcript and where the learner is, elsewhere the page's text, and always the courses and lessons with links, certificates, the learner's progress, and the languages, even ones that only some lessons have) and `go_to_time`. Course tutor has the text for YourGPT: both actions, and the Agent Persona and Restrictions that make the chatbot a tutor.
- The chatbot knows which page, or which moment of a video, is open with every message, without calling anything: the widget asks the academy for it as the message is sent, and YourGPT adds it to the prompt. It isn't saved in the learner's YourGPT profile. Before, it was session data, which the widget sent only when a chat started.
- Removed: caption sync to the chatbot's knowledge, with `YOURGPT_API_KEY` and the project UID. Captions synced before stay in YourGPT until you delete them there.
- Removed: the academy's own suggested questions and "Talk to a person", with its email, notification and address. Both are set in YourGPT now, for the chatbot itself. Suggested questions saved before stay in the database, unused.
- Support still sees Course tutor, for what learners asked.
- Fixed: the README and Settings › System said to change variables in the Cloudflare dashboard, where the next deploy undoes it. They belong in `wrangler.jsonc`.

### Emails

- Settings › Emails (Owners and Admins, `emails.edit`): every email the academy sends, the event behind it, an on/off switch, how many went out, and the last 15 with their status. Sign-in codes, test codes and team invites can be edited but not switched off.
- A block editor for each email: drag blocks into order, write in each language, insert variables, see it live at desktop and phone width, send yourself a test, and reset to the default. Templates can't add scripts, unsafe links or email headers, and a template that would lock people out (no code, no invite link) can't be saved.
- New emails: welcome, course completed, exam passed, exam not passed, new video, inactivity reminder, folder ready for review, folder missing a file, and a weekly summary (off until you turn it on). Defaults are in English, Spanish, Hindi and Hebrew (right to left).
- **After updating, the new learner emails and folder notices are on.** Switch off the ones you don't want under Settings › Emails.
- Course news emails (new video, exam open again, inactivity) have an unsubscribe link that works without signing in, and one-click unsubscribe in the email app.
- Each event sends at most once, each email is retried on its own, and one failure doesn't stop the others.
- Fixed: the notification switches in Settings › General were saved but did nothing. They now control the matching emails.
- Fixed: team invites, handoffs and call notes were always in English, and the exam reminder's link ignored the academy's default language.
- The editor says when a text, subject or number of blocks is over the limit instead of cutting it, and keeps what's typed while a save is running.
- "Talk to a person" promises a reply by email only when the email went out. Team invites say when their email didn't.
- Invited learners get emails in the academy's default language until they first sign in, then in the language they signed in with.
- Settings › General saves only what was changed there, so an older tab can't undo a switch changed under Emails.
- Tables `email_templates` and `email_sends` (migration `0009`).

### API keys, management API and MCP

- Settings › API keys & MCP (Owners and Admins, `api.manage`): make a named key that is read-only or read and write, with an expiry; see who made it, when it was last used and when it expires; revoke it. The full key is shown once, and only its hash is stored.
- A key acts as the person who made it, with their current role and course limits. Removing someone from the team revokes their keys for good.
- A management API at `/api/v1`: courses, lessons, translations, exams, certificates, learners, invites, analytics, audiences, share links, pages, components, the appearance, general settings, and email switches and templates, with pagination, errors in words, and `openapi.json`.
- An MCP server at `/api/mcp` with the same operations as tools, for Claude and other AI apps. Read-only keys get only the tools that read.
- Pages with a key: create, edit, duplicate, publish, schedule, take offline and delete. Edits stay in the draft until they're published. Saved sections and code components, and email templates (edit, reset, send a test to yourself), follow the same roles as the admin.
- The appearance with a key: colors, font, header, footer, menus, custom CSS, templates, and theme files in and out. Changes are live at once. Logos and code for `<head>` stay in the admin.
- 120 requests a minute per key. Changes made with a key name it in Team activity.
- Keys can't manage keys, the team, ownership or deploy settings, and never see stored secrets. The SQL database download leaves keys out.
- Table `api_keys` and column `audit_log.api_key_id` (migration `0010`).

### Updates

- A new workflow, **Actions › Update academy** in your own repo, opens a pull request with the latest release. It needs one GitHub setting, once. See "Updating" in the README.
- Your IDs, names and values in `wrangler.jsonc` stay, and new settings are added. Your code changes stay too. Conflicts show both versions, and builds stop until they're fixed.
- The Deploy button leaves the workflow out of its copy. Settings › System and the README have a link that adds it.
- Workflow files are left for you to copy, because GitHub doesn't let an Action change them.
- Settings › System links to the workflow in your repo when the build knows its address, and gives the steps when it doesn't.
- README: how to go back after an update, and what restoring the database loses.

### Asset library

- Settings › Assets (Owners, Admins and Editors, `assets.edit`): every image, PDF and font in one place. Upload several at once or drop them on the page, search, preview, rename, copy the address, see where a file is used, replace it and delete it. Asked for in [#10](https://github.com/YourGPT/OpenAcademy/issues/10).
- Images already uploaded for pages are listed too, the first time the library is opened. Their addresses stay the same.
- Replacing a file changes it everywhere it's used, without publishing pages again. That takes a role that may change all of those places, so an Editor can't change an email or the site's font this way. A file that something uses can't be deleted.
- Image fields in pages, components and emails pick from the library or upload to it. Link fields can pick a file, and Custom HTML has a button that inserts a file's address. Links to files no longer get a language prefix.
- An image's description is kept with it, per language, and used wherever the image has none of its own. In a code component it's `{{ key.alt }}`.
- Your own fonts: upload one for headings and one for text under Appearance › Fonts. They load on every learner page and in code components.
- Images (PNG, JPEG, WebP, GIF, SVG, ICO) and fonts (WOFF2, WOFF, TTF, OTF) can be 4 MB, PDFs 20 MB. The type is read from the file itself, not from its name.
- An SVG opened on its own can't run scripts or reach the academy's site, also when the browser shows its own copy.
- `list_assets`, `upload_asset` and `delete_asset` in the API and MCP. A file can be sent as SVG code or Base64, or copied from a public https address. `update_appearance` takes `headingFont` and `bodyFont`.
- Table `assets` (migration `0012`).

### Course covers

- A course can have its own cover: upload, replace or remove it on the course's Details tab. It shows on the course's card, on My learning, at the top of the course page, and as the picture of links shared to the course. Without one, cards show the first video's cover as before ([#27](https://github.com/YourGPT/OpenAcademy/issues/27)).
- WebP, PNG or JPG. The browser makes a large picture smaller before it's sent, and it needs no R2 API token.
- `update_course` in the API and MCP takes `coverUrl`: a public https address to copy the picture from, or a file in the asset library. `get_course` and `list_courses` return it.
- The old file is deleted when a cover is replaced or removed, or its course is deleted.

### Fixes from the hands-on test

- "Invited people only" now lets in only people invited under Learners, guests with a booked call, and the team. Before, anyone who signed in could watch. **After updating, everyone else is asked to get an invite if this setting is on.** People already invited or booked keep their access (column `users.invited_at`, migration `0011`).
- When a video asks for sign-in or an invite, its transcript and chapter pictures are held back too.
- The page builder saves an edit made just before you leave, and asks if it can't. The component editors ask before dropping unsaved changes.
- The list of unfinished sections includes every section with nothing in it, and code components with an empty required field. A section with nothing in it no longer leaves a blank band on the live page.
- Exam questions: saving keeps the text typed in every language tab, and "No lesson" clears the rewatch link, in the admin and the API.
- Share links and scheduled pages refuse dates that don't exist, and share links refuse languages the academy doesn't offer.
- What a guest asks their host to cover is shown under Learners, even when its email is switched off or fails.

### Fixes from the retest

- A failed exam shows its result (score, questions missed, tries left) with "Try again" when there's no wait between tries. Before, it went straight back to the start form.
- Reviewing a folder: the browser finds each chapter's image in the video, and sets the order and start times from it. A chapter starts where the captions say its title, else at the biggest change of picture. If any image has no clear match, the times stay evenly spaced and are marked as estimates. Chapters kept from a replaced video, and the admin's own edits, are left alone.
- "Delete course" is always on a course's Details tab. With videos in the course it's off, and says to delete them first.
- A hidden course shows "Hidden" instead of "Published", in the list and on its page, and the Published filter leaves it out.
- Web addresses in course and video descriptions are links.
- Hebrew names line up with the other languages on Languages and Review.
- `/favicon.ico` serves the academy's favicon, or a default one, instead of a 404.

### Fixes from the second round of GitHub issues

- An exam can't be started or submitted more often than its tries allow, also when several requests arrive at once. Each learner has one open attempt per exam (migration `0013`, which also removes older duplicates that were never submitted) ([#29](https://github.com/YourGPT/OpenAcademy/issues/29)).
- README: turn on R2 before you deploy ([#30](https://github.com/YourGPT/OpenAcademy/issues/30)).
- **The hourly job now deletes uploads that were never published, with their files**: 7 days after their last change if they never finished, 30 days if they wait for review. It also clears what's left of replaced and deleted videos, which no longer show under Recent uploads. An upload whose files a video plays is never deleted ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- An uploaded file can be at most 30 GB, and a folder 40 GB ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- Saving the appearance with something that isn't a theme is refused, instead of putting the default theme on the site ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- The rules of a live exam can't ask for more questions than its bank has, which hid the exam from learners. The admin says so when a live exam is already hidden ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- A chapter can't start at or after the end of its video ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- Names are saved without control and invisible characters, so a certificate and its verify page always show the same name ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- "Download my data" also has exam attempts with scores, booked calls, activity and emails ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- Unknown addresses under `/api/` answer with a JSON 404 ([#31](https://github.com/YourGPT/OpenAcademy/issues/31)).
- Signing in again within a minute sends a new code when the last one was used. While you do have to wait, the page says so instead of saying a code was sent ([#32](https://github.com/YourGPT/OpenAcademy/issues/32)).
- A course whose title has no letters from a to z gets the address `course`, not `video`. The course's Details tab has an **Address** field, and old links open the new address ([#32](https://github.com/YourGPT/OpenAcademy/issues/32)).
- A video that was uploaded but never published is listed on its course, with **Continue** and **Delete**, and leaving its review page asks first ([#32](https://github.com/YourGPT/OpenAcademy/issues/32)).

### Fixes to Appearance and Pages

- A renamed or deleted page is gone from its old address within about a minute, in every language. Before, a cached copy stayed public for up to a day.
- A live page's new address waits for Publish. Then the old address redirects to the new one, and header and footer links to the page are updated. Deleting a page lists the menu links to it and can remove them.
- Publishing says which languages still show the default language's text, and first asks about starter text, videos, images and embeds nobody picked, and buttons without a link. Sections with nothing picked no longer leave a gap on the live page.
- The menu picker shows course titles, and adds them in each language.
- On Hebrew pages, text that falls back to English keeps its punctuation in place. In the editors, boxes for Hebrew text are right-to-left.
- Pages can't take a two-letter address (it could become a language's), share links can't take `/unsubscribe`, and a duplicated page skips addresses that share links use.
- The Pages list shows the day and time a page goes live, in your time zone, and its legend explains every language chip.
- The default footer's "Certificates" link opens My learning, where learners find their own, instead of the page that checks one. Footers already saved in Appearance keep their link: change it there.

### Fixes from GitHub issues

- The admin's tabs open faster. Each one now reads the database in one go, where Overview made 16 trips in a row and Certification up to 32 with 13 courses, and more courses no longer add trips. The Overview also skips the storage checks it never showed. README: how to run the Worker near its database ([#12](https://github.com/YourGPT/OpenAcademy/issues/12)).
- Opening an admin tab marks it at once and shows placeholders until it's ready, in Settings too ([#14](https://github.com/YourGPT/OpenAcademy/issues/14)).
- Sign-in codes: a request that's refused no longer uses up the hourly limit, and codes that no email sender could deliver are counted apart (20 an hour), so an admin who's still setting up email isn't locked out. The sign-in and setup pages say when to try again, and say so when the email wasn't sent instead of "Check your email" ([#9](https://github.com/YourGPT/OpenAcademy/issues/9)).
- API keys can be renamed. A long name wraps, so Revoke is always in reach, on phones too, and stays inside the dialogs. The list says why a full key can't be shown again ([#11](https://github.com/YourGPT/OpenAcademy/issues/11)).
- Only the Owner can change the code for `<head>`, in the editor and in an imported theme file. When an Admin saves or imports, the code that's there stays, and the import window says when a file has such code. Custom CSS, from Appearance or a key, can only ever be CSS ([#22](https://github.com/YourGPT/OpenAcademy/issues/22)).
- Editors limited to some courses see only the learners and certificates of those courses, and of each learner only what's about them: progress, exams, tutor questions and booked calls. Their numbers in Overview and Certification count only their courses, "Recent uploads" lists only those, and they can invite people only to them. The API and MCP follow the same rules ([#23](https://github.com/YourGPT/OpenAcademy/issues/23)).
- Watch progress counts no more than could have played since the last save, at up to 2x speed, and only for lessons the learner can open. What isn't counted yet, or couldn't be saved, is sent again, so a slow connection loses nothing. A short lesson watched to the end stays completed. A lesson without a length keeps the learner's place but isn't marked as watched ([#24](https://github.com/YourGPT/OpenAcademy/issues/24)).
- A file sent to R2 has to have the type it was announced with. Files are served as the type their name says, and course media opened on its own or in an embed can't act as a page of the academy. This covers files uploaded before too ([#25](https://github.com/YourGPT/OpenAcademy/issues/25)).
- A course that has issued certificates can't be deleted, in the admin, the API and MCP: the certificates and their public pages would go with it. Hide the course instead ([#20](https://github.com/YourGPT/OpenAcademy/issues/20)).
- The list of issued certificates has pages and a total, and its CSV has every certificate. Both stopped at 500 ([#21](https://github.com/YourGPT/OpenAcademy/issues/21)).
- Language addresses and the way back after signing in always stay on the academy's own site ([#19](https://github.com/YourGPT/OpenAcademy/issues/19)).

### Fixes from the code review

- A tab that still has a replaced or deleted video open can't save it any more. It used to put the lesson back on files that were gone, and delete the new video's too. The page says what happened, and an old link opens the video the lesson has now.
- Uploads can take longer than 15 minutes: each file, and each part of a large one, gets a new link when it needs one. One that doesn't arrive is sent again, up to five times, so a short break in the connection doesn't end the upload.
- When Email Sending's daily limit is reached, the emails that are left wait and go out once the limit allows more, instead of failing for good. The hourly job now sends up to 1,000 waiting emails at a time.
- Cloudflare's build no longer stops at `package-lock.json` after an update, or after `npm install` with npm 11. An unused package is gone, and `package.json` names the npm version to build with.

## 1.2.1 (unreleased): fixes from the UI test pass

- Switching language from the account menu after signing in on the home page went to `/es/_` and an error page. Data requests for `/` and other paths ending in a slash (`/_.data`) are now read correctly, and the switch uses the address bar.
- Editors limited to some courses can no longer change the academy-wide course tutor (widget code, project, caption sync, handoff address). On Course tutor they see only their courses' videos and questions, and can write suggested questions only for those videos.
- "Talk to a person" marks the question the learner just asked as handed off, instead of counting it a second time. Handoffs also keep the chapter and language.
- The course editor's Learners tab lists who started the course, how far they got, the language they watch in, and whether they passed or got the certificate.
- The Classic home page shows the learner's next lesson (in any course they've watched, link-only ones included) with "Continue" and their progress, or the first lesson for visitors, with a glimpse of the tutor. Classic course cards have the design's top band, with the first lesson's poster when there is one.
- Layout: the Classic header no longer wraps or cuts off the academy's name at 1024px (the menu moves into the burger below 1024px and search shrinks to an icon below 1280px); the lesson tutor sits beside the video at laptop widths, and its question box grows instead of cutting off the text; the certificate page fits on phones; the Learners table fits at 1024px.
- Studio and dark templates: text and buttons over video posters stay white (dark templates had turned them dark).
- Page builder: a section saved as a component stays in the preview. Saving a component says how many live pages it updates, and which pages use it only in unpublished changes.
- Signing in from an invite with a different email explains that the invite is for another address, and offers to sign out and use it. The 403 page says who you're signed in as and offers to sign out. Error pages have a title.
- The video player: Space and K play and pause, the arrows skip 5 seconds and M mutes, on the player and anywhere on the page when nothing else has focus. Focus stays on the player after the big play button, and pausing while the audio track buffers now pauses.
- Course details: an empty title is marked on the field, and a refused save changes nothing. Save errors are in words, not codes.
- No more hydration error on Course tutor; dates there and on Settings › System are formatted the same on the server and in the browser. Leftover "arrives in milestone" text removed from Settings › General.
- Deleting an account also removes the learner's tutor questions, events, sign-in codes, pending team invites and rate-limit counters, and the certificate PDF and images in R2. The audit log keeps its entries, with the email masked.
- Publishing a folder again (a retry or a double click) updates its lesson instead of making a second one that shares its files. A unique index on `lessons.upload_id` (migration `0006`) stops two at once, and deleting a lesson keeps files another lesson still uses.
- Large academies: queries no longer list more IDs than D1's 100-value limit. Before, the catalog, Languages, course pages, exam banks, the data export and certification failed once there were about 100 lessons, chapters or questions. Lists now go in slices of 90 (`server/lib/chunks.ts`) or are joined on the course.
- Exam answers and flags are saved in place in the database, so two answers saved at once both stay.
- A video counts as watched only when 90% of it has played. Seeking to the end no longer counts, so it no longer unlocks the exam.
- Editors limited to some courses can't publish a folder into another course, or change which languages the academy offers and its missing-language rule. The Languages page shows them only their courses' titles.
- A page's video section follows the lesson page's rules: when "Who can watch" asks for sign-in, signed-out visitors get the poster and a link to the lesson; videos from hidden courses aren't shown.
- Text typed into a form before the page finishes loading is kept. Browser tests wait for the page to hydrate (`data-hydrated` on `<html>`) through one helper, `e2e/helpers.ts`.

## 1.2.0 (unreleased): M5 Customization

- Templates: Classic, Editorial and Studio, plus templates from the repo's `themes/` folder. Switching keeps the logo, menus, pages and translations.
- The Appearance editor: site name, tagline, logo, dark logo and favicon; five color themes in light, warm, dark or automatic mode; corners; Geist, Inter or serif headings; header layout and parts (announcement bar, search, language switcher, sign-in, a button); footer layout, columns, social links and the "Powered by YourGPT" badge; the home page's sections; the header menu; custom CSS and `<head>` code. Texts per language, a live preview of the real site at three widths, Discard and Publish. Theme files to export and import. The published theme is cached in KV.
- Pages: a page builder with 16 section types and your components, text per language with the default language filling gaps, styles (background, width, spacing, alignment), who sees each section (desktop, phones, signed-in learners), autosave, publish now or at a set time, duplicate and delete. Pages live at `/<address>` and `/<language>/<address>`, in the sitemap. The home page, All courses (new, at `/courses`) and Before your call take sections around their own content.
- Components: sections saved as shared components, and code components (HTML, CSS and fields) in a sandboxed iframe with a strict content policy; scripts only when the Owner allows them. Changing one updates every published page that uses it. Two examples ship in `components/`.
- Team members: invites by email with a role, editors limited to some courses (checked by the API), role changes, removal, moving ownership, the permissions grid and team activity.
- Learner pages get a footer, and the header follows the theme (with a menu on phones).

## 1.1.0 (unreleased): M4 Growth

- Events in D1 (signed up, course started, video halfway and completed, course completed, exam passed, certificate shared, tutor question, call booked, link opened), kept 90 days and rolled up daily.
- Overview: active learners, videos watched, course completion and tutor questions for 7, 30 or 90 days, videos per day, learners by language, what people who booked a call did, the top tutor questions, and what needs attention.
- Learners: search, filters by where they came from and language, progress, questions and last active, a side panel with their courses, certificate, questions and booked call, CSV export, and invites by email.
- Audiences: rule-based lists with a live count, sent every hour through the job queue to a webhook, n8n, Zapier or Make, signed with HMAC-SHA256, with who joined and who left, retried by the queue on failure. Starter audiences, "Send now", CSV export, and learner events sent on to a webhook every hour.
- Share links at the site root (`/webinar-dec`), opening "Before your call" or a course in a set language or the visitor's own, with an email gate, an expiry and visit counts.
- "Before your call": the primer videos, what the call covers and the tutor; with Calendly or Cal.com connected, a personal link per booking with the meeting, add to calendar, reschedule, cancel, and a form for the host, tracking what they watch without sign-in.

## 1.0.0 (unreleased): M3 Certification

- Course exams: a multiple-choice bank per course, 15 questions drawn per attempt (unseen first), 12 right to pass, 3 tries 24 hours apart, answers saved as you go, A–D keys, flags and a question map. Offered in a language only when every question has it, and unlocked when every lesson is watched to 90%.
- After the exam: the score, the questions missed with the right answer and a link to rewatch the chapter, and a reminder email when the next try opens.
- Certificates with random `YGA-XXXX-XXXX` IDs stored in D1. One renderer in the Worker (Satori, resvg, pdf-lib) makes the A4 PDF, the 3508 × 2480 image for posts and the verify page's preview, with Devanagari and Hebrew shaped properly.
- The learner's certificate page: fix the name for 7 days, add to LinkedIn profile, share on LinkedIn, X or Facebook, copy the link, download the PDF and the image.
- The public `/verify/:id` page (valid, expired, revoked, unknown), with JSON-LD and a social preview image.
- Admin › Certification: totals, exams by course, recently certified; per course the exam rules, the question bank with CSV import and export per language and a question editor; the certificate designer (Classic, Modern, Badge, Minimal or your own artwork with draggable fields, colors, fonts, layout, what to show, text per language, signatures, expiry) with a live preview and a sample PDF; and the issued list with search, CSV export, revoke and restore.
- Templates in code in `certificates/`, and a Templates page that shows them all.

## 0.2.0 (unreleased): M2 Learning

- Folder uploads from the admin's browser straight to R2 through presigned URLs (multipart for large files, 15-minute links for one file each). In local development without an R2 token, files go through the Worker.
- The folder is checked in the browser and on the server, then reviewed: title, course, position, languages found, chapters with thumbnails, start times and titles per language.
- Courses, the course editor (videos, order, status, language coverage, visibility, newest first, learning path) and Languages (which languages learners can choose, the default, the missing-language rule, hand translation of titles).
- The Classic home page with learning paths and ⌘K search, the course page and the lesson player: chapters, a storyboard when scrubbing, per-language audio kept in sync with the video, captions, a transcript from the VTT, and resume.
- My learning: continue watching, completed courses, course news, data export and account deletion.
- The course tutor panel: suggested questions, the lesson's context sent to the YourGPT widget, "Talk to a person" by email, and caption sync to the chatbot's knowledge.
- Signed media links with range requests, and public courses in the sitemap.

## 0.1.0 (unreleased): M1 Foundation

- One Worker: Hono serves `/api/*`, React Router renders every page on the server.
- D1 schema for every goal area, with migrations applied by `npm run deploy`.
- Bindings for D1, R2, KV, the job queue and its dead-letter queue, Email Sending and an hourly cron.
- The Deploy to Cloudflare button, with `SESSION_SECRET` made at deploy.
- The first-run setup wizard, including the R2 key check and the bucket's CORS rule.
- Email-code sign-in: a popup, the `/sign-in` page and a bottom sheet on phones. Codes go through Email Sending, else `SMTP_URL`, else the Worker's logs. Rate limits per email and IP, and Turnstile when configured.
- The account menu, with language and course-news settings.
- The admin shell with five roles, Settings › General and Settings › System.
- Menus and buttons in English, Español, हिन्दी and עברית, with right-to-left layout for Hebrew.
