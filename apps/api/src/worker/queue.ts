import type { PoolClient } from "pg";
import type { DbService } from "../db/db.service";

/**
 * Postgres job queue (ADR-005, amended in M3). Enqueueing happens inside the caller's tenant
 * transaction, so a job exists if and only if the change that needs it was committed.
 */
export interface ClaimedJob {
  id: string;
  org_id: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

/** Inserts a job unless one with the same idempotency key already exists for this org. */
export async function enqueue(
  c: PoolClient,
  orgId: string,
  kind: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
): Promise<void> {
  await c.query(
    `insert into job (org_id, kind, payload, idempotency_key) values ($1, $2, $3, $4)
     on conflict (org_id, idempotency_key) do nothing`,
    [orgId, kind, JSON.stringify(payload), idempotencyKey],
  );
}

/** Claims up to `limit` ready jobs across all orgs (SECURITY DEFINER; FOR UPDATE SKIP LOCKED). */
export async function claimJobs(db: DbService, now: Date, limit: number): Promise<ClaimedJob[]> {
  return db.run({ userId: "", orgId: null }, async (c) => (await c.query<ClaimedJob>("select * from app_claim_jobs($1, $2)", [now, limit])).rows);
}

export async function completeJob(db: DbService, job: ClaimedJob, now: Date): Promise<void> {
  await db.run({ userId: "", orgId: job.org_id }, (c) =>
    c.query("update job set status = 'done', finished_at = $3, locked_until = null, last_error = null where org_id = $1 and id = $2 and status = 'running'", [
      job.org_id,
      job.id,
      now,
    ]),
  );
}

/** Exponential backoff: 10 s, 20 s, 40 s … capped at 1 hour. After max_attempts the job is dead-lettered. */
export function backoffMs(attempts: number): number {
  return Math.min(10_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

export async function failJob(db: DbService, job: ClaimedJob, now: Date, code: string): Promise<"retry" | "dead"> {
  const dead = job.attempts >= job.max_attempts;
  await db.run({ userId: "", orgId: job.org_id }, (c) =>
    c.query(
      `update job set status = $3, run_after = $4, locked_until = null, last_error = $5, finished_at = $6
        where org_id = $1 and id = $2 and status = 'running'`,
      [job.org_id, job.id, dead ? "dead" : "queued", new Date(now.getTime() + backoffMs(job.attempts)), code.slice(0, 200), dead ? now : null],
    ),
  );
  return dead ? "dead" : "retry";
}

/** "Today" in Qatar (UTC+3, no daylight saving), as YYYY-MM-DD. Reminders are planned in Qatar days. */
export function qatarToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}
