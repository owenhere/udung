# JobRight multi-profile runner (Puppeteer)

Opens a **separate Chrome** per Connect, saves cookies to `data/sessions/`, then runs selected profiles **in parallel** (isolated `BrowserContext` per account).

## Setup

1. Next.js `.env.local` must include the same secret:
   ```
   JOBRIGHT_RUNNER_SECRET=change-me-to-a-long-random-string
   ```
2. Copy `.env.example` → `.env` and set:
   - same `JOBRIGHT_RUNNER_SECRET`
   - `HEREX_USER_EMAIL` = your HereX admin email
   - `HEREX_BASE_URL=http://localhost:3000`
3. Install and start:
   ```bash
   cd jobright-runner
   npm install
   npm start
   ```
4. Dashboard: http://localhost:3847 (API). Prefer **HereX → JobRight save**.

## Daily use

1. Per profile: **Connect** → sign in in the new Chrome window → **Save session**
2. Check connected profiles, set Save # / Delay
3. **Start selected** — parallel workers, one JobRight account each
