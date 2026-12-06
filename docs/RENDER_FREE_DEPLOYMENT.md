# ParikshaHub — Render ₹0/Month Free-Tier Deployment Guide

## 1. Cost & Architecture Boundary (`₹0/month`)

Render's free tier does **not** include background workers, persistent disks, or durable Redis Key Value, and free PostgreSQL databases expire after 30 days. Accordingly, ParikshaHub splits its ₹0/month public showcase cleanly from its local full-stack execution:

| Component | Public on Render (`₹0/month`) | Runs Locally (`Docker Compose`) | Rationale |
| :--- | :---: | :---: | :--- |
| `apps/web` (React + Vite Static Site) | **Yes** (`VITE_APP_MODE=demo`) | Yes (`http://localhost:5173`) | Compiled static assets (`dist/`) served at ₹0 with SPA rewrite. |
| Express Services (`4000`, `4002`, `4003`) | **No** | Yes | No auth/RBAC implemented yet; exposing write/admin APIs publicly is unsafe. |
| Simulators (`4101`, `4102`) | **No** | Yes | Fault-injection test harnesses for local E2E runs. |
| 4 Workers + 5 Outbox/Result Daemons | **No** | Yes | Render free tier provides zero background workers. |
| PostgreSQL 16, Redis 7, MinIO S3 | **No** | Yes (`5433`, `6379`, `9000-9001`) | Never exposed publicly; free Render DB expires after 30 days & Key Value is ephemeral. |

### Why No Free Render Web Service API Is Deployed (Task 5 Assessment)
Deploying even a single stripped-down Express service on a Render Free Web Service was evaluated and **rejected**:
1. **Security**: Existing Express services (`application-service`, `examination-service`, `evaluation-service`) currently have no JWT/session authentication or RBAC middleware; putting them on a public URL would expose unauthenticated write/admin routes.
2. **Cold Starts & Non-Persistent Infra**: Free Web Services spin down after inactivity (inducing multi-second cold starts), free Key Value does not persist Streams/PEL state across restarts, free PostgreSQL expires after 30 days, and background consumers (`payment-worker`, `allocation-worker`, `admit-card-worker`, `scoring-worker`) cannot run on the free tier—so real outbox-to-worker flows cannot execute asynchronously anyway.
3. **Architecture Integrity**: Stripping the services into a single fake synchronous monolith would misrepresent ParikshaHub's actual event-driven outbox/Redis Streams architecture.

---

## 2. What Public Synthetic Demo Mode Does

When `apps/web` is built with `VITE_APP_MODE=demo`:
- **Zero backend calls**: No requests are made to `localhost` or public APIs; health indicators explicitly show `Static UI (Synthetic Data)` and `DB / Redis / MinIO / Workers: Local Docker Only`.
- **Zero PII / Zero Fake Real Transactions**: Uses clearly badged `[SYNTHETIC]` placeholder fixtures (`Synthetic Applicant #01`, `applicant-01@example.invalid`, `SYNTH-STATE-2026`) in browser memory only.
- **Interactive Scenario Walkthroughs**:
  - **Scenario 1**: Gateway `504` timeout keeping payment `PENDING`, followed by idempotent callback #1 and `+1h` late callback.
  - **Scenarios 2 & 4**: Deterministic district/accessibility allocation and `XAUTOCLAIM` pending recovery state view.
  - **Scenarios 7 & 10**: Corrupt scan isolation to `:dlq` and `v1` -> `v2` revised answer-key scoring (`+1` dropped question + multi-answer + 2dp normalisation).

---

## 3. Security Posture

- **CORS Restriction**: Express apps use `createCorsOriginValidator()` from `@parikshahub/shared` driven by `CORS_ALLOWED_ORIGINS` (defaulting to `http://localhost:5173,http://127.0.0.1:5173`, rejecting wildcard `*` and untrusted browser `Origin` headers).
- **Zero Public Databases/Queues/Buckets**: PostgreSQL (`5433`), Redis (`6379`), and MinIO (`9000-9001`) remain private on localhost.
- **Zero Committed Secrets**: `.env` and `**/.env` are excluded via `.gitignore`; `render.yaml` contains only `VITE_APP_MODE=demo` and security response headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`).

---

## 4. Render Static Site Configuration & Manual Dashboard Instructions

A Blueprint file ([render.yaml](../render.yaml)) and SPA fallback ([apps/web/public/_redirects](../apps/web/public/_redirects)) are included. To configure manually in the Render Dashboard (**₹0/month Static Site**):

1. Open Render Dashboard -> **New +** -> **Static Site**.
2. Connect GitHub repository: `https://github.com/Praveenkumar798/ParikshaHub` (Branch: `master`).
3. Set configuration fields:
   - **Name**: `parikshahub-demo`
   - **Root Directory**: `apps/web`
   - **Build Command**: `npm ci && npm run build`
   - **Publish Directory**: `dist`
4. Add Environment Variable:
   - **Key**: `VITE_APP_MODE` | **Value**: `demo`
5. Add Rewrite/Redirect rule (under **Redirects/Rewrites**):
   - **Source**: `/*` | **Destination**: `/index.html` | **Action**: `Rewrite`
6. Click **Create Static Site**. Total monthly cost: **₹0**.

*(Alternatively, use **New + -> Blueprint** and select `render.yaml` from the repository root.)*

---

## 5. Running the Full 19-Container Stack & All 5 E2E Scenarios Locally

To demonstrate real PostgreSQL persistence, Redis Streams, MinIO PDFs, and worker crash recovery locally:

```powershell
# 1. Configure local environment from template without overwriting an existing .env
if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
} else {
    Write-Host ".env already exists; keeping it unchanged."
}

# 2. Start full stack (PostgreSQL, Redis, MinIO, db-init, 3 services, 2 simulators, 5 outbox/result pollers, 4 workers, web UI)
docker compose up -d --build
# Open http://localhost:5173 (Live Local APIs mode) and http://127.0.0.1:9001 (MinIO Console)

# 3. Run all 5 mandatory assessment scenarios against isolated parikshahub_test DB
npx tsc
npm run scenarios

# 4. Run DLQ & seeded randomized invariant suites
npm run test:invariants
```

See [SOLUTION.md](./SOLUTION.md), [OPERATIONS.md](./OPERATIONS.md), and [LIMITATIONS.md](./LIMITATIONS.md) for architecture details and test boundaries.
