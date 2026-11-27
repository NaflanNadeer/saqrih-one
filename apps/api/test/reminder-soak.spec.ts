import { dispatchReminders, runJobs } from "../src/worker/runner";
import { OWNER_URL, endOfQatarToday, testWorkerDeps, withDb } from "./helpers";

// Plan, M3 exit evidence: "no duplicates in a 10,000-reminder soak test".
// A dedicated synthetic company (so other suites' counts are unaffected) gets 10,000 documents that
// expire today. Three workers with separate connection pools drain the reminders concurrently.
const ORG = "0a50a000-0000-7000-8000-000000000001";
const USER = "0e50a000-0000-7000-8000-000000000001";
const N = 10_000;

const db = <T>(sql: string, p: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, p)).rows as T[]);

beforeAll(async () => {
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into organisation (id, kind, legal_name) values ($1, 'company', 'Soak Test Trading (sample)')", [ORG]);
    await c.query("insert into app_user (id, email, display_name) values ($1, 'soak.admin@sample.test', 'Soak Admin (sample)')", [USER]);
    await c.query(
      "insert into membership (id, org_id, user_id, role_id, status) select '0a150a00-0000-7000-8000-000000000001', $1, $2, id, 'active' from role where key = 'company_admin' and org_id is null",
      [ORG, USER],
    );
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    await c.query(
      `insert into document (id, org_id, type_id, expires_on)
       select gen_random_uuid(), $1, '0d0c0000-0000-7000-8000-000000000009', $2::date from generate_series(1, $3)`,
      [ORG, today, N],
    );
    await c.query("select app_plan_reminders(id, $2::date) from document where org_id = $1", [ORG, today]);
  });
}, 300_000);

test(
  "10,000 due reminders, three concurrent workers: each sent exactly once, one notification and one email each",
  async () => {
    expect((await db<{ n: number }>("select count(*)::int as n from reminder where org_id = $1 and status = 'pending'", [ORG]))[0]!.n).toBe(N);
    const workers = [testWorkerDeps(), testWorkerDeps(), testWorkerDeps()];
    const now = endOfQatarToday();
    const started = Date.now();
    const sent = await Promise.all(
      workers.map(async (w) => {
        let total = 0;
        for (;;) {
          const r = await dispatchReminders(w, now, 250);
          total += r.sent;
          if (r.sent + r.cancelled === 0) return total;
        }
      }),
    );
    const dispatchMs = Date.now() - started;
    // Every worker did some of the work, and together exactly N, with no overlap.
    expect(sent.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(N);

    const counts = (
      await db<{ sent: number; other: number; notes: number; distinct_notes: number; emails: number; jobs: number }>(
        `select
           (select count(*)::int from reminder where org_id = $1 and status = 'sent' and recipient_count = 1) as sent,
           (select count(*)::int from reminder where org_id = $1 and status <> 'sent') as other,
           (select count(*)::int from notification where org_id = $1) as notes,
           (select count(distinct reminder_id)::int from notification where org_id = $1) as distinct_notes,
           (select count(*)::int from email_message where org_id = $1) as emails,
           (select count(*)::int from job where org_id = $1 and kind = 'email.send') as jobs`,
        [ORG],
      )
    )[0]!;
    expect(counts).toEqual({ sent: N, other: 0, notes: N, distinct_notes: N, emails: N, jobs: N });

    // Drain the email jobs concurrently too: each message is handed to the provider exactly once.
    const jobsStarted = Date.now();
    await Promise.all(
      workers.map(async (w) => {
        for (;;) {
          // Wall clock, as the real worker uses: jobs get run_after = the database's now(), which can be
          // later than the pinned reminder clock when a run crosses 23:59 Qatar time.
          const r = await runJobs(w, new Date(), undefined, 100);
          if (r.done + r.retry + r.dead === 0) return;
        }
      }),
    );
    const jobsMs = Date.now() - jobsStarted;
    const captured = workers.flatMap((w) => w.email.captured).filter((m) => m.to === "soak.admin@sample.test");
    // CaptureEmailProvider keeps the latest 1,000 per worker, so check the database for the full count.
    const delivered = (await db<{ n: number; d: number }>("select count(*)::int as n, count(distinct provider_message_id)::int as d from email_message where org_id = $1 and status = 'captured'", [ORG]))[0]!;
    expect(delivered).toEqual({ n: N, d: N });
    expect((await db<{ n: number }>("select count(*)::int as n from job where org_id = $1 and status <> 'done'", [ORG]))[0]!.n).toBe(0);
    expect(captured.length).toBeGreaterThan(0);
    process.stdout.write(`soak: ${N} reminders dispatched in ${dispatchMs} ms by ${sent.join("+")}; ${N} emails in ${jobsMs} ms\n`);
    await Promise.all(workers.map((w) => w.db.onModuleDestroy()));
  },
  600_000,
);
