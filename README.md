<div align="center">

# YourGPT Academy

**Your own video academy, with an AI tutor beside every lesson.**

Open source. Runs in your own Cloudflare account. Deploys with one button.

[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/YourGPT/OpenAcademy)](https://github.com/YourGPT/OpenAcademy/releases)
[![Runs on Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YourGPT/OpenAcademy)

[Features](#why-yourgpt-academy) · [Who it's for](#who-its-for) · [What it costs](#what-it-costs) · [Deploy](#deploy) · [Docs](#documentation)

</div>

![A lesson: the video with its chapters, and the course tutor beside it](docs/images/lesson.webp)

## Why YourGPT Academy

- **A tutor in every lesson.** Your YourGPT chatbot sits beside the video and knows the lesson, the chapter and the moment the learner is at. It answers from the course and can play the video from the right spot.
- **Every learner in their language.** Each video can have its own audio, captions, chapters and titles per language: English, Spanish, Hindi and Hebrew. Captions are made from the video's sound for you.
- **Certificates people can check.** A multiple-choice exam per course, then a certificate with a public verify page, a PDF and an image, ready to share on LinkedIn.
- **No passwords.** Learners sign in with a code sent by email, and pick up where they left off.
- **Learners turn into leads.** Audiences of learners go to your tools every hour (n8n, Zapier, Make or any webhook). Share links and a "Before your call" page warm people up before a sales call.
- **A site that looks like yours.** Three templates, an appearance editor, a page builder in every language, and reusable components.
- **Run it with AI.** An HTTP API and an MCP server let Claude and other AI apps manage courses, pages and emails.
- **Yours to keep.** Your videos, learners, progress and certificates are stored in your own Cloudflare account. MIT licensed, no per-seat fees.

<table>
  <tr>
    <td width="33%"><img src="docs/images/home.webp" alt="The academy's home page"></td>
    <td width="33%"><img src="docs/images/admin.webp" alt="The admin: a course's videos with audio and captions in four languages"></td>
    <td width="33%"><img src="docs/images/certificate.webp" alt="A certificate on its public verify page"></td>
  </tr>
  <tr>
    <td align="center">Your academy</td>
    <td align="center">The admin</td>
    <td align="center">Verifiable certificates</td>
  </tr>
</table>

## Who it's for

| If you are                     | Use it to                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| A software company             | Teach customers your product, with a tutor that answers from your own videos                    |
| A course creator or school     | Run your courses on your own domain, with exams and certificates people can verify              |
| A team lead                    | Onboard and train your team, and see who watched what and who passed                            |
| A sales team                   | Send people a "Before your call" page with the videos to watch before a booked call             |

## How it works

```mermaid
flowchart LR
    L[Learners] --> W
    T[Your team] --> W
    C[Claude and other AI apps] -- MCP --> W
    subgraph CF[Your Cloudflare account]
        W[Academy Worker] --> D1[(D1 database)]
        W --> R2[(R2 files)]
        W --> KV[(KV cache)]
        W --> Q[Queues and hourly jobs]
        W --> AI[Workers AI captions]
    end
    L -. chat .-> Y[YourGPT tutor]
    W --> E[Email: Email Sending or SMTP]
    Q --> H[Your tools: n8n, Zapier, Make]
```

Everything runs in your own Cloudflare account. The tutor is your YourGPT chatbot, shown inside the lesson page.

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

## What you need

Have all of these ready **before** you click Deploy. Without them, the deploy fails or the academy can't be used.

| You need                        | Why                                                                                  | Without it                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| A **Cloudflare account**        | Everything runs in it. The Free plan works                                           | Nowhere to deploy                                                           |
| **R2** turned on in the account | Stores every file: videos, captions, pictures and certificates                       | The deploy stops with "Please enable R2 through the Cloudflare Dashboard"   |
| A **domain for email**          | Sign-in codes are sent from an address on your own domain, through Cloudflare Email Sending or an SMTP provider | Codes only go to the Worker's logs, so learners and your team can't sign in |
| A **GitHub account**            | The button copies this repo into it, and Cloudflare redeploys when that copy changes | You can't use the Deploy button                                             |

## Deploy

1. Turn on R2: in the Cloudflare dashboard, open **Storage & databases › R2 › Overview** and complete the checkout.
2. Click **Deploy to Cloudflare** above, and fill in `ADMIN_EMAIL` (you), `SITE_URL` (your academy's address) and `EMAIL_FROM` (the sender of sign-in codes).
3. Open your academy. The setup wizard emails you a code, then asks for the name, template, languages and your YourGPT chatbot.
4. Set up email for everyone else, and add the R2 API token so you can upload videos.

The full guide, with every variable and the things that surprise people after the first deploy, is in **[Deploy and set up](docs/setup.md)**.

## Documentation

| Guide                                                          | What's in it                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Deploy and set up](docs/setup.md)                             | What you need, R2, email, uploads, variables and secrets, good to know |
| [Videos](docs/videos.md)                                       | Uploading, captions, languages, the folder format, R2 or Stream        |
| [The course tutor](docs/course-tutor.md)                       | Connecting your YourGPT chatbot                                        |
| [Exams and certificates](docs/exams-and-certificates.md)       | Question banks, rules, certificate designs, verifying                  |
| [Audiences and share links](docs/audiences-and-share-links.md) | Webhooks to your tools, events, share links, "Before your call"        |
| [Appearance and pages](docs/site-builder.md)                   | Templates, the page builder, components, assets                        |
| [Emails](docs/emails.md)                                       | Every email the academy sends, and the editor                          |
| [API and MCP](docs/api-and-mcp.md)                             | Keys, the HTTP API, connecting Claude                                  |
| [Team and roles](docs/team-and-roles.md)                       | Owner, Admin, Editor, Support, Viewer                                  |
| [Updating](docs/updating.md)                                   | What an update changes, and going back                                 |
| [Local development](docs/development.md)                       | Running it on your machine, tests, project layout                      |

## Updating

**Settings › System** says when a newer release is out. You update from your own copy of the repo on GitHub, and your settings, videos and learners stay.

**Once, before your first update:**

1. Look for `.github/workflows/update-academy.yml` in your repo. Copies made by the Deploy button don't have it, because Cloudflare can't add workflow files. If it's missing, open this README **in your own repo**, follow [this link to add it](../../new/main?filename=.github%2Fworkflows%2Fupdate-academy.yml&value=%23+Opens+a+pull+request+with+the+latest+YourGPT+Academy+release.+Run+it+from+the+Actions+tab.%0A%23+The+steps+are+under+%22Updating%22+in+README.md.%0Aname%3A+Update+academy%0A%0Aon%3A%0A++++workflow_dispatch%3A%0A%0Apermissions%3A%0A++++contents%3A+write+%23+push+the+update%27s+branch%0A++++pull-requests%3A+write+%23+open+the+pull+request%0A%0Aconcurrency%3A+update-academy%0A%0Ajobs%3A%0A++++update%3A%0A++++++++%23+Our+own+repo+is+where+releases+come+from.%0A++++++++if%3A+github.repository+%21%3D+%27YourGPT%2FOpenAcademy%27%0A++++++++runs-on%3A+ubuntu-latest%0A++++++++timeout-minutes%3A+15%0A++++++++steps%3A%0A++++++++++++-+uses%3A+actions%2Fcheckout%40v7%0A++++++++++++++with%3A%0A++++++++++++++++++ref%3A+%24%7B%7B+github.event.repository.default_branch+%7D%7D%0A++++++++++++++++++persist-credentials%3A+false%0A++++++++++++%23+The+script+needs+only+Node+and+Git%2C+which+the+runner+has.+Nothing+is+installed.%0A++++++++++++-+run%3A+node+scripts%2Fupdate-academy.mjs+--pr%0A++++++++++++++env%3A%0A++++++++++++++++++GH_TOKEN%3A+%24%7B%7B+github.token+%7D%7D%0A++++++++++++++++++BASE_BRANCH%3A+%24%7B%7B+github.event.repository.default_branch+%7D%7D%0A), and choose **Commit changes**. Or make a file with that name yourself, and paste in [`scripts/update-academy.yml`](scripts/update-academy.yml).
2. In your repo on GitHub, open **Settings › Actions › General**. Under **Workflow permissions**, turn on **Allow GitHub Actions to create and approve pull requests**, and save. In an organization, an owner may have to allow it there first. If your copy is a fork, also open the **Actions** tab and turn workflows on.

**Each update:**

1. In your repo, open **Actions › Update academy** and choose **Run workflow**. It opens a pull request with everything that changed between your version and the latest release, or says you're up to date.
2. Read the pull request. It lists new settings, database changes and anything to do by hand. The tests run after you choose **Approve workflows to run**.
3. Merge it. Cloudflare builds and deploys it, and `npm run deploy` applies new database migrations first.

What the update changes in your copy, and how to go back, are in [Updating](docs/updating.md).

## Built with

Cloudflare Workers, D1, R2, KV, Queues and Workers AI. React Router, Hono, Drizzle and shadcn/ui.

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/YourGPT/OpenAcademy/issues). To work on the code, start with [Local development](docs/development.md).

## License

[MIT](LICENSE). Use it, change it, and run it for your own academy.

---

<div align="center">

### Ready to run your own academy?

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YourGPT/OpenAcademy)

Made by [YourGPT](https://yourgpt.ai) · [Docs](docs/setup.md) · [Releases](https://github.com/YourGPT/OpenAcademy/releases) · [Issues](https://github.com/YourGPT/OpenAcademy/issues)

If it helps you, give it a star.

</div>
