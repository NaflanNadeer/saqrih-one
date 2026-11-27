import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { EICAR } from "../src/platform/providers";
import { type JobHandler, JobError, runJobs, runOnce } from "../src/worker/runner";
import { LOG_FILE, OWNER_URL, STORAGE_DIR, endOfQatarToday, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, withDb, type Seed } from "./helpers";

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let deps: ReturnType<typeof testWorkerDeps>;

const QID = "0d0c0000-0000-7000-8000-000000000001";

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  deps = testWorkerDeps();
});
afterAll(async () => {
  await deps.db.onModuleDestroy();
  await app.close();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const qToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.parse(`${qToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const db = <T>(sql: string, p: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, p)).rows as T[]);
const emp = (org: string, i: number) => s.employees.filter((e) => e.orgKey === org)[i]!;
const binary = (req: ReturnType<typeof http.get>) =>
  req.buffer(true).parse((res, cb) => {
    const parts: Buffer[] = [];
    res.on("data", (d: Buffer) => parts.push(d));
    res.on("end", () => cb(null, Buffer.concat(parts)));
  });

async function newDoc(org: string, i: number, expiresOn: string, number?: string) {
  const r = await http
    .post(`/orgs/${orgId(s, org)}/documents`)
    .set(bearer(await tokenFor(s, org, "hr_manager")))
    .send({ typeId: QID, employeeId: emp(org, i).id, expiresOn, ...(number ? { number } : {}) });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

/**
 * Runs job passes until the queue has nothing ready (a pass handles at most 50 jobs). Defaults to the
 * wall clock: new jobs get run_after = the database's now(), which can be later than a pinned
 * end-of-day reminder clock when the suite runs across 23:59 Qatar time.
 */
async function drain(now = new Date()) {
  let total = 0;
  for (;;) {
    const r = await runJobs(deps, now);
    total += r.done;
    if (r.done + r.retry + r.dead === 0) return total;
  }
}

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n% synthetic test document\n"), Buffer.from("Passport scan placeholder SAMPLE-ONLY\n%%EOF\n")]);

describe("attachments: quarantine, scan, user-bound download", () => {
  test("a clean PDF is quarantined until scanned, then downloadable only by the user the link was issued to", async () => {
    const a = orgId(s, "A");
    const docId = await newDoc("A", 5, inDays(300));
    const hr = await tokenFor(s, "A", "hr_manager");
    const up = await http.post(`/orgs/${a}/documents/${docId}/attachments`).set(bearer(hr)).set("Content-Type", "application/pdf").set("X-File-Name", "qid%20scan.pdf").send(PDF);
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ scanStatus: "pending", contentType: "application/pdf", sizeBytes: PDF.length, fileName: "qid scan.pdf" });

    // Stored encrypted: the blob on disk never contains the plaintext.
    const blob = readFileSync(join(STORAGE_DIR, "org", a, "att", up.body.id));
    expect(blob.includes(Buffer.from("Passport scan placeholder"))).toBe(false);

    const early = await http.post(`/orgs/${a}/documents/${docId}/attachments/${up.body.id}/download-link`).set(bearer(hr));
    expect([early.status, early.body.error, early.body.scanStatus]).toEqual([409, "not_available", "pending"]);

    const pass = await drain();
    expect(pass).toBeGreaterThanOrEqual(1);
    const link = await http.post(`/orgs/${a}/documents/${docId}/attachments/${up.body.id}/download-link`).set(bearer(hr));
    expect(link.status).toBe(200);
    expect(Date.parse(link.body.expiresAt) - Date.now()).toBeLessThanOrEqual(300_000);

    const got = await binary(http.get(link.body.url).set(bearer(hr)));
    expect(got.status).toBe(200);
    expect(got.headers["content-type"]).toMatch(/application\/pdf/);
    expect(got.headers["content-disposition"]).toBe('attachment; filename="document.pdf"');
    expect((got.body as Buffer).equals(PDF)).toBe(true);

    // Same link, other people: not even an existence signal.
    const pro = await tokenFor(s, "A", "pro_officer"); // has document.file.read, but the link is not theirs
    expect((await http.get(link.body.url).set(bearer(pro))).status).toBe(404);
    expect((await http.get(link.body.url).set(bearer(await tokenFor(s, "B", "company_admin")))).status).toBe(404);
    expect((await http.get(link.body.url)).status).toBe(401);
    const [payload, sig] = (link.body.url as string).slice("/files/".length).split(".");
    expect((await http.get(`/files/${payload}.${sig!.slice(0, -2)}AA`).set(bearer(hr))).status).toBe(404);
  });

  test("access revoked after the link was issued: the download fails on the next request", async () => {
    const a = orgId(s, "A");
    const docId = await newDoc("A", 6, inDays(300));
    const victim = user(s, "A", "pro_officer", 1);
    const t = await token(victim.id, a);
    const up = await http.post(`/orgs/${a}/documents/${docId}/attachments`).set(bearer(t)).set("Content-Type", "application/pdf").send(PDF);
    await drain();
    const link = await http.post(`/orgs/${a}/documents/${docId}/attachments/${up.body.id}/download-link`).set(bearer(t));
    expect(link.status).toBe(200);
    await db("update membership set status = 'suspended' where org_id = $1 and user_id = $2", [a, victim.id]);
    try {
      expect((await http.get(link.body.url).set(bearer(t))).status).toBe(404);
    } finally {
      await db("update membership set status = 'active' where org_id = $1 and user_id = $2", [a, victim.id]);
    }
  });

  test("an infected file is never released and its blob is deleted; roles without document.file.read cannot get links", async () => {
    const a = orgId(s, "A");
    const docId = await newDoc("A", 7, inDays(300));
    const hr = await tokenFor(s, "A", "hr_manager");
    const infected = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(EICAR)]);
    const up = await http.post(`/orgs/${a}/documents/${docId}/attachments`).set(bearer(hr)).set("Content-Type", "application/pdf").send(infected);
    expect(up.status).toBe(201);
    await drain();
    const list = await http.get(`/orgs/${a}/documents/${docId}/attachments`).set(bearer(hr));
    expect(list.body.items[0].scanStatus).toBe("infected");
    expect(() => statSync(join(STORAGE_DIR, "org", a, "att", up.body.id))).toThrow();
    const link = await http.post(`/orgs/${a}/documents/${docId}/attachments/${up.body.id}/download-link`).set(bearer(hr));
    expect([link.status, link.body.scanStatus]).toEqual([409, "infected"]);
    expect((await http.post(`/orgs/${a}/documents/${docId}/attachments/${up.body.id}/download-link`).set(bearer(await tokenFor(s, "A", "finance")))).status).toBe(403);
    const audit = await db<{ outcome: string }>("select outcome from audit_event where action = 'attachment.scan' and resource_id = $1", [up.body.id]);
    expect(audit).toEqual([{ outcome: "denied" }]);
  });

  test.each([
    ["an executable renamed .pdf", Buffer.from("MZ\x90\x00 fake exe"), "application/pdf", 415],
    ["an HTML file declared as PNG", Buffer.from("<html><script>alert(1)</script>"), "image/png", 415],
    ["a file over 10 MB", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]), "application/pdf", 413],
    ["JSON instead of a file", null, "application/json", 415],
  ])("rejects %s", async (_n, body, type, status) => {
    const docId = await newDoc("A", 8, inDays(300));
    const req = http.post(`/orgs/${orgId(s, "A")}/documents/${docId}/attachments`).set(bearer(await tokenFor(s, "A", "hr_manager"))).set("Content-Type", type);
    const r = await (body ? req.send(body) : req.send({ a: 1 }));
    expect(r.status).toBe(status);
  });

  test("uploads to another org's document are 404 and write nothing to storage", async () => {
    const bDoc = await newDoc("B", 6, inDays(300));
    const before = readdirSync(STORAGE_DIR, { recursive: true }).length;
    const r = await http.post(`/orgs/${orgId(s, "A")}/documents/${bDoc}/attachments`).set(bearer(await tokenFor(s, "A", "hr_manager"))).set("Content-Type", "application/pdf").send(PDF);
    expect(r.status).toBe(404);
    expect(readdirSync(STORAGE_DIR, { recursive: true }).length).toBe(before);
  });
});

describe("reminders → notifications and email", () => {
  test("a due reminder notifies every member who can act on documents, once, in-app and by (captured) email", async () => {
    const docId = await newDoc("C", 3, qToday(), "29988776655");
    const now = endOfQatarToday();
    await runOnce(deps, now);
    // A pass handles at most 50 jobs; seeded documents due today create more, so drain the queue.
    await drain(); // wall clock: see drain()

    const rem = await db<{ status: string; recipient_count: number }>("select status, recipient_count from reminder where document_id = $1", [docId]);
    // Recipients = active members of C holding document.write: admin, hr ×4, pro ×3.
    expect(rem).toEqual([{ status: "sent", recipient_count: 8 }]);
    const notes = await db<{ user_id: string; data: Record<string, unknown> }>("select user_id, data from notification where document_id = $1", [docId]);
    expect(notes).toHaveLength(8);
    const recipients = new Set(notes.map((n) => n.user_id));
    for (const role of ["finance", "auditor"]) for (const u of s.users.filter((x) => x.orgKey === "C" && x.roleKey === role)) expect(recipients.has(u.id)).toBe(false);
    expect(notes[0]!.data).toMatchObject({ typeCode: "QID", expiresOn: qToday(), daysLeft: 0, staffNo: emp("C", 3).staffNo });

    const emails = await db<{ status: string; provider: string }>("select status, provider from email_message where reminder_id in (select id from reminder where document_id = $1)", [docId]);
    expect(emails).toHaveLength(8);
    // "captured" by the development provider: recorded, NOT sent, never reported as delivered.
    expect(new Set(emails.map((e) => `${e.status}/${e.provider}`))).toEqual(new Set(["captured/capture"]));
    // The seed also gave this employee an expired QID, so match this document's wording too.
    const mine = deps.email.captured.filter((m) => m.text.includes(emp("C", 3).staffNo) && m.text.includes("expires today"));
    expect(mine).toHaveLength(8);
    for (const m of mine) expect(m.text + m.subject).not.toContain("29988776655");

    // Second pass, and a concurrent double pass: nothing is sent twice.
    await Promise.all([runOnce(deps, now), runOnce(testWorkerDeps(), now)]);
    expect(await db("select 1 from notification where document_id = $1", [docId])).toHaveLength(8);
    expect(await db("select 1 from email_message where reminder_id in (select id from reminder where document_id = $1)", [docId])).toHaveLength(8);
  });

  test("users see only their own notifications and can mark them read", async () => {
    const c = orgId(s, "C");
    const docId = await newDoc("C", 4, qToday());
    await runOnce(deps, endOfQatarToday());
    const hr = user(s, "C", "hr_manager");
    const t = await token(hr.id, c);
    const mine = await http.get(`/orgs/${c}/notifications?unread=true`).set(bearer(t));
    const n = mine.body.items.find((x: { documentId: string }) => x.documentId === docId);
    expect(n).toBeDefined();
    expect(mine.body.unread).toBeGreaterThanOrEqual(1);
    const read = await http.post(`/orgs/${c}/notifications/${n.id}/read`).set(bearer(t));
    expect(read.body.readAt).not.toBeNull();
    // Someone else's notification id is a 404, even in the same org.
    const other = await token(user(s, "C", "pro_officer").id, c);
    expect((await http.post(`/orgs/${c}/notifications/${n.id}/read`).set(bearer(other))).status).toBe(404);
    // Finance receives none (no document.write).
    const fin = await http.get(`/orgs/${c}/notifications`).set(bearer(await tokenFor(s, "C", "finance")));
    expect(fin.body.items.find((x: { documentId: string }) => x.documentId === docId)).toBeUndefined();
  });

  test("future reminders are not sent early; a reminder whose document was archived in the meantime is cancelled", async () => {
    const docId = await newDoc("C", 5, inDays(2));
    await runOnce(deps, endOfQatarToday());
    const rows = await db<{ offset_days: number; status: string }>("select offset_days, status from reminder where document_id = $1 order by offset_days", [docId]);
    expect(rows).toEqual([
      { offset_days: 0, status: "pending" },
      { offset_days: 1, status: "pending" },
    ]);
    // Simulate a stale claim: archive directly (no re-plan), then let the dispatcher see it.
    await db("update document set archived_at = now() where id = $1", [docId]);
    const tomorrow = new Date(endOfQatarToday().getTime() + 86_400_000);
    await runOnce(deps, tomorrow);
    expect((await db<{ status: string; cancel_reason: string }>("select status, cancel_reason from reminder where document_id = $1 and offset_days = 1", [docId]))[0]).toEqual({
      status: "cancelled",
      cancel_reason: "document_changed",
    });
  });
});

describe("job queue", () => {
  test("a failing job backs off, then is dead-lettered after max attempts; a crashed worker's lock expires", async () => {
    const c = orgId(s, "C");
    await db("insert into job (org_id, kind, payload, idempotency_key, max_attempts) values ($1, 'test.flaky', '{}', 'flaky-1', 3)", [c]);
    let calls = 0;
    const handlers: Record<string, JobHandler> = { "test.flaky": async () => { calls += 1; throw new JobError("always_fails"); } };
    let now = new Date();
    const r1 = await runJobs(deps, now, handlers);
    expect(r1.retry).toBe(1);
    const j1 = (await db<{ status: string; attempts: number; run_after: Date; last_error: string }>("select status, attempts, run_after, last_error from job where idempotency_key = 'flaky-1'"))[0]!;
    expect(j1).toMatchObject({ status: "queued", attempts: 1, last_error: "always_fails" });
    expect(j1.run_after.getTime() - now.getTime()).toBe(10_000);
    expect((await runJobs(deps, now, handlers)).retry).toBe(0); // not before run_after
    now = new Date(now.getTime() + 11_000);
    expect((await runJobs(deps, now, handlers)).retry).toBe(1);
    now = new Date(now.getTime() + 21_000);
    expect((await runJobs(deps, now, handlers)).dead).toBe(1);
    expect(calls).toBe(3);
    expect((await db<{ status: string }>("select status from job where idempotency_key = 'flaky-1'"))[0]!.status).toBe("dead");

    // A job left "running" by a crashed worker is reclaimed after its lock expires.
    await db("insert into job (org_id, kind, payload, idempotency_key, status, attempts, locked_until) values ($1, 'test.ok', '{}', 'stuck-1', 'running', 1, now() - interval '1 minute')", [c]);
    const ok: Record<string, JobHandler> = { "test.ok": async () => undefined };
    expect((await runJobs(deps, new Date(), ok)).done).toBe(1);
    expect((await db<{ status: string; attempts: number }>("select status, attempts from job where idempotency_key = 'stuck-1'"))[0]).toEqual({ status: "done", attempts: 2 });
  });

  test("enqueueing is idempotent per org and key", async () => {
    const c = orgId(s, "C");
    for (let i = 0; i < 3; i += 1) await db("insert into job (org_id, kind, idempotency_key) values ($1, 'test.ok', 'once') on conflict do nothing", [c]);
    expect(await db("select 1 from job where org_id = $1 and idempotency_key = 'once'", [c])).toHaveLength(1);
  });
});

describe("retention", () => {
  test("raw cells of imports never committed are purged after 7 days; recent and committed ones are untouched", async () => {
    const c = orgId(s, "C");
    const t = await tokenFor(s, "C", "hr_manager");
    const upload = (csv: string) => http.post(`/orgs/${c}/employee-imports`).set(bearer(t)).set("Content-Type", "text/csv").send(Buffer.from(csv));
    const old = await upload("Staff No,Full Name\nC-R1,Old Upload (sample)\n");
    const recent = await upload("Staff No,Full Name\nC-R2,Recent Upload (sample)\n");
    await db("update import_batch set created_at = now() - interval '8 days' where id = $1", [old.body.id]);
    await runOnce(deps, new Date());
    const cells = await db<{ batch_id: string; has: boolean }>("select batch_id, cells is not null as has from import_row where batch_id = any($1)", [[old.body.id, recent.body.id]]);
    expect(Object.fromEntries(cells.map((r) => [r.batch_id, r.has]))).toEqual({ [old.body.id]: false, [recent.body.id]: true });
  });
});

describe("logs", () => {
  test("document numbers, file contents and recipient emails never reach the logs", async () => {
    await new Promise((r) => setTimeout(r, 200));
    const log = readFileSync(LOG_FILE, "utf8");
    for (const v of ["29988776655", "28935601234", "N 1234567", "P778899", "Passport scan placeholder", "EICAR"]) expect(log).not.toContain(v);
  });
});
