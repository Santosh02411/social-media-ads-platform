# Unified Social Media Ads SaaS Platform

Create an ad once, publish it to **Facebook, Instagram, Google Ads and TikTok**, control it from one place and read the real results.

## Try it in two minutes (sandbox, no ad accounts needed)

```bash
git clone <this repo> && cd Ads-SaaS-Platform
npm run dev        # installs, generates local secrets, starts the mock platforms + API + web app
```

Open <http://localhost:3000>, sign up, click **Connect** on the Integrations page, upload an image and a video, write
copy with AI, and publish. The platforms and the Claude API are answered by a local mock (a yellow *Sandbox mode*
banner says so), so nothing reaches a real ad account. `Ctrl-C` stops everything. Details of what is and is not
verified against the real platforms: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

## Screenshots

*Captured by the browser test suite against the sandbox, so the numbers come from the mock platforms.*

| | |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard.png) **Dashboard**: synced impressions, clicks, spend and CTR | ![Campaigns](docs/screenshots/campaigns.png) **Campaigns**: per-platform status, activate/pause |
| ![New campaign](docs/screenshots/new-campaign.png) **New campaign**: AI-written copy, targeting, media | ![Integrations](docs/screenshots/integrations.png) **Integrations**: one-click OAuth or manual credentials |
| ![Media](docs/screenshots/media.png) **Media library** | ![Mobile](docs/screenshots/campaigns-mobile.png) **Mobile** layout |

## Architecture

- **Frontend**: Next.js 14 (App Router) + Tailwind CSS + TypeScript, data via TanStack Query
- **Backend**: Cloudflare Workers + Hono framework, written in strict TypeScript
- **Database**: Cloudflare D1 (SQLite)
- **Storage**: Cloudflare R2 (media files)
- **Cache**: Cloudflare KV (sessions, OAuth state, rate-limit counters)
- **Queues**: Cloudflare Queues (async job processing)
- **Jobs**: Cloudflare Queues (publishing, retries) + Cron Triggers (metrics sync)

## Security at a glance

- Sessions: signed JWT in an **httpOnly** cookie + server-side session in KV (logout revokes immediately)
- CSRF: state-changing requests must come from an allowed `Origin`
- Platform API credentials: **AES-256-GCM encrypted** in D1, never returned to the browser
- Passwords: bcrypt (cost 12), 8-72 chars with a letter and a number, per-account lockout and per-IP rate limits
- All request bodies validated with Zod; CORS restricted via `ALLOWED_ORIGINS`

## Features

- **Publish to Facebook, Instagram, Google Ads and TikTok** through their real APIs (Meta Marketing API v25, Google Ads API v25, TikTok Business API v1.3). Ads are created **paused** by default; activate and pause from the app
- **Connect accounts** with one-click OAuth (Meta, Google, TikTok) or manual credentials that are verified against the platform before saving
- **Queue-based publishing** with retries and exponential backoff. A retry resumes where it stopped, so it never creates duplicate campaigns on the platform
- **AI ad copy** with the Claude API: headlines, descriptions and ad text that respect each platform's length limits
- **Real performance dashboard**: impressions, clicks, spend, CTR and period-over-period change, synced from the platforms every 6 hours (or on demand). With no data it says so; nothing is invented
- Media upload (private R2 storage, signed download links for the ad platforms), campaign duplication, job status and manual retry

> Everything is tested end to end against a local mock of the platforms. It has **not** been run against live Meta/Google/TikTok accounts. See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) for exactly what that means and the go-live checklist.

## Project Structure

```
ads-saas-platform/
├── backend/                 # Cloudflare Workers + Hono
│   ├── src/
│   │   ├── adapters/        # Facebook, Instagram, Google, TikTok API clients
│   │   ├── middleware/      # Auth, CSRF, rate limit, validation, error handler
│   │   ├── models/          # D1 data access
│   │   ├── routes/          # API endpoints
│   │   ├── services/        # OAuth, AI copy, metrics sync
│   │   ├── utils/           # Crypto, sessions, errors, list queries
│   │   ├── validation/      # Zod schemas
│   │   └── workers/         # Queue processor
│   ├── tests/unit/          # Vitest unit tests (no servers needed)
│   ├── tests/*.mjs          # Integration suites (real Worker + mock platforms)
│   └── scripts/             # Mock platform server, secrets setup, integration runner
├── frontend/                # Next.js application
│   └── src/
│       ├── app/            # App Router pages
│       ├── components/     # Reusable UI components
│       ├── hooks/          # Custom React hooks
│       ├── lib/            # Utility libraries
│       ├── types/          # TypeScript definitions
│       └── utils/          # Helper functions
├── database/
│   └── migrations/         # D1 database migrations
├── docs/                   # Documentation
└── .github/workflows/     # CI
```

## Getting Started

### Prerequisites

- **Node.js**: Version 22 or higher (wrangler 4 needs 20+; CI uses 22)
- **Cloudflare CLI (Wrangler)**: Installed globally (`npm install -g wrangler`)
- **Git**: For version control

### Installation

1. **Clone the repository**:
   ```bash
   git clone <repository-url>
   cd ads-saas-platform
   ```

2. **Set up the Backend**:
   ```bash
   cd backend
   npm install
   ```

3. **Set up the Frontend**:
   ```bash
   cd ../frontend
   npm install
   ```

### Configuration

#### 1. Backend (Cloudflare)
Nothing to create by hand: `wrangler dev` makes local D1/KV/R2/Queue resources, and the first
`wrangler deploy` (wrangler 4.45+, automatic provisioning, currently beta) creates the real ones
and links them. If you prefer to create them yourself (`wrangler d1 create`, `wrangler kv namespace create`,
`wrangler r2 bucket create`), put the IDs in `backend/wrangler.toml`.

Generate the local secrets (writes the git-ignored `backend/.dev.vars`):
```bash
cd backend
npm run setup:secrets
```
Secrets (`JWT_SECRET`, `ENCRYPTION_KEY`) never go in `wrangler.toml`. In production use `wrangler secret put`. See [docs/SECURITY.md](docs/SECURITY.md).

#### 2. Frontend
Copy `frontend/.env.example` to `frontend/.env.local`:
```env
NEXT_PUBLIC_API_URL=http://localhost:8787
```
Open the app at `http://localhost:3000` (the API only accepts the origins listed in `ALLOWED_ORIGINS`).

## Running Locally

To run the full stack locally:

1. **Start the Backend**:
   ```bash
   cd backend
   wrangler dev
   ```
   The API will be available at `http://localhost:8787`.

   No ad accounts yet? Use the sandbox (a local mock of the platforms and the Claude API):
   ```bash
   cd backend
   npm run setup:secrets -- --sandbox   # once
   npm run mock:platforms               # in a separate terminal
   ```
   The Integrations page shows a "Sandbox mode" banner while it is active.

2. **Start the Frontend**:
   ```bash
   cd frontend
   npm run dev
   ```
   The application will be available at `http://localhost:3000`.

## Testing the API

You can perform a quick health check on the backend:
```bash
curl http://localhost:8787/health
```

Tests come in three layers (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)); from the repo root:

```bash
npm run check              # lint + format + strict types, backend AND frontend, plus 176 unit tests (seconds)
npm run test:integration   # 184 checks against the real Worker and the mock platforms, fresh database per suite
npm run test:browser       # 18 steps in a real browser: sign-up, OAuth, upload, AI, publish, metrics, accessibility
npm run test:all           # everything (what CI runs)
```

## Deployment

The platform is designed for Cloudflare's edge computing platform.

1. **Deploy Backend**:
   ```bash
   cd backend
   wrangler deploy
   ```

2. **Deploy Frontend**:
   Deploy to Cloudflare Pages or Vercel. For Cloudflare Pages, use `npm run build` as the build command and `.next` as the output directory.

## License

MIT License
