# Local development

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

## Project layout

| Folder                                    | Holds                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `app/`                                    | Pages, rendered on the server by React Router, with shadcn/ui components |
| `server/`                                 | The Worker entry, the Hono API (`/api/*`), sign-in, jobs and services    |
| `db/`                                     | The Drizzle schema and SQL migrations                                    |
| `locales/`                                | Menus, buttons and default emails, one JSON file per language            |
| `themes/`, `components/`, `certificates/` | Extensions you can add in your copy of the repo                          |
| `tests/`, `e2e/`                          | Vitest (Workers runtime) and Playwright tests                            |

## Roadmap

All five milestones are built. The plan they came from is in [GOALS.md](../GOALS.md).
