# ParikshaHub — Architecture & Engineering Solution

## 1. High-Level Architecture & Database Ownership

ParikshaHub follows service-owned data boundaries inside a shared PostgreSQL 16 cluster (separate PostgreSQL schemas) paired with Redis Streams and MinIO S3 storage:

| Domain / Service | PostgreSQL Schema | Owned Tables |
| :--- | :--- | :--- |
| Application Service & Payment Worker | `public` | `Candidate`, `Application`, `Payment`, `OutboxEvent`, `ProcessedEvent` |
| Examination Service, Allocation Worker, Admit Card Worker | `examination` | `Exam`, `ExamCentre`, `ExamCentreShift`, `SeatAllocation`, `AdmitCard`, `OutboxEvent`, `ProcessedEvent` |
| Scanning Hub Simulator | `scanning` | `ScanSubmission`, `OutboxEvent` |
| Evaluation Service & Scoring Worker | `evaluation` | `AnswerKeyVersion`, `AnswerKeyQuestion`, `AnswerSheetScore`, `ExamEvaluationConfig`, `ResultBatch`, `OutboxEvent`, `ProcessedEvent` |

Shared contracts and Redis messaging primitives live in `packages/shared` (`@parikshahub/shared`):
- Versioned Zod event schemas (`schemaVersion: 1`) with mandatory `eventId`, `eventType`, `traceId`, `occurredAt`, and `payload`.
- Deterministic stream mapping (`EVENT_STREAM_MAP` in `packages/shared/src/events/streams.ts`):
  - `parikshahub:events:applications` <- `ApplicationSubmitted`, `ApplicationValidated`
  - `parikshahub:events:payments` <- `PaymentRequested`, `PaymentCompleted`, `PaymentFailed`
  - `parikshahub:events:examinations` <- `ExamScheduled`, `AdmitCardGenerationRequested`, `AdmitCardGenerated`
  - `parikshahub:events:evaluations` <- `AnswerSheetUploaded`, `EvaluationRequested`, `AnswerSheetScored`, `ResultPublished`

## 2. Event Flow (End-to-End)

1. `POST /api/candidates` -> `POST /api/applications` commits `Application` + `OutboxEvent` (`ApplicationSubmitted`) atomically.
2. `POST /api/payments/request` validates `idempotencyKey` and commits `Payment (PENDING)` + `OutboxEvent` (`PaymentRequested`).
3. `application-outbox` publishes `PaymentRequested` to `parikshahub:events:payments`.
4. `payment-worker` calls Payment Gateway (`POST /api/payments/process`), transitions `Payment` (`COMPLETED` or `FAILED` on definitive failure; keeps `PENDING` on timeout/transient error), and atomically writes `PaymentCompleted` or `PaymentFailed` to `OutboxEvent`.
5. `allocation-worker` consumes `PaymentCompleted`, acquires row locks (`SELECT ... FOR UPDATE`), honours district preferences, accessibility requirements (allocating non-accessible centres first for general applicants so accessible capacity is preserved), and per-shift capacities with SQL `CHECK (0 <= allocatedCount <= capacity)`, creates `SeatAllocation`, and writes `AdmitCardGenerationRequested` to `examination.OutboxEvent`.
6. `admit-card-worker` consumes `AdmitCardGenerationRequested`, resolves candidate details (`HybridCandidateLookup`), generates a deterministic PDF, uploads it to MinIO (`admit-cards/<examId>/<applicationId>.pdf`) with SHA-256 checksum, persists `examination.AdmitCard`, and writes `AdmitCardGenerated` to outbox.
7. `scanning-hub` (`POST /api/scans`) validates `idempotencyKey`, uploads the scan to MinIO (`scans/<examId>/<allocationId>.<ext>`), inserts `ScanSubmission` + `OutboxEvent` (`AnswerSheetUploaded`), and `scanning-outbox` publishes to `parikshahub:events:evaluations`.
8. `scoring-worker` consumes `AnswerSheetUploaded`, downloads & parses the scan object, scores against `AnswerKeyVersion` / `AnswerKeyQuestion` (supporting multi-answer `acceptedAnswers`, `isDropped` unconditional full marks, negative marking, shift-specific papers, and deterministic normalization), and stores immutable `AnswerSheetScore` rows per key version.
9. `evaluation-results` (`ResultPublisher`) publishes `ResultBatch` + `ResultPublished` only when scored count >= `expectedAnswerSheetCount` and `publishAt` (if configured) is reached.

## 3. Reliability: Transactional Outbox, Idempotency, Retries & DLQ

- **Transactional Outbox**: Every state transition that triggers downstream work inserts into the service schema's `OutboxEvent` table in the same PostgreSQL transaction. Outbox pollers use `FOR UPDATE SKIP LOCKED` and exponential backoff (`attempts`, `nextAttemptAt`, `lastError`) on publish failure while preserving `eventId` and `traceId`.
- **Consumer & API Idempotency**:
  - HTTP `POST /api/payments/request` and `POST /api/scans` enforce unique `idempotencyKey` constraints (returning cached resource for matching target, `409` on payload mismatch).
  - `POST /api/payments/callback` and `POST /api/payments/:id/reconcile` share `applyGatewayStatusIdempotently`, ensuring duplicate/late callbacks emit zero duplicate payments or `PaymentCompleted` events.
  - All 4 workers persist `(eventId, consumerGroup)` inside `ProcessedEvent` within the same DB transaction as domain writes, plus domain unique constraints (`SeatAllocation(examId, applicationId)`, `AdmitCard(allocationId)`, `AnswerSheetScore(answerSheetId, answerKeyVersionId)`).
- **At-Least-Once Retries & XAUTOCLAIM Recovery**:
  - `RedisStreamConsumer` only `XACK`s after the worker handler succeeds (or dead-letters a permanent failure).
  - On startup and periodic recovery intervals, workers call `recoverStaleMessages()` (`XAUTOCLAIM`) to reclaim unacknowledged PEL messages from crashed worker instances.
- **Unified Dead-Letter Queue (`${stream}:dlq`)**:
  - Implemented centrally in `packages/shared/src/redis/consumer.ts` (`publishToDeadLetterAndAck()`).
  - Malformed Redis stream payloads and permanent domain errors (`PermanentGatewayError`, `PermanentPaymentError`, `PermanentAllocationError`, `InvalidAllocationError`, `PermanentScoringError`) — both during fresh reads and `XAUTOCLAIM` recovery — are published to `${stream}:dlq` with error class, message, and original raw fields, and only `XACK`ed after the DLQ `XADD` succeeds.

## 4. Five Mandatory Assessment Scenarios Covered

1. **Scenario 1 (`tests/scenarios/scenario1.ts`) — Payment callback failure and duplication**: Timeout (`504`) leaves `Payment` in `PENDING` and leaves Redis PEL retryable; two `COMPLETED` callbacks (including +1h late) + `POST /api/payments/:id/reconcile` settle idempotently to 1 `Payment`, 1 `PaymentCompleted` outbox/Redis event, and intact `traceId`.
2. **Scenario 2 (`tests/scenarios/scenario2.ts`) — Deterministic allocation (scaled-down local)**: Tests 3 district preferences, district+timestamp order, 100% accessibility satisfaction, zero centre/shift capacity overfills (`CHECK` + transactional locking), 1 seat per candidate, and byte-for-byte identical output upon reversed-input replay.
3. **Scenario 4 (`tests/scenarios/scenario4.ts`) — Admit-card worker crash and recovery (scaled-down local)**: Processes half a batch, kills worker, injects mid-upload failure leaving an unacked PEL message, restarts a new worker, recovers pending + remaining jobs via `XAUTOCLAIM`, and verifies 100% valid `%PDF-` SHA-256-verified objects in MinIO + `0` pending.
4. **Scenario 7 (`tests/scenarios/scenario7.ts`) — Interrupted and duplicated scanning upload**: Verifies failed upload (`503`) leaves `0` DB/MinIO artifacts, safe retry succeeds, duplicate batch returns `200 idempotent: true` with `3` total submissions/outbox events, and a corrupt MinIO scan payload routes to `${stream}:dlq` without blocking `3/3` valid sheets from scoring.
5. **Scenario 10 (`tests/scenarios/scenario10.ts`) — Revised answer key and re-scoring**: Preserves `v1` scores (`6`), applies `v2` (3 changed answers, multi-correct `acceptedAnswers`, 1 dropped question `isDropped: true` awarding `+1`, shift-specific papers), computes 2dp shift normalisation (`round2(((raw - shiftMean) / shiftStdDev) * overallStdDev + overallMean)`), and asserts question-level explanations via `/sheets/:answerSheetId/diff`.
