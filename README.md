# ParikshaHub — State Recruitment Examination Platform

<div align="center">

**Event-driven exam lifecycle**

[![Developer portfolio](https://img.shields.io/badge/Developer-Praveen%20Kumar-2563EB?style=for-the-badge&logo=github)](https://github.com/Praveenkumar798)
[![Demo](https://img.shields.io/badge/Hosted-Demo-0891B2?style=for-the-badge)](https://parikshahub-8pc7.onrender.com/)

Hosted link is documented for this project; current availability has not been verified.

</div>

## Architecture at a glance

```text
React UI → Application / Examination / Evaluation APIs → PostgreSQL outbox → Redis Streams → Workers → MinIO / scoring
```


ParikshaHub is an event-driven, decoupled recruitment examination platform covering the full exam lifecycle: candidate registration, exam applications, idempotent payment processing & reconciliation, deterministic seat allocation across districts/shifts/accessibility centres, PDF admit-card generation to S3-compatible storage (MinIO), simulated OMR answer-sheet scanning, and multi-version answer-key evaluation with negative marking, dropped questions, shift normalisation, and gated result publication.

## Architecture

| Component | Path | Host Port | Persistence / Stream |
| :--- | :--- | :---: | :--- |
| Demo Web Console (React + Vite / Nginx) | `apps/web` | `5173` | Calls live service & simulator APIs |
| Application Service | `services/application-service` | `4000` | PostgreSQL schema `public`, Redis (`parikshahub:events:applications`, `payments`) |
| Examination Service | `services/examination-service` | `4002` | PostgreSQL schema `examination`, Redis (`parikshahub:events:examinations`) |
| Evaluation Service | `services/evaluation-service` | `4003` | PostgreSQL schema `evaluation`, Redis (`parikshahub:events:evaluations`) |
| Payment Gateway Simulator | `simulators/payment-gateway` | `4101` | In-memory idempotency & status ledger |
| Scanning Hub Simulator | `simulators/scanning-hub` | `4102` | PostgreSQL schema `scanning`, MinIO bucket `parikshahub-answer-sheets` |
| Payment Worker | `workers/payment-worker` | — | Consumes `PaymentRequested`, calls Gateway Simulator |
| Allocation Worker | `workers/allocation-worker` | — | Consumes `PaymentCompleted`, allocates seats (`SELECT ... FOR UPDATE SKIP LOCKED`) |
| Admit Card Worker | `workers/admit-card-worker` | — | Consumes `AdmitCardGenerationRequested`, writes PDFs to MinIO (`parikshahub-admit-cards`) |
| Scoring Worker | `workers/scoring-worker` | — | Consumes `AnswerSheetUploaded`, scores against published Answer Key |
| Shared Contracts & Redis Streams | `packages/shared` | — | Zod v1 event envelopes + `RedisEventPublisher` + `RedisStreamConsumer` |
| PostgreSQL 16 (`parikshahub_postgres`) | `docker-compose.yml` | `5433` | Named volume `parikshahub_postgres_data` |
| Redis 7 Alpine (`parikshahub_redis`) | `docker-compose.yml` | `6379` | Named volume `parikshahub_redis_data` |
| MinIO S3 (`parikshahub_minio`) | `docker-compose.yml` | `9000` / `9001` | Named volume `parikshahub_minio_data` |

Background outbox & publication daemons included in Docker Compose:
- `application-outbox` (`services/application-service/src/outbox/worker.ts`)
- `examination-outbox` (`services/examination-service/src/outbox/worker.ts`)
- `evaluation-outbox` (`services/evaluation-service/src/outbox/worker.ts`)
- `evaluation-results` (`services/evaluation-service/src/results/worker.ts`)
- `scanning-outbox` (`simulators/scanning-hub/src/outboxWorker.ts`)

## Prerequisites

- Docker Engine & Docker Compose v2+
- Node.js 20+ (verified with Node v24.14.1) & npm 10+

## Quick Start (Clean Clone via Docker Compose)

1. Copy the environment template and set local credentials:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` to set `POSTGRES_USER`, `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, matching `DATABASE_URL`, `TEST_DATABASE_URL`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`.

2. Build and start the full stack (PostgreSQL, Redis, MinIO, schema/migration initializer, services, outbox workers, simulators, consumers, and web UI):
   ```bash
   docker compose up -d --build
   ```

3. Open the demo console and infrastructure UIs:
   - **Web Console**: `http://localhost:5173`
   - **MinIO Console**: `http://127.0.0.1:9001`

## Demo Data & Walkthrough Flow

Authentication is not implemented in the demo stack; no pre-seeded login accounts are required. To walk through the full flow in the Web UI (`http://localhost:5173`):
1. **System Health bar**: Verify Application, Examination, Evaluation, Payment Gateway, and Scanning Hub report healthy (and `(DB)` connected).
2. **Allocation & Admit Cards tab** (or **Admin Scenarios -> Run Live E2E Probe**): Create a `SCHEDULED` Exam and add District/Shift Centres (optionally accessible).
3. **Candidate & Payment tab**: Register a Candidate, submit an Application for the exam, request payment (`INR 500`), and click **Fetch Payment + Gateway Status** / **Reconcile via Gateway** as workers settle `PENDING` -> `COMPLETED`.
4. **Allocation & Admit Cards tab**: View the deterministic seat assignment, centre/shift/seat numbers, and deterministic MinIO admit-card key (`admit-cards/<examId>/<applicationId>.pdf`).
5. **Scanning & Evaluation tab**: Publish an Answer Key, upload a simulated scan to Scanning Hub for an allocated seat, and inspect scored sheets or version diffs after revising the key.

## Test & Scenario Commands

> **Important:** Scenario and invariant suites isolate state using `parikshahub_test` and `TRUNCATE` test tables between runs. **Always run suites sequentially**, never in parallel.

```bash
# 1. Install workspace dependencies (first time on host)
npm ci
# Also run npm ci inside packages/shared, services/*, simulators/*, workers/*, apps/web if running outside Docker

# 2. TypeScript check on root E2E/invariant tests
npx tsc

# 3. Five mandatory assessment E2E scenarios
npm run scenario:1
npm run scenario:2
npm run scenario:4
npm run scenario:7
npm run scenario:10
npm run scenarios

# 4. DLQ consistency & seeded randomized invariant suites
npm run test:invariants

# 5. Web UI lint & build
npm --prefix apps/web run lint
npm --prefix apps/web run build
```

Per-workspace regression test suites (run sequentially):
- `packages/shared`, `services/application-service`, `simulators/payment-gateway`, `workers/payment-worker`, `services/examination-service`, `workers/allocation-worker`, `workers/admit-card-worker`, `simulators/scanning-hub`, `services/evaluation-service`, `workers/scoring-worker`: `npm test` inside each directory.

## HTTP API Endpoints

### Application Service (`http://localhost:4000`)
- `GET /health` — Service health
- `GET /health/db` — PostgreSQL connectivity check
- `POST /api/candidates` — Register candidate (`fullName`, `email`, optional `phone`)
- `POST /api/applications` — Submit application + transactional `ApplicationSubmitted` outbox event
- `GET /api/applications/:id` — Retrieve application, candidate, and payment history
- `POST /api/payments/request` — Create `PENDING` payment with `idempotencyKey` + `PaymentRequested` outbox event
- `POST /api/payments/callback` — Idempotent payment gateway callback settlement
- `POST /api/payments/:id/reconcile` — Reconcile pending payment against Payment Gateway status query
- `GET /api/payments/:id` — Retrieve payment record

### Examination Service (`http://localhost:4002`)
- `GET /health`, `GET /health/db`
- `POST /api/exams` — Create exam (writes `ExamScheduled` outbox event when `SCHEDULED`)
- `GET /api/exams` — List exams, centres, total capacities, and allocated counts
- `GET /api/exams/:id` — Get single exam with centres
- `POST /api/exams/:examId/centres` — Add centre (`district`, `accessibilitySupported`, `capacity`, `shifts`)
- `GET /api/exams/:examId/centres` — List centres & shifts for an exam
- `GET /api/exams/:examId/allocations` — List seat allocations with centre metadata

### Evaluation Service (`http://localhost:4003`)
- `GET /health`, `GET /health/db`
- `POST /api/evaluations/exams/:examId/answer-keys` — Publish immutable answer key version (`shiftNumber`, `acceptedAnswers`, `isDropped`, marks)
- `GET /api/evaluations/exams/:examId/answer-keys` — List all answer key versions (including `SUPERSEDED`)
- `GET /api/evaluations/exams/:examId/answer-keys/:version` — Fetch specific key version
- `PUT /api/evaluations/exams/:examId/config` — Configure `expectedAnswerSheetCount` and optional `publishAt` gate
- `GET /api/evaluations/exams/:examId/status` — Evaluation & publication progress summary
- `GET /api/evaluations/exams/:examId/results` — Result batch status and scores
- `POST /api/evaluations/exams/:examId/normalise` — Compute 2dp shift normalisation scores for a key version
- `GET /api/evaluations/sheets/:answerSheetId` — Retrieve scores for an answer sheet across key versions
- `GET /api/evaluations/sheets/:answerSheetId/diff` — Question-level diff & score delta between latest two key versions

### Simulators (`4101`, `4102`)
- **Payment Gateway (`4101`)**: `GET /health`, `POST /api/payments/process` (supports `SUCCESS`, `FAIL`, `TIMEOUT`), `GET /api/payments/:paymentId/status`
- **Scanning Hub (`4102`)**: `GET /health`, `POST /api/scans` (stores PDF/image in MinIO + `AnswerSheetUploaded` outbox event; supports `simulatedOutcome: "FAIL"`)


## Review checklist

- Use synthetic demo data and environment variables for credentials.
- Run the documented setup and tests before deploying changes.
- Review dependency vulnerabilities and access controls before public deployment.
- Capture screenshots from a running instance for future documentation.

## Event-driven system diagram

```mermaid
flowchart LR
 UI[React console] --> API[Application API]
 API --> DB[(PostgreSQL outbox)]
 DB --> RS[Redis Streams]
 RS --> PW[Payment worker]
 RS --> AW[Allocation worker]
 RS --> CW[Admit card worker]
 CW --> S3[(MinIO)]
 RS --> SW[Scoring worker]
 SW --> EV[Evaluation service]
```

Conceptual architecture; see the component table for service boundaries and setup.
