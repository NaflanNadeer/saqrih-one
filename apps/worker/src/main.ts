/**
 * Background worker process. It shares the API's code, database access and tenancy rules (ADR-002,
 * ADR-005), so the implementation lives in @saqrih/api (src/worker) and this app only launches it:
 * due reminders → in-app notifications and email, attachment malware scans, email delivery, and
 * import retention. Jobs are idempotent and run in a transaction scoped to the job's organisation.
 */
import { startWorker } from "@saqrih/api/dist/worker/main";

startWorker().catch((err: unknown) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.message : "unknown error"}\n`);
  process.exit(1);
});
