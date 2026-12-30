# YourGPT Academy

An open-source video academy with an AI tutor beside every lesson. It runs entirely on your own Cloudflare account (Workers, D1, R2, KV, Queues) and deploys with one button.

- Short video lessons with per-language audio, captions, chapters and transcripts
- An AI tutor powered by your YourGPT chatbot, aware of the lesson, chapter and moment
- Passwordless email-code sign-in, progress tracking and shareable, verifiable certificates
- An admin for courses, languages, learners, certification, audiences, pages and themes

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YourGPT/OpenAcademy)

> **Status:** version 1.3. All five milestones are built: setup, email-code sign-in, the admin with roles, video and folder uploads straight to R2, the lesson player with per-language audio and captions, the course tutor, exams and certificates (M1–M3, v1.0); reports, learners, audiences sent to your tools every hour, share links and the "Before your call" page (M4); and templates, the Appearance editor, a page builder in every language, components and team invites (M5). The plan is in [GOALS.md](GOALS.md).

**Contents:** [What you need](#what-you-need) · [Deploy](#deploy) · [Good to know](#good-to-know) · [Updating](#updating) · [Adding a video](#adding-a-video) · [Video delivery](#video-delivery-r2-or-cloudflare-stream) · [Course tutor](#the-course-tutor) · [Exams and certificates](#exams-and-certificates) · [Audiences and share links](#audiences-events-and-share-links) · [Appearance and pages](#appearance-pages-and-components) · [Emails](#emails) · [API and MCP](#api-and-mcp) · [Roles](#roles) · [Local development](#local-development)

## What you need

Have all of these ready **before** you click Deploy. The deploy fails, or the academy can't be used, without the required ones.

| You need                         | Required?                 | Why                                                                                     | Without it                                                                       |
| -------------------------------- | ------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A **Cloudflare account**         | **Required**              | Everything runs in it. The Free plan deploys and runs the academy                      | —                                                                                 |
| The **Workers Paid** plan ($5/mo) | Recommended              | Lifts the Free plan's limits: 10 ms CPU per request, and Email Sending to anyone        | On Free, send email with SMTP, and heavy requests such as certificate images may be cut off |
| **R2** turned on in the account  | **Required**              | Stores every file: videos, captions, pictures and certificates                         | The deploy stops with "Please enable R2 through the Cloudflare Dashboard"         |
| A **domain for email**           | **Required**              | Sign-in codes are sent from an address on your own domain                               | Codes only go to the Worker's logs, so learners and your team can't sign in       |
| A **GitHub account**             | **Required**              | The button copies this repo into it, and Cloudflare redeploys when that copy changes    | You can't use the Deploy button                                                   |
| An **R2 API token**              | Required to add videos    | Videos upload from the browser straight to R2                                           | The academy runs, but uploads stay off ([Turn on uploads](#turn-on-uploads))      |
| **Turnstile** keys               | Recommended before launch | Stops bots on the public sign-in form                                                   | Bots can request codes and use up your daily email sending                        |
| Your own **web domain**          | Recommended               | A real address for learners and certificates                                            | The academy works on its `*.workers.dev` address                                  |

### R2

R2 is a separate subscription. It needs a payment method even though it [has a free tier](https://developers.cloudflare.com/r2/pricing/), where a small academy usually stays. Turn it on once per account: in the Cloudflare dashboard, open **Storage & databases › R2 › Overview** and complete the checkout. Do this before you deploy.

### The email domain

`EMAIL_FROM` is the sender of every email, such as `academy@yourschool.com`. Pick one of:

- **Cloudflare Email Sending** (the default). It needs Workers Paid: on Free it reaches only addresses you've verified in your account, not learners. `EMAIL_FROM` must be on a domain you own that uses Cloudflare DNS and is [onboarded to Email Sending](https://developers.cloudflare.com/email-service/). A Gmail, Outlook or `*.workers.dev` address doesn't work here. Nothing else to set: the Worker's `EMAIL` binding sends through it.
- **Any SMTP provider** (Resend, Postmark, SES, Brevo…). Verify your domain with that provider, then add the secret `SMTP_URL`. See [Email](#email). Gmail's SMTP with an app password also works for trying things out, from your Gmail address, but its daily sending limit is low.

Until one of them works, codes are written to the Worker's logs. That's enough for you to finish setup, but learners and team members can't sign in.

## Deploy

1. Check that R2 is turned on (see [R2](#r2)), then click **Deploy to Cloudflare** above.
2. Fill in the variables it asks for:

    | Variable             | What to enter                                                                   |
    | -------------------- | ------------------------------------------------------------------------------- |
    | `ADMIN_EMAIL`        | Your email. It becomes the Owner, and only this address can finish setup.       |
    | `SITE_URL`           | Your academy's address. Use the `*.workers.dev` address until you add a domain. |
    | `EMAIL_FROM`         | The sender for sign-in codes, on your own domain (see [The email domain](#the-email-domain)). |
    | `R2_ACCOUNT_ID`      | Optional now. Your Cloudflare account ID, for uploads (see below).              |
    | `TURNSTILE_SITE_KEY` | Optional. Turnstile's public key, to stop bots on the sign-in form.             |

3. The button creates everything in your account: the Worker, a D1 database, an R2 bucket, a KV namespace, a job queue and its dead-letter queue, and an hourly cron. Its deploy step runs `npm run deploy`, which applies the database migrations, deploys the Worker and makes `SESSION_SECRET` for you.
4. Open your academy. The setup wizard checks the deploy, emails a code to `ADMIN_EMAIL`, then asks for the academy's name, template (with a live preview of each), languages and your YourGPT chatbot's widget ID.

If the code doesn't arrive, open **Workers & Pages › yourgpt-academy › Logs** in the Cloudflare dashboard. While no email sender works, the code is written there.

### If the admin feels slow

The database is in one region, and every page waits for it at least once. If you're far from it, turn on Cloudflare's [Smart Placement](https://developers.cloudflare.com/workers/configuration/placement/), which runs the Worker near the database when that's faster. Add this to `wrangler.jsonc` and deploy:

```jsonc
"placement": { "mode": "smart" }
```

Cloudflare measures real traffic first, so it can take about 15 minutes to have an effect, and it only picks places your Worker has already had visitors from.

### Turn on uploads

Admins upload videos from their browser straight to R2, through links that work for 15 minutes. A longer upload gets new links as it goes, and a part that doesn't arrive is sent again. The Deploy button can't create the R2 API token this needs, so add it yourself:

1. In the Cloudflare dashboard, open **R2 › Overview**, choose **Manage** next to **API Tokens**, then **Create Account API token**. Choose **Admin Read & Write** so the academy can set the bucket's CORS rule for `SITE_URL` itself. (With **Object Read & Write** on the bucket only, the admin shows the CORS rule for you to paste into the bucket's settings.)
2. Set `R2_ACCOUNT_ID` (a variable), and `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (secrets). [Where to set them](#all-variables-and-secrets) is different for the two.
3. In the admin, open **Settings › System** and choose **Check keys and set CORS**.

Uploads stay off until then.

### Email

Codes are sent through the first of these that works:

1. **Cloudflare Email Sending**, through the `EMAIL` binding. `EMAIL_FROM` must be on a domain you've onboarded (see [The email domain](#the-email-domain)).
2. **`SMTP_URL`**, a secret such as `smtps://user:password@smtp.example.com:465` (TLS) or `smtp://user:password@smtp.example.com:587` (STARTTLS).
3. **The Worker's logs**, when neither can send. The sign-in and setup pages then say that no email went out.

Each address can get 6 codes an hour, and up to 20 more when no sender works. A request that's refused doesn't count, and the page says when to try again.

**Settings › System › Send a test code to me** shows which one worked. What the academy sends, and when, is under [Emails](#emails).

### All variables and secrets

- **Variables** go under `vars` in `wrangler.jsonc`, in your copy of the repo. Commit the change and Cloudflare deploys it. A variable changed in the Cloudflare dashboard goes back to the file's value on the next deploy.
- **Secrets** go in your Worker's **Settings › Variables and Secrets** in the Cloudflare dashboard, with the type **Secret**. Deploys keep them.

The setup wizard's first step lists every one of them, says which are set, and where to get each value.

| Name                                       | Kind             | Needed       | Used for                                               |
| ------------------------------------------ | ---------------- | ------------ | ------------------------------------------------------ |
| `ADMIN_EMAIL`                              | Variable         | Required     | The first admin (Owner)                                |
| `SITE_URL`                                 | Variable         | Required     | Links in emails, the CORS rule for uploads             |
| `EMAIL_FROM`                               | Variable         | Required     | The sender of every email                              |
| `R2_ACCOUNT_ID`                            | Variable         | For uploads  | Presigned uploads to R2                                |
| `SESSION_SECRET`                           | Secret           | Made for you | Signs session cookies. Changing it signs everyone out. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Secrets          | For uploads  | An R2 API token                                        |
| `SMTP_URL`                                 | Secret           | Optional     | Any email provider                                     |
| `STREAM_API_TOKEN`                         | Secret           | Optional     | Lets lessons play from Cloudflare Stream (see below)   |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`   | Variable, secret | Optional     | A bot check on the sign-in form                        |

## Good to know

Things that surprise people after the first deploy:

| Thing                                         | What to know                                                                                                                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup works, but nobody else can sign in      | No email sender works yet. Codes only go to the Worker's logs. Set up [the email domain](#the-email-domain), then use **Settings › System › Send a test code to me**. |
| "Uploads are off until the R2 API token is set" | The Deploy button can't make the R2 API token. Add it as in [Turn on uploads](#turn-on-uploads).                                                  |
| A variable you changed in the dashboard reset | Each deploy puts back the `vars` from `wrangler.jsonc`. Change variables in that file. Secrets are kept.                                            |
| Everyone was signed out                       | `SESSION_SECRET` changed. Leave it as it is.                                                                                                        |
| Bots on the sign-in form                      | Each code is an email, and Email Sending has a daily limit. Turn on Turnstile before you share the academy.                                         |
| No **Update academy** in Actions              | Copies made by the Deploy button don't have the workflow. Add it once, as in [Updating](#updating).                                                |
| Menus in your language                        | Menus and buttons come in English, Spanish, Hindi and Hebrew. Your pages, courses and emails can be written in each language you turn on.          |
| On the Free plan                              | It deploys, but the Worker (about 3.0 MB gzipped) is close to Free's 3 MB size limit, and each request gets 10 ms of CPU. Learners get codes only through SMTP. |
| A course won't delete                         | It has issued certificates. Hide it instead, and the certificates stay valid.                                                                       |
| The admin feels slow                          | The database is in one region. See [If the admin feels slow](#if-the-admin-feels-slow).                                                             |

## Updating

**Settings › System** says when a newer release is out. You update from your own copy of the repo on GitHub, and your settings, videos and learners stay.

**Once, before your first update:**

1. Look for `.github/workflows/update-academy.yml` in your repo. Copies made by the Deploy button don't have it, because Cloudflare can't add workflow files. If it's missing, open this README **in your own repo**, follow [this link to add it](../../new/main?filename=.github%2Fworkflows%2Fupdate-academy.yml&value=%23+Opens+a+pull+request+with+the+latest+YourGPT+Academy+release.+Run+it+from+the+Actions+tab.%0A%23+The+steps+are+under+%22Updating%22+in+README.md.%0Aname%3A+Update+academy%0A%0Aon%3A%0A++++workflow_dispatch%3A%0A%0Apermissions%3A%0A++++contents%3A+write+%23+push+the+update%27s+branch%0A++++pull-requests%3A+write+%23+open+the+pull+request%0A%0Aconcurrency%3A+update-academy%0A%0Ajobs%3A%0A++++update%3A%0A++++++++%23+Our+own+repo+is+where+releases+come+from.%0A++++++++if%3A+github.repository+%21%3D+%27YourGPT%2FOpenAcademy%27%0A++++++++runs-on%3A+ubuntu-latest%0A++++++++timeout-minutes%3A+15%0A++++++++steps%3A%0A++++++++++++-+uses%3A+actions%2Fcheckout%40v7%0A++++++++++++++with%3A%0A++++++++++++++++++ref%3A+%24%7B%7B+github.event.repository.default_branch+%7D%7D%0A++++++++++++++++++persist-credentials%3A+false%0A++++++++++++%23+The+script+needs+only+Node+and+Git%2C+which+the+runner+has.+Nothing+is+installed.%0A++++++++++++-+run%3A+node+scripts%2Fupdate-academy.mjs+--pr%0A++++++++++++++env%3A%0A++++++++++++++++++GH_TOKEN%3A+%24%7B%7B+github.token+%7D%7D%0A++++++++++++++++++BASE_BRANCH%3A+%24%7B%7B+github.event.repository.default_branch+%7D%7D%0A), and choose **Commit changes**. Or make a file with that name yourself, and paste in [`scripts/update-academy.yml`](scripts/update-academy.yml).
2. In your repo on GitHub, open **Settings › Actions › General**. Under **Workflow permissions**, turn on **Allow GitHub Actions to create and approve pull requests**, and save. In an organization, an owner may have to allow it there first. If your copy is a fork, also open the **Actions** tab and turn workflows on.

**Each update:**

1. In your repo, open **Actions › Update academy** and choose **Run workflow**. It opens a pull request with everything that changed between your version and the latest release, or says you're up to date.
2. Read the pull request. It lists new settings, database changes and anything to do by hand. The tests run after you choose **Approve workflows to run**.
3. Merge it. Cloudflare builds and deploys it, and `npm run deploy` applies new database migrations first.

What the update does with your copy:

- **`wrangler.jsonc`**: your IDs, names and values stay, and new settings are added. A default that the code depends on, such as `compatibility_date`, is updated only if you never changed it.
- **Your own code changes** stay. Where you and the release changed the same lines, the pull request is marked as having conflicts, and the file shows both versions. Builds and deploys stop until you fix them and delete `UPDATE-CONFLICTS.md`, so your live academy isn't affected.
- **Files in `.github/workflows`** are never changed, because GitHub doesn't let an Action do that. The pull request lists the ones to copy yourself.

**Dashboard variables:** each deploy replaces the variables set in the Cloudflare dashboard with the ones under `vars` in `wrangler.jsonc`. If you changed one there, such as `SITE_URL` or `R2_ACCOUNT_ID`, put the same value in `wrangler.jsonc` before you merge. Secrets aren't affected.

If your repo isn't on GitHub, run `node scripts/update-academy.mjs` in a clone of it. It makes a local branch with the same update, for you to push and merge.

### Going back

Migrations run before the new version goes live, and going back to older code doesn't undo them. Before you merge an update that changes the database, save a restore point. `YOUR_DATABASE` is the `database_name` in your `wrangler.jsonc`:

```bash
npx wrangler d1 time-travel info YOUR_DATABASE
```

It prints a bookmark. If something goes wrong after the update:

1. In the Cloudflare dashboard, open your Worker's **Deployments** and roll back to the version before. Revert the pull request on GitHub too, or the next build deploys it again. Often this is enough.
2. If the older version doesn't work with the changed database, restore the database as well:

    ```bash
    npx wrangler d1 time-travel restore YOUR_DATABASE --bookmark=BOOKMARK
    ```

**Restoring replaces the whole database.** Everything saved after that point is lost: new learners, progress, exam results, certificates and settings. Files in R2 aren't restored. The command prints another bookmark that undoes the restore. [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) goes back 30 days on Workers Paid.

### Publishing a release

For maintainers. The update compares two release tags, so each release needs a tag that matches `version` in `package.json`, such as `v1.4.0`. Change `version` only in the commit you release, and tag it right away: a copy made in between calls itself up to date until the release after it. The update works out which commit of `main` such a copy came from, and stops if the copy looks older than its version. When you change the update workflow, change `scripts/update-academy.yml` and the link under "Updating" too. A test checks both.

## Adding a video

In the admin: **Courses › New course**, then **Add video**. Drop an MP4 or a complete folder, check the captions and chapters, and **Publish**.

**An MP4 is enough.** The academy makes a cover and scrub pictures in your browser, and captions from the video's sound with Cloudflare's Workers AI. Expect a few wrong words in a hundred in English, mostly names, and more in other languages: correct them on the review page, before or after you publish. A video can't be published without captions, unless you say that nobody speaks in it.

- Speech to text uses your own Cloudflare account. The free daily allowance covers about 3.5 hours of video, and beyond that an hour costs about $0.03 on the Workers Paid plan ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)). There's nothing to set up.
- It's off in `npm run dev`. To try it locally, sign in with `npx wrangler login` and start with `ACADEMY_AI=1 npm run dev`. It then counts toward your account's usage.

**Chapters, other languages and translated voices** can be added on the same page, or come together in a folder. To have one made for you, use **Copy prompt** on the review page and paste it into the chat in [CoAnimator](https://coanimator.com/download). The prompt has private links to the video and its captions that work for a day. Upload the folder it makes with **Replace video**, and have someone who speaks each language check the translation. The academy itself translates nothing.

### A course's cover

A course's card shows its first video's cover until you add one for the course itself: open the course, then **Details › Upload cover**. WebP, PNG or JPG, and 16:9 works best. It also shows at the top of the course page and as the picture of links shared to it. Each change is live at once.

### Changing a video later

Choose **Edit video** in the video's menu, on its course. You can add or remove languages, audio, captions and chapters, change titles in every language, and pick a new cover, also while the video is published. New audio and pictures reach learners once they're uploaded, captions with **Save captions**, and titles and chapters with **Save changes**.

The language switches on the page all move together: they choose the title you write, the captions you see, and the audio the preview plays. To add a caption, play to where the words start and press **Add line**. Each line's start and end time can be typed over.

For another language's audio, use an .m4a file, or any audio file or dubbed .mp4 that your browser can turn into one.

### The folder

The video's own audio is the original language; other languages add files:

```
what-shipped-2026-07/
  what-shipped-2026-07.mp4   the video (required)
  poster.webp                cover (optional)
  storyboard.webp            frames shown when scrubbing (optional)
  audio/es.m4a …             one per extra language (optional)
  captions/en.vtt …          one per language; the original's are made for you if missing
  chapters/intro.webp …      one thumbnail per chapter (optional)
  lesson.json                titles, description and chapter times per language (optional)
```

`lesson.json` holds what file names can't say. Times are in seconds:

```json
{
  "title": { "en": "What shipped in July", "es": "Novedades de julio" },
  "description": { "en": "Seven updates in two minutes.", "es": "Siete novedades en dos minutos." },
  "chapters": [
    { "start": 0, "image": "chapters/intro.webp", "title": { "en": "Intro", "es": "Introducción" } }
  ]
}
```

A file can be at most 30 GB, and a folder 40 GB with up to 200 files.

To check a folder before you upload it, download `/tools/check-video-folder.mjs` from your academy and run `node check-video-folder.mjs "my-video" --original en --languages en,es`.

[`samples/academy-sample/`](samples/academy-sample) is a 30-second example with Spanish audio and English and Spanish captions; `scripts/make-sample-folder.sh` rebuilds it (needs ffmpeg and cwebp).

A video without audio in a learner's language plays the original audio with captions in their language (you can change this rule in **Languages**).

## Video delivery: R2 or Cloudflare Stream

Every uploaded video stays in your R2 bucket. **Settings › System › Video delivery** chooses where lessons play from:

- **R2** (the default) plays the uploaded MP4 through the Worker: one file, at the quality you uploaded.
- **Cloudflare Stream** plays adaptive HLS, where the quality follows each learner's connection. A queue job copies each published video from R2 to Stream (Stream fetches a signed link from your academy). A lesson plays from Stream once its copy is ready, and from R2 until then, or if Stream fails in the browser.
  - Playback uses signed tokens. The academy makes a Stream signing key and signs a token per page view, so a lesson plays from Stream only for the people who can watch it from R2.
  - Per-language audio, captions, chapter images and progress keep coming from R2, as before.

To use Stream:

1. Create a Cloudflare API token with **Account › Stream › Edit**.
2. Add it to your Worker as the secret `STREAM_API_TOKEN`. Stream uses `R2_ACCOUNT_ID` as the account; without it, it uses the only account the token can see.
3. In **Settings › System**, choose **Check Stream**, then **Cloudflare Stream**, then **Send existing videos to Stream**. Videos published after that are copied on their own.

Your academy's address must be reachable from the internet, because Stream fetches each video from it. If you point the token at another Cloudflare account, **Send existing videos to Stream** copies everything into the new account. Copies in the old account stay there, and so does their storage cost, until you delete them in that account's Stream dashboard. Deleting a lesson deletes its Stream copy too. Going back to R2 keeps the copies on Stream, and their storage cost, until you delete them in the Stream dashboard.

### What each costs

Cloudflare's prices as of December 2026 ([Stream](https://developers.cloudflare.com/stream/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/)):

|                    | R2                                                                                     | Stream                                                     |
| ------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Storage            | $0.015 per GB-month ($0.0185 for new pay-as-you-go accounts from January 1, 2027)      | $5 a month per 1,000 minutes of video, bought in blocks    |
| Playback           | Free egress. Reads are Class B operations, $0.36 per million                          | $1 per 1,000 minutes watched                               |
| Free each month    | 10 GB-month, 1 million Class A and 10 million Class B operations                      | None                                                       |
| Encoding           | None: plays the file as uploaded                                                       | Free                                                       |

For example, 100 lessons of 5 minutes (500 minutes, around 10 GB at 1080p), watched for 60,000 minutes a month:

- **R2:** storage fits the 10 GB free tier (beyond it, about $0.15 to $0.19 a month), and the reads usually fit the free operations too.
- **Stream:** $5 for storage (one 1,000-minute block) and $60 for delivery, about $65, on top of keeping the R2 copy.

Either way, R2-served video passes through the Worker, so its range requests count toward your Workers usage.

## The course tutor

Enter your YourGPT chatbot's widget ID in **Course tutor** (or in the setup wizard). It's on the chatbot's **Integrations** page in YourGPT. The chat opens inside the lesson page, beside each video. On the other pages a chat bubble in the corner opens the same chat, and the conversation goes on from one to the other. The exam has no chat. Links to your academy in the chat open in the same tab. Learners sign in to chat.

With every message the chatbot already knows what's open: the page, what it shows and where its links go, or the lesson, chapter, time and what's being said. The academy gives it to the widget as each message is sent (`context:data`), as `academy_now` with the page's language, and the Agent Persona tells the chatbot how to use it. It isn't saved in the learner's YourGPT profile. You can turn it off under **Course tutor**. The chatbot gets this with Agent Mode on, but not from an autonomous agent in a YourGPT Studio flow.

The chatbot isn't trained on your videos. It reads the rest of what the learner has open through two [AI Copilot Actions](https://docs.yourgpt.ai/chatbot/developer-guide/widget/ai-copilot) that the page answers:

- `get_current_page`: in a lesson, the video's chapters, transcript and where the learner is, with the course's lessons and your other courses. A long transcript comes in parts. On any other page, including the ones you build, it gives the page's text and every course and lesson with its link. Either way it says which courses have an exam and certificate, the rules, and how far the learner is, but never an exam's questions.
- `go_to_time`: plays the video from a moment.

**Course tutor** has the text to copy into YourGPT for both, and the Agent Persona and Restrictions that make the chatbot a tutor. They replace what's there: a support chatbot's own text turns down questions about the video. Use a chatbot that's only for the academy, with Agent Mode on.

The chat's colors, welcome message and layout are set in YourGPT, under **Widget**. The bubble itself is the academy's, in its primary color; to hide it, add `.site-chat { display: none; }` to the custom CSS. The academy uses the widget's embedded mode, as in YourGPT's [web SDK](https://www.npmjs.com/package/@yourgpt/widget-web-sdk).

## Exams and certificates

Each course can have one multiple-choice exam. Open **Certification**, pick the course, and add questions one by one or import a CSV:

```csv
id,question,answer_a,answer_b,answer_c,answer_d,correct,why,lesson,chapter
,When does a lesson count as watched?,At 90% of the video,At 50%,When you open it,Only at 100%,A,The academy marks a lesson watched at 90%.,1,2
```

`correct` is A to D, `why` is shown after the exam with a link to rewatch the lesson (its number in the course) and chapter (its number in the lesson). Import the same questions once per language. To translate, export the bank in a language (blank cells where it's missing), fill it in and import it with the `id` column kept.

- Each attempt draws 15 questions from the bank (24 suggested), unseen ones first; 12 right (80%) passes. Three tries, 24 hours apart, with an email when the next try opens for learners who get course emails. All of these can be changed per course.
- The exam unlocks when every published lesson is watched to 90%, and is offered in a language only when every question has it.
- Learners who pass get a certificate with a random ID like `YGA-7K3M-92QD`. The ID is stored in D1, and looking it up is the proof. They can fix their name for 7 days, download the PDF and a 3508 × 2480 image, add it to their LinkedIn profile, and share it on LinkedIn, X or Facebook.
- `/verify/YGA-…` is public: valid, expired, revoked (red) or unknown. Revoking keeps the record and emails the learner.
- A course that has issued certificates can't be deleted, because they'd be deleted with it. Hide it instead: they stay valid.

**Designs.** Four built-in templates (Classic, Modern, Badge, Minimal) or your own artwork with the fields dragged into place, in five colors, landscape or portrait, with your text in each language and up to two signatures. One design for every course, and any course can have its own. The Worker draws every certificate (Satori, then resvg for the image, then pdf-lib for the PDF) on first request and keeps the files in R2. Developers can add templates in code; see [certificates/README.md](certificates/README.md).

## Audiences, events and share links

**Audiences** are rule-based lists of learners: progress in a course, last watched, finished a course, passed an exam, certified, where they came from, videos or minutes watched, when they signed up, language, and whether they opted in to course emails. Everyone who matches is in the audience. Only learners who opted in ("Can email") are sent to tools.

Give an audience a webhook URL (any tool that takes JSON, an n8n Webhook node, a Zapier Catch Hook or a Make custom webhook). Every hour the cron puts one message per audience on the job queue, and each message makes one POST:

```json
{
  "event": "audience.sync",
  "audience": { "id": "…", "name": "Stopped mid-course" },
  "total": 186, "count": 121, "part": 1, "parts": 1,
  "people": [{ "email": "ana@example.com", "name": "Ana", "language": "es", "source": "call", "courses": [{ "title": "…", "progress": 60 }] }],
  "added": ["ana@example.com"], "removed": []
}
```

`X-Academy-Signature: sha256=<hex>` is an HMAC-SHA256 of the body with the audience's signing secret. A send that doesn't get a 2xx answer is retried by the queue (3 times, then the dead-letter queue). Lists over 1,000 people go in parts. Audiences can also be exported as CSV, and "Send now" queues a send straight away.

**Events** (`signed_up`, `course_started`, `video_completed`, `course_completed`, `exam_passed`, `certificate_shared`, `tutor_question`, `call_booked`, `link_opened`) are kept 90 days in D1 and feed the Overview. Turn on "Send events to" under Audiences to post new ones to a webhook every hour, with the learner's email and whether they can be emailed.

**Share links** are short addresses such as `/webinar-dec` that open the "Before your call" page or a course, in a set language or the visitor's own, with an optional email gate and an expiry date. Visits are counted, and people who sign up afterwards show as coming from the link.

**Before your call** (`/before-your-call`) shows the videos of a course you pick, what the call covers, and "Ask the tutor". Connect Calendly or Cal.com under **Share links**: each booking then gets a learner record and a personal link (`/b/…`) that shows the meeting, lets them add it to their calendar, reschedule or cancel, and tell the host what to focus on. What they watch on that link is tracked without them signing in. Cal.com adds webhooks in Settings › Developer › Webhooks; Calendly adds them through its API. Google Calendar's booking pages have no webhooks, so use the plain pre-call link there.

## Appearance, pages and components

**Appearance** (Settings › Appearance) starts from a template: **Classic** (light, neutral), **Editorial** (warm, serif headings, centered header, dark footer) or **Studio** (dark, video first). The editor changes the site name, tagline, logo, dark logo and favicon; the colors (five themes, light, warm, dark or following the visitor's device), corners and fonts; the header (layout, sticky, announcement bar, search, language switcher, sign-in, a button); the footer (one line or columns, links, social links, "Powered by YourGPT"); the home page's sections; the header menu; custom CSS and code for `<head>` (only the Owner can change that code: it runs for everyone who opens the site). Texts are written per language. The preview on the right is the real site with your unsaved changes on top, at desktop, tablet or phone width. Switching templates keeps your logo, menus, pages and translations. The published theme is cached in KV, so a change can take up to a minute to reach every region; Export and Import move a theme between academies as a JSON file; its `<head>` code is taken over only when the Owner imports it.

**Templates from the repo:** add a folder to `themes/` with a `theme.json` (see `themes/README.md` and the example `themes/midnight/`), and it shows up next to the built-in three after the next deploy.

**Pages** (Settings › Pages) are built from sections: hero, text, image, video from a course, buttons, columns, quote, course list, learning paths, tutor chat, certificate showcase, FAQ, numbers, call to action, embed, custom HTML (Owners and Admins), and your components. Each section has text per language; a language with no text yet shows the default language's, and the builder marks it with a dot. Pages save as you go and change for learners only when you publish (now or at a set time). That includes a page's address: after you publish a new one, the old address redirects to it and menu links follow. A page at `/webinar` is also at `/es/webinar` and so on. The home page, All courses (`/courses`) and Before your call take sections too.

**Components** (Settings › Components) are reusable: save any section as a component in the builder, or write a code component in HTML and CSS with fields that editors fill in (per language or not). Code components and custom HTML run in a sandboxed iframe with a strict content policy: no access to the academy's cookies, sessions or admin, no network requests, and no scripts unless the Owner turns them on in Settings › System. Changing a component updates every published page that uses it. Developers can add code components as folders in `components/` (see `components/README.md`).

**Assets** (Settings › Assets) keeps the images, PDFs and fonts for all of these. Image fields, links and Custom HTML pick from it, and Appearance › Fonts uses its fonts on the learner site. Replace a file there and it changes everywhere it's used (your role has to be allowed to change those places); a file in use can't be deleted. Each image has a description per language for people who can't see it. Images and fonts can be 4 MB, PDFs 20 MB. The files are in R2 at public addresses (`/files/assets/…`), so anyone with the address can open them. SVG is served so that scripts in it never run.

## Emails

**Settings › Emails** (Owners and Admins) lists every email with the event that sends it, a switch and an editor.

| Group       | Emails                                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Learners    | Learner invite, welcome, course completed, exam passed (with the certificate), exam not passed, certificate revoked, before your call                    |
| Course news | New video, exam open again, inactivity reminder. Only for learners who opted in to course news                                                           |
| Your team   | What to cover on a call, folder ready for review, folder missing a file, weekly summary (Mondays from 8:00, off until you turn it on) |
| Getting in  | Sign-in code, test code, team invite. Always on, since people can't get in without them                                                                  |

- **The editor** builds an email from blocks (heading, text, button, image, two columns, highlight, divider, space, logo) that you drag into order, with text per language and a live preview at desktop and phone width. Variables such as `{name}` and `{course}` fill in when it's sent; a line whose variable is empty is left out. "Send me a test" sends what's on screen, with sample values, to you only. "Reset to default" brings back the built-in version, which exists in all four languages.
- **Look and timing** sets the colors, logo, footer and the days before the inactivity reminder for every email. Email apps don't show SVG, so an SVG logo is replaced by the academy's name.
- **Unsubscribe.** Every course news email has a link that turns course news off without signing in, and a List-Unsubscribe header for the email app's own button (when `SITE_URL` is https). Learners can turn it back on there or under My learning.
- **Sending.** Each event is stored once in `email_sends` under a key that names it, so an event that repeats doesn't send twice. Each email has its own queue message: one that fails is tried four times and doesn't hold up the rest. When Email Sending's daily limit is reached, the rest wait and the hourly job sends them once the limit allows more. An email that was cut off mid-send is marked failed rather than risking a second copy. "Recent emails" shows the last 15. Addresses are removed from the log after 90 days.

Team notices go to the contact email in Settings › General. The default texts are in `locales/emails/`.

## API and MCP

Manage the academy from your own scripts, or from an AI app such as Claude. Owners and Admins make keys in **Settings › API keys & MCP**.

- **A key** is read-only, or read and write, and expires after 30, 90 or 365 days, or never. It's shown once; the database keeps only its SHA-256 hash.
- **It acts as the person who made it**, with the role and courses they have at that moment. It's revoked when they leave the team, and can be revoked on the page at any time.
- **It can't** change API keys, team members, ownership or deploy settings, export the database, or read webhook addresses and other secrets.
- **Limits:** 120 requests a minute per key, 20 calls an hour to invite learners, and 200 to upload files.
- Changes made with a key are listed on the page and in Team activity, with the key's name.

A read-only key still sees learners' names and emails. Keep keys out of code and chats.

### HTTP API

```bash
curl https://academy.example.com/api/v1/courses -H "Authorization: Bearer YOUR_API_KEY"
```

`/api/v1` covers courses, lessons, translations, exams, certificates, learners, invites, analytics, audiences (read only), share links, pages, components, the asset library, the appearance, general settings, and email switches and templates. `/api/v1/openapi.json` describes every endpoint and needs no key.

- Answers are `{ "ok": true, "data": … }`. Lists take `page` and `perPage` (100 at most) and add `pagination`.
- Errors are `{ "ok": false, "error": "not_found", "message": "…" }` with a matching HTTP status. `invalid_input` adds `issues`, one per field. A 429 has a `Retry-After` header.
- `PATCH` changes only the fields you send.

`POST /assets` adds an image, PDF or font to the asset library, as SVG code (`svg`), Base64 (`data`, up to 4 MB) or a public https address to copy from (`url`). Put the `url` it answers with in an image field or a link, or in a course's `coverUrl` (`PATCH /courses/{courseId}`), which also takes a public https address. The course keeps its own copy.

Videos are uploaded in the admin, not through the API. So are logos and code for `<head>`: that code runs with each visitor's session, so a key can't read or change it.

**Pages and emails:**

- Creating or editing a page changes only its draft. `POST /pages/{pageId}/publish` makes it public, now or at `publishAt`. It refuses a page with unfinished sections unless you send `publishAnyway`.
- `GET /section-types` lists what pages are built from. In `sections` (and an email's `blocks`), send `{ "id": "…" }` alone to keep one as it is, or with the fields that change. Ones you leave out are removed.
- Anything that can't be used, such as an unknown field or a link that isn't allowed, is an `invalid_input` error, and nothing is saved.
- A change to a component shows at once on every published page that uses it, and a change to an email template is in the next email sent. A change to the appearance (colors, font, header, footer, menus, custom CSS, template) is on the live site at once. None of them has a draft. `GET /appearance` returns the theme as a file; keep it to go back with `POST /appearance/import`.
- Code components need an Owner or Admin. Only the Owner can let them run scripts, in Settings › System, never with a key.

### MCP

The same operations are tools of an MCP server at `/api/mcp` (Streamable HTTP, with the key as a bearer token). With a read-only key, an AI app sees only the tools that read. Tools that delete, revoke, publish, change settings or take effect at once are marked destructive, so apps can ask you first.

```bash
claude mcp add --transport http academy https://academy.example.com/api/mcp --header "Authorization: Bearer YOUR_API_KEY"
```

In the Claude app, add a custom connector with that address, and put `Authorization` with `Bearer YOUR_API_KEY` under request headers. Claude connects from the internet, so this needs a deployed academy.

The server speaks MCP 2026-07-28, 2025-11-25 and 2025-06-18. To add an operation, add an entry to `server/api/v1/operations.ts` (or `pages.ts`, `components.ts` or `emails.ts` beside it): it becomes an endpoint, a tool and part of `openapi.json`.

## Roles

| Role    | Can                                                            |
| ------- | -------------------------------------------------------------- |
| Owner   | Everything, including deploy settings and ownership            |
| Admin   | Everything except ownership and deploy settings                |
| Editor  | Videos, chapters, languages and exams, for all courses or some |
| Support | Learners, tutor questions and certificates                     |
| Viewer  | Reports and exports. Can't change anything.                    |

Learners have no role and can't open the admin. Invite team members in Settings › Team members: they get an email with a sign-in link (valid 7 days) and their role when they sign in with that address. Editors can be limited to some courses; the API checks it on every course, video, upload, translation and exam change. They see only the learners and certificates of their courses, and of a learner only what's about those courses. A booked call goes with the course on the "Before your call" page. Team activity lists what the team changed.

## Local development

Use Node 22.19.0 or later to run the bundled Wrangler CLI.

```bash
npm install
npm run dev
```

Open http://localhost:5173 and go through the setup wizard. The first `npm run dev` writes `.dev.vars` with `ADMIN_EMAIL=admin@example.com` and a fresh `SESSION_SECRET`. To use your own address, run `ADMIN_EMAIL=you@example.org npm run dev` the first time, or edit `.dev.vars`. Locally, emails aren't delivered: each code shows in the terminal running `npm run dev`.

| Command                         | What it does                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                   | Applies migrations to the local database and starts the dev server                                                  |
| `npm test`                      | API, sign-in, job and certificate-drawing tests in the Workers runtime (Vitest), and the update script's tests      |
| `npm run test:e2e`              | Browser tests (Playwright) on a fresh local database. Set `PLAYWRIGHT_CHANNEL=chrome` to use your installed Chrome. |
| `npm run lint`                  | Biome                                                                                                               |
| `npm run typecheck`             | Generates Worker and route types, then runs TypeScript                                                              |
| `npm run build`                 | Production build into `build/`                                                                                      |
| `npx wrangler deploy --dry-run` | Builds the upload without deploying (run `npm run build` first)                                                     |
| `npm run db:generate`           | Writes a migration after you change `db/schema.ts`                                                                  |
| `npm run db:seed`               | Adds an Editor, Support, Viewer and learner to the local database (after setup)                                     |

To run the hourly jobs locally: `curl "http://localhost:5173/cdn-cgi/handler/scheduled"`.

## Project layout

| Folder                                    | Holds                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `app/`                                    | Pages, rendered on the server by React Router, with shadcn/ui components |
| `server/`                                 | The Worker entry, the Hono API (`/api/*`), sign-in, jobs and services    |
| `db/`                                     | The Drizzle schema and SQL migrations                                    |
| `locales/`                                | Menus, buttons and default emails, one JSON file per language            |
| `themes/`, `components/`, `certificates/` | Extensions you can add in your copy of the repo                          |
| `tests/`, `e2e/`                          | Vitest (Workers runtime) and Playwright tests                            |

## License

[MIT](LICENSE)
