import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { dispatchReminders, runJobs } from "../src/worker/runner";
import { inDays, qToday, APP_URL, OWNER_URL, endOfQatarToday, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M8.2: renewal-report emails (made by the worker from the in-app notification) and per-person email
// preferences, honoured by every email the worker makes. In-app notifications are always on.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let a: string;
let worker: { id: string; employeeId: string; email: string };
let doc: string;
const QID = "0d0c0000-0000-7000-8000-000000000001";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const ALL_ON = { emailDocumentExpiry: true, emailCaseUpdates: true, emailRenewals: true };
const deps = testWorkerDeps();

async function drain() {
  for (let i = 0; i < 1000; i++) {
    const r = await runJobs(deps, new Date());
    if (r.done + r.retry + r.dead === 0) return;
  }
}
const mailTo = (to: string) => deps.email.captured.filter((m) => m.to === to);

async function hrDoc(employeeId: string, expiresOn: string) {
  const r = await http.post(`/orgs/${a}/documents`).set(bearer(await tokenFor(s, "A", "hr_manager"))).send({ typeId: QID, employeeId, expiresOn });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

beforeAll(async () => {
  s = loadSeed();
  a = orgId(s, "A");
  ({ app, http } = await startApp());
  const e = s.employees.filter((x) => x.orgKey === "A")[8]!;
  const id = uuidv7();
  const email = `pref-${id.slice(-6)}@sample.test`;
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [id, email, e.fullName]);
    await c.query(
      "insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where key = 'employee_self' and org_id is null), 'active')",
      [uuidv7(), a, id],
    );
    await c.query("update employee set user_id = $2 where id = $1", [e.id, id]);
  });
  worker = { id, employeeId: e.id, email };
  doc = await hrDoc(e.id, inDays(20));
  await drain(); // start from an empty queue
});
afterAll(async () => {
  // Leave the shared database as other suites expect: HR receives every email.
  await withDb(OWNER_URL, (c) => c.query("delete from notification_preference where user_id = $1", [user(s, "A", "hr_manager").id]));
  await drain();
  await app.close();
});

describe("M8.2 email preferences API", () => {
  test("default is every email on; a person sets their own; invalid bodies are 400; the change is audited", async () => {
    const t = await token(worker.id, a);
    expect((await http.get(`/orgs/${a}/notifications/preferences`).set(bearer(t))).body).toEqual(ALL_ON);
    expect((await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send({ emailRenewals: false })).status).toBe(400);
    expect((await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send({ ...ALL_ON, extra: 1 })).status).toBe(400);
    const r = await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send({ ...ALL_ON, emailCaseUpdates: false });
    expect(r.body).toEqual({ ...ALL_ON, emailCaseUpdates: false });
    expect((await http.get(`/orgs/${a}/notifications/preferences`).set(bearer(t))).body).toEqual({ ...ALL_ON, emailCaseUpdates: false });
    // Someone else's preferences are untouched.
    expect((await http.get(`/orgs/${a}/notifications/preferences`).set(bearer(await tokenFor(s, "A", "hr_manager")))).body).toEqual(ALL_ON);
    const audited = await withDb(OWNER_URL, async (c) =>
      (await c.query("select 1 from audit_event where action = 'notification.preferences_update' and actor_user_id = $1", [worker.id])).rowCount,
    );
    expect(audited).toBeGreaterThan(0);
    await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send(ALL_ON);
  });
});

describe("M8.2 renewal emails", () => {
  test("submitted → HR is emailed; decided → the worker is emailed; neither email carries the note or the reason", async () => {
    const hrEmail = user(s, "A", "hr_manager").email;
    const before = mailTo(hrEmail).length;
    const t = await token(worker.id, a);
    const r = await http.post(`/orgs/${a}/self/documents/${doc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(400), note: "NOTE-7731 private" });
    expect(r.status).toBe(201);
    await drain();
    const toHr = mailTo(hrEmail).slice(before);
    expect(toHr.some((m) => m.subject.startsWith("Renewal report to review"))).toBe(true);
    expect(JSON.stringify(toHr)).not.toContain("NOTE-7731");

    const hr = await tokenFor(s, "A", "hr_manager");
    expect((await http.post(`/orgs/${a}/renewal-submissions/${r.body.id}/reject`).set(bearer(hr)).send({ reason: "REASON-5512 bring the card" })).status).toBe(200);
    await drain();
    const toWorker = mailTo(worker.email);
    expect(toWorker).toHaveLength(1);
    expect(toWorker[0]!.subject).toMatch(/renewal report was rejected/);
    expect(JSON.stringify(toWorker)).not.toContain("REASON-5512");
    // Exactly one email per notification, even if the job ran twice.
    const dupes = await withDb(OWNER_URL, async (c) =>
      (await c.query("select notification_id from email_message where notification_id is not null group by notification_id having count(*) > 1")).rowCount,
    );
    expect(dupes).toBe(0);
  });

  test("a worker who turns renewal emails off still gets the in-app notification, but no email", async () => {
    const t = await token(worker.id, a);
    await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send({ ...ALL_ON, emailRenewals: false });
    const r = await http.post(`/orgs/${a}/self/documents/${doc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(410) });
    expect(r.status).toBe(201);
    expect((await http.post(`/orgs/${a}/renewal-submissions/${r.body.id}/accept`).set(bearer(await tokenFor(s, "A", "hr_manager")))).status).toBe(200);
    await drain();
    const rows = await withDb(OWNER_URL, async (c) =>
      (
        await c.query(
          `select n.id, (select count(*)::int from email_message e where e.notification_id = n.id) as emails
             from notification n where n.user_id = $1 and n.renewal_submission_id = $2 and n.kind = 'renewal.reviewed'`,
          [worker.id, r.body.id],
        )
      ).rows,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].emails).toBe(0);
    expect(mailTo(worker.email)).toHaveLength(1); // only the earlier rejection
    await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(t)).send(ALL_ON);
  });
});

describe("M8.2 preferences apply to reminder emails", () => {
  test("HR turns expiry emails off: HR still gets the in-app reminder, the worker still gets the email", async () => {
    const hrId = user(s, "A", "hr_manager").id;
    await http.put(`/orgs/${a}/notifications/preferences`).set(bearer(await tokenFor(s, "A", "hr_manager"))).send({ ...ALL_ON, emailDocumentExpiry: false });
    const d = await hrDoc(worker.employeeId, qToday());
    for (let i = 0; i < 20; i++) {
      await dispatchReminders(deps, endOfQatarToday(), 500);
      const left = await withDb(OWNER_URL, async (c) =>
        (await c.query("select 1 from reminder where document_id = $1 and status in ('pending', 'processing') and due_at <= $2", [d, endOfQatarToday()])).rowCount,
      );
      if (!left) break;
    }
    await drain();
    const [notified, emailed] = await withDb(OWNER_URL, async (c) => [
      (await c.query("select user_id from notification where document_id = $1 and kind = 'document.expiry'", [d])).rows.map((x) => x.user_id as string),
      (await c.query("select e.user_id from email_message e join reminder r on r.id = e.reminder_id where r.document_id = $1", [d])).rows.map((x) => x.user_id as string),
    ]);
    expect(notified).toEqual(expect.arrayContaining([hrId, worker.id]));
    expect(emailed).toContain(worker.id);
    expect(emailed).not.toContain(hrId);
  });

  test("database: preferences are own-row only, and a worker sees none of the company's email outbox", async () => {
    const hrId = user(s, "A", "hr_manager").id;
    await withDb(APP_URL, async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [worker.id, a]);
      await expect(c.query("insert into notification_preference (org_id, user_id, email_renewals) values ($1, $2, false)", [a, hrId])).rejects.toThrow(/row-level security/);
      await c.query("rollback");
      await c.query("begin");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [worker.id, a]);
      const others = await c.query("select 1 from email_message where user_id <> $1", [worker.id]);
      expect(others.rowCount).toBe(0);
      await c.query("rollback");
    });
    const companyHasMail = await withDb(OWNER_URL, async (c) => (await c.query("select 1 from email_message where org_id = $1 and user_id <> $2 limit 1", [a, worker.id])).rowCount);
    expect(companyHasMail).toBe(1); // so the zero above is the policy, not an empty table
  });
});
