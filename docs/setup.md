# Deploy and set up

## What you need

Have all of these ready **before** you click Deploy. Without them, the deploy fails or the academy can't be used.

| You need                        | Why                                                                                  | Without it                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| A **Cloudflare account**        | Everything runs in it. The Free plan works                                           | Nowhere to deploy                                                           |
| **R2** turned on in the account | Stores every file: videos, captions, pictures and certificates                       | The deploy stops with "Please enable R2 through the Cloudflare Dashboard"   |
| A **domain for email**          | Sign-in codes are sent from an address on your own domain, through Cloudflare Email Sending or an SMTP provider | Codes only go to the Worker's logs, so learners and your team can't sign in |
| A **GitHub account**            | The button copies this repo into it, and Cloudflare redeploys when that copy changes | You can't use the Deploy button                                             |

### R2

R2 is a separate subscription. It needs a payment method even though it [has a free tier](https://developers.cloudflare.com/r2/pricing/), where a small academy usually stays. Turn it on once per account: in the Cloudflare dashboard, open **Storage & databases › R2 › Overview** and complete the checkout. Do this before you deploy.

### The email domain

`EMAIL_FROM` is the sender of every email, such as `academy@yourschool.com`. Pick one of:

- **Cloudflare Email Sending** (the default). It needs Workers Paid: on Free it reaches only addresses you've verified in your account, not learners. `EMAIL_FROM` must be on a domain you own that uses Cloudflare DNS and is [onboarded to Email Sending](https://developers.cloudflare.com/email-service/). A Gmail, Outlook or `*.workers.dev` address doesn't work here. Nothing else to set: the Worker's `EMAIL` binding sends through it.
- **Any SMTP provider** (Resend, Postmark, SES, Brevo…). Verify your domain with that provider, then add the secret `SMTP_URL`. See [Email](#email). Gmail's SMTP with an app password also sends, from your Gmail address, but only use it for testing: its daily sending limit is low.

Until one of them works, codes are written to the Worker's logs. That's enough for you to finish setup, but learners and team members can't sign in.

## What it costs

The software is free. You pay Cloudflare for what you use, at their prices as of December 2026:

| Part                    | Cost                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| Workers                 | The Free plan works. Workers Paid is $5 a month, and lifts the Free plan's limits                          |
| R2 (videos and files)   | 10 GB free each month, then $0.015 per GB a month ($0.0185 for new accounts from 2027). No egress fees  |
| Captions (Workers AI)   | About 3.5 hours of video free each day, then about $0.03 an hour of video                                  |
| Email                   | Cloudflare Email Sending comes with Workers Paid, or use any SMTP provider                                 |
| Cloudflare Stream       | Optional. $5 a month per 1,000 minutes stored, and $1 per 1,000 minutes watched                            |
| The course tutor        | Your YourGPT chatbot, on your YourGPT plan                                                                 |

A small academy usually fits in R2's free tier. Prices: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/), [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Stream](https://developers.cloudflare.com/stream/pricing/).

## Deploy

1. Check that R2 is turned on (see [R2](#r2)), then click **Deploy to Cloudflare** in the [README](../README.md#deploy).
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

**Settings › System › Send a test code to me** shows which one worked. What the academy sends, and when, is under [Emails](emails.md).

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
| `STREAM_API_TOKEN`                         | Secret           | Optional     | Lets lessons play from Cloudflare Stream ([Video delivery](videos.md#video-delivery-r2-or-cloudflare-stream))   |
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
| No **Update academy** in Actions              | Copies made by the Deploy button don't have the workflow. Add it once, as in [Updating](../README.md#updating).                                                |
| Languages                                     | Only English, Spanish, Hindi and Hebrew can be turned on, for the menus and for your pages, courses and emails.                                   |
| On the Free plan                              | It deploys, but the Worker (3,027 KiB gzipped in version 1.3.1) is close to Free's 3 MB size limit, and each request gets 10 ms of CPU. Learners get codes only through SMTP. |
| A course won't delete                         | It has issued certificates. Hide it instead, and the certificates stay valid.                                                                       |
| The admin feels slow                          | The database is in one region. See [If the admin feels slow](#if-the-admin-feels-slow).                                                             |
