# ParikshaHub — Known Limitations & Honest Assessment Gaps

This document records verified boundaries between the current local implementation and full production scale/feature parity.

## 1. Scale & Performance Benchmarks
- **Scenario 2 & Scenario 4 use scaled-down local datasets**: Scenario 2 defaults to `24` applicants across `6` centres and `2` shifts (`SCENARIO2_APPLICANTS` / `SCENARIO2_SHIFTS`); Scenario 4 defaults to `12` candidates (`SCENARIO4_CANDIDATES`). Neither test proves 9-lakh (`900,000`) production throughput or latency under cluster load.
- **Sequential DB testing**: Integration and E2E suites reset a shared `parikshahub_test` PostgreSQL database and must run sequentially.

## 2. Unimplemented Components & Features
- **No Authentication, Session Management, or RBAC**: Express APIs (`application-service`, `examination-service`, `evaluation-service`) and simulators (`4101`, `4102`) are unauthenticated, use permissive CORS (`cors()`), and do not enforce candidate-vs-admin authorization or JWT/tenant isolation. Invariant 10 (cross-candidate auth/RBAC isolation) is **not** implemented or tested.
- **No Admit Card HTTP Lookup/Download Endpoint**: `admit-card-worker` writes generated PDFs to MinIO (`parikshahub-admit-cards`) and records metadata in `examination.AdmitCard`, and `AdmitCardGenerated` events are emitted, but `examination-service` does not expose an HTTP endpoint to fetch admit-card metadata or stream PDFs to candidates/frontend.
- **No `sms-vendor` / Notification Service or QR-Code Revocation**: Multi-channel notification deduplication (Invariant 8) and QR-code/admit-card revocation on seat re-allocation (Invariant 9) are outside currently implemented services and are not covered by tests.
- **Simulated Scanning & OMR Extraction**: `simulators/scanning-hub` generates synthetic PDFs containing a structured JSON answer payload, and `workers/scoring-worker` (`MockStructuredAnswerExtractor`) parses that JSON payload rather than performing optical mark recognition (OMR) image processing.
- **Simulated Payment Gateway**: `simulators/payment-gateway` keeps payment ledger state in process memory rather than PostgreSQL; restarting the simulator clears gateway-side status history (though reconciled payments already persisted in `public.Payment` remain intact).
- **Frontend Scope**: `apps/web` is an operational/assessment demo console wired strictly to existing backend APIs. Browser-triggered scenario execution covers the live HTTP happy-path flow only; fault-injection scenarios (`1`, `2`, `4`, `7`, `10`) and randomized invariant suites remain CLI-only (`npm run scenarios`, `npm run test:invariants`).

## 3. Scenario Runner Execution Model
- Scenarios `1`, `2`, `4`, `7`, and `10` instantiate real PostgreSQL pools/Prisma clients, Redis Streams, MinIO S3 clients, Express routers on ephemeral ports, and workers in a single Node process rather than driving separate Docker OS containers with `SIGKILL` chaos.
  - Scenario 2 invokes `AllocationProcessor.processPaymentCompleted` directly inside its loop (Redis Stream delivery for `AllocationWorker` is verified separately in `workers/allocation-worker/tests`).
  - Scenario 4 injects a mid-upload S3 error via a storage wrapper to force an unacknowledged PEL message before `worker2` restarts and runs `XAUTOCLAIM`.
  - Scenario 10 invokes `ScoringProcessor` and `ResultPublisher` directly (live Redis consumption for `ScoringWorker` is verified in Scenario 7 and `workers/scoring-worker/tests`).

## 4. Docker BuildKit Metadata Note
- When building from an uncached local image store on Windows Docker Desktop (`UseContainerdSnapshotter: true`), BuildKit (`load metadata`) hit an `auth.docker.io` `x509: certificate signed by unknown authority` TLS error against the outdated VM CA bundle, whereas `docker pull node:24-alpine` and `docker pull nginx:alpine` via Docker Engine succeeded with full TLS verification. Pre-pulling those two base images via `docker pull` resolved the cache and allowed `docker compose up -d --build` to compile and start all 19 ParikshaHub services cleanly.
