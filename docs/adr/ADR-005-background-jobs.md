# ADR-005: Background jobs and schedules

Status: Accepted. **Amended in M3:** Postgres is the transport as well as the source of truth. Redis/BullMQ is deferred.

## Context
Reminders must fire even if no one opens the app. They must survive restarts, never send twice, and be re-planned when an expiry date changes.

## Decision
- **Postgres is the source of truth.**
  - Each reminder is a `reminder` row, unique on `(document_id, expires_on, offset_days)`; that key is the dedupe key.
  - Each job is a `job` row, unique on `(org_id, idempotency_key)`.
- **Planning.** `app_plan_reminders(document, today)` runs in the same transaction as every document write.
  - Pending reminders for an old expiry date, or for an archived document, are cancelled.
  - New points are inserted with `ON CONFLICT DO NOTHING`.
  - Offsets already in the past are skipped. A document already inside every window gets one reminder today.
  - Reminders fire at 08:00 Asia/Qatar.
- **Claiming (M3 change).** Workers claim work directly from Postgres with `FOR UPDATE SKIP LOCKED`, through two `SECURITY DEFINER` functions: `app_claim_jobs` and `app_claim_due_reminders`.
  - Those functions only return ids and kinds. All real work then runs in a transaction scoped to the row's `org_id`, under the same RLS as the API.
  - A crashed worker's claim expires (jobs after 5 minutes, reminders after 10) and the row is retried.
- **Delivery.** A due reminder creates one in-app notification and one queued email per recipient, deduped on `(reminder_id, user_id)`. Recipients are active members holding `document.write`. Each email is sent by an `email.send` job.
- **Retries** back off at 10 s × 2^(attempt−1), capped at 1 hour. After `max_attempts` (default 5) a job becomes `dead`, the dead-letter state.
- **Message status.** A message counts as delivered only when a provider confirms it.
  - The development provider records each message as `captured` and sends nothing.
  - `accepted` means a real provider took the message.
  - No "delivered" state is set in M3.
- **Process.** The worker runs `node apps/worker/dist/main.js`. The code lives in `apps/api/src/worker`, so it shares database access and tenancy rules with the API. One pass covers due reminders, then up to 50 jobs, then import retention.

## Why Postgres instead of Redis + BullMQ for now
- The development machine has no Redis, and the owner prefers not to install system services.
- At MVP volume (thousands of reminders a day), a SKIP LOCKED queue in Postgres is a well-established pattern. Every guarantee comes from rows and unique keys that already had to exist.
- With BullMQ, Redis would be a second system that can lose or duplicate work, which we would then have to reconcile.

## Consequences
- One less moving part. Losing a worker loses no work.
- Polling interval (`WORKER_POLL_MS`, default 2 s) plus pass size bounds latency. With today's sizes, a large batch of due emails drains over a few passes.
- **Revisit** when queue throughput, delayed jobs with fine timing, or fan-out across many worker hosts need Redis. The claim/complete/fail functions in `apps/api/src/worker/queue.ts` are the seam where a BullMQ transport would go.
- The definer claim functions are callable by the app role, which the API also uses. A separate worker role is a hardening item for M5.
