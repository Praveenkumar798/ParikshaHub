# ParikshaHub — Operations Runbook

## 1. Environment Configuration & Port Map

Copy `.env.example` to `.env` before starting any container or local process:
```bash
cp .env.example .env
```

Reserved host ports (chosen to avoid conflicts with `humanlegacy_frontend:3000`, `humanlegacy_postgres:5432`, `humanlegacy_backend:8000`):
- `5433` — PostgreSQL 16 (`parikshahub_postgres`)
- `6379` — Redis 7 (`parikshahub_redis`)
- `9000` / `9001` — MinIO S3 API & Console (`parikshahub_minio`)
- `4000` — `application-service`
- `4002` — `examination-service`
- `4003` — `evaluation-service`
- `4101` — `payment-gateway` simulator
- `4102` — `scanning-hub` simulator
- `5173` — `apps/web` console

## 2. Startup & Shutdown

**Start full stack in Docker:**
```bash
docker compose up -d --build
```
`parikshahub_db_init` automatically creates schemas (`examination`, `evaluation`, `scanning`), runs `prisma migrate deploy` across all three Prisma services, creates the `scanning` schema tables, and creates the `parikshahub-admit-cards` and `parikshahub-answer-sheets` MinIO buckets before application services and workers start.

**Graceful stop (preserves databases & named volumes):**
```bash
docker compose stop
```
Avoid `docker compose down -v` unless you intentionally want to wipe `parikshahub_postgres_data`, `parikshahub_redis_data`, and `parikshahub_minio_data`.

## 3. Health Checks

- Service readiness:
  - `GET http://localhost:4000/health` and `GET http://localhost:4000/health/db`
  - `GET http://localhost:4002/health` and `GET http://localhost:4002/health/db`
  - `GET http://localhost:4003/health` and `GET http://localhost:4003/health/db`
  - `GET http://localhost:4101/health`
  - `GET http://localhost:4102/health`
- Infrastructure health:
  ```bash
  docker ps --format "table {{.Names}}\t{{.Ports}}\t{{.Status}}"
  docker exec parikshahub_redis redis-cli ping
  docker exec parikshahub_postgres pg_isready -U pariksha_user -d parikshahub
  ```

## 4. Worker Scaling & Crash Recovery

### Horizontal Scaling
Each worker reads via a shared Redis consumer group (`PAYMENT_CONSUMER_GROUP`, `ALLOCATION_CONSUMER_GROUP`, `ADMIT_CARD_CONSUMER_GROUP`, `SCORING_CONSUMER_GROUP`). When running additional replicas, assign each replica a unique consumer name (`*_CONSUMER_NAME`, e.g., `admit-card-worker-2`):
```bash
docker compose up -d --scale admit-card-worker=2
```
All DB allocation/scoring paths use row locks and unique constraints, so scaling consumers within a group does not cause duplicate seats, duplicate admit cards, or double scoring. *(Note: Outbox pollers use `FOR UPDATE SKIP LOCKED` so multiple outbox instances also operate safely, though a single replica suffices for local throughput.)*

### Crash Recovery & Pending Entries (`XAUTOCLAIM`)
If a worker terminates after reading from Redis but before acknowledging (`XACK`), messages stay in the stream's Pending Entries List (PEL):
- Inspect pending entries:
  ```bash
  docker exec parikshahub_redis redis-cli XPENDING parikshahub:events:examinations admit-card-worker-group
  ```
- Any active worker in the group reclaims idle entries older than `*_RECOVERY_IDLE_MS` (default `30000` ms) automatically via `RedisStreamConsumer.recoverStaleMessages()` (`XAUTOCLAIM`).

### Dead-Letter Queue (DLQ) Inspection
Permanent domain errors and malformed stream envelopes are moved to `<stream>:dlq` (`parikshahub:events:payments:dlq`, `parikshahub:events:examinations:dlq`, `parikshahub:events:evaluations:dlq`):
```bash
docker exec parikshahub_redis redis-cli XLEN parikshahub:events:evaluations:dlq
docker exec parikshahub_redis redis-cli XRANGE parikshahub:events:evaluations:dlq - + COUNT 10
```

## 5. Logs & Troubleshooting

- View container logs:
  ```bash
  docker compose logs -f --tail=100 application-service payment-worker allocation-worker admit-card-worker scoring-worker
  ```
- **Stuck `PENDING` payments**: Check `application-outbox` and `payment-worker` logs; verify `PAYMENT_GATEWAY_URL` is reachable (`http://payment-gateway:4101` inside Docker, `http://127.0.0.1:4101` on host), or trigger `POST /api/payments/:id/reconcile`.
- **Database connection failure in Docker vs Host**: Host CLI tools/tests must connect to `localhost:5433`, `localhost:6379`, and `http://127.0.0.1:9000`. Containers inside Docker Compose override those to `postgres:5432`, `redis:6379`, and `http://minio:9000`.
- **Test DB race condition**: Never run two test commands (`npm run scenarios`, `npm run test:invariants`, `npm test`) simultaneously; they share `parikshahub_test` and `TRUNCATE` tables between test cases.
