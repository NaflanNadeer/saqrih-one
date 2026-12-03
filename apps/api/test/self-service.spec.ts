import type { INestApplication } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { dispatchReminders, runJobs } from "../src/worker/runner";
import { inDays, qToday, APP_URL, OWNER_URL, endOfQatarToday, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M8 employee self-service (ADR-018). Two workers of company A are linked to their own employee records
// here (the test seed has none): the API and, independently, the database must keep each to their own.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
const QID = "0d0c0000-0000-7000-8000-000000000001";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const emp = (org: string, i: number) => s.employees.filter((e) => e.orgKey === org)[i]!;

let a: string;
let me: { id: string; employeeId: string };
let other: { id: string; employeeId: string };
let myDoc: string;
let otherDoc: string;

/** A user with the employee_self role in org A, linked to employee A[i]. */
async function linkSelf(i: number) {
  const id = uuidv7();
  const e = emp("A", i);
  await withDb(OWNER_URL, async (c) => {
    await c.query("insert into app_user (id, email, display_name) values ($1, $2, $3)", [id, `self-${i}-${id.slice(-6)}@sample.test`, e.fullName]);
    await c.query(
      "insert into membership (id, org_id, user_id, role_id, status) values ($1, $2, $3, (select id from role where key = 'employee_self' and org_id is null), 'active')",
      [uuidv7(), a, id],
    );
    await c.query("update employee set user_id = $2 where id = $1", [e.id, id]);
  });
  return { id, employeeId: e.id };
}

async function hrDoc(employeeId: string, expiresOn: string) {
  const r = await http.post(`/orgs/${a}/documents`).set(bearer(await tokenFor(s, "A", "hr_manager"))).send({ typeId: QID, employeeId, expiresOn });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

/** Runs queries as `userId` in org A through the app role, exactly as the API does (RLS applies). */
const asUser = <T>(userId: string, fn: (q: (sql: string, p?: unknown[]) => Promise<{ rowCount: number; rows: T[] }>) => Promise<void>) =>
  withDb(APP_URL, async (c) => {
    await c.query("begin");
    await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [userId, a]);
    try {
      await fn(async (sql, p) => {
        const r = await c.query(sql, p);
        return { rowCount: r.rowCount ?? 0, rows: r.rows as T[] };
      });
    } finally {
      await c.query("rollback");
    }
  });

beforeAll(async () => {
  s = loadSeed();
  a = orgId(s, "A");
  ({ app, http } = await startApp());
  me = await linkSelf(10);
  other = await linkSelf(11);
  myDoc = await hrDoc(me.employeeId, inDays(20));
  otherDoc = await hrDoc(other.employeeId, inDays(20));
});
afterAll(() => app.close());

describe("self-service: the database keeps a worker to their own record (RESTRICTIVE policies)", () => {
  test("employee and document rows: only their own, even with a query that asks for everything", async () => {
    await asUser<{ id: string }>(me.id, async (q) => {
      expect((await q("select id from employee")).rows.map((r) => r.id)).toEqual([me.employeeId]);
      const docs = (await q("select id, employee_id from document")).rows as unknown as { id: string; employee_id: string }[];
      expect(docs.length).toBeGreaterThan(0);
      expect(new Set(docs.map((d) => d.employee_id))).toEqual(new Set([me.employeeId]));
      expect((await q("select id from document where id = $1", [otherDoc])).rowCount).toBe(0);
    });
  });

  test("company data a worker has no business with is invisible: files, imports, structure, cases, rules", async () => {
    await asUser(me.id, async (q) => {
      for (const table of ["attachment", "import_batch", "import_row", "branch", "department", "service_case", "case_event", "document_requirement"]) {
        expect([table, (await q(`select 1 from ${table}`)).rowCount]).toEqual([table, 0]);
      }
    });
  });

  test("read-only: a worker cannot change their own employee row or document directly", async () => {
    // Their own row is visible, so the write is refused outright by the RESTRICTIVE policy's WITH CHECK.
    await asUser(me.id, async (q) => {
      await expect(q("update employee set job_title = 'changed' where id = $1", [me.employeeId])).rejects.toThrow(/row-level security policy "employee_self_only"/);
    });
    // Someone else's row is not even visible: nothing to update.
    await asUser(me.id, async (q) => {
      expect((await q("update employee set job_title = 'changed' where id = $1", [other.employeeId])).rowCount).toBe(0);
    });
    await asUser(me.id, async (q) => {
      await expect(q("update document set expires_on = $2 where id = $1", [myDoc, inDays(900)])).rejects.toThrow(/row-level security/);
    });
  });

  test("HR is unaffected: the same queries return the whole company", async () => {
    await asUser(user(s, "A", "hr_manager").id, async (q) => {
      expect((await q("select id from employee")).rowCount).toBeGreaterThan(2);
      expect((await q("select 1 from document where id = $1", [otherDoc])).rowCount).toBe(1);
    });
  });
});

describe("self-service API", () => {
  test("a worker sees their record and documents (expiry only, no numbers); company endpoints are 403", async () => {
    const t = await token(me.id, a);
    const r = await http.get(`/orgs/${a}/self`).set(bearer(t));
    expect(r.status).toBe(200);
    expect(r.body.employee.id).toBe(me.employeeId);
    expect(r.body.documents.some((d: { id: string }) => d.id === myDoc)).toBe(true);
    expect(r.body.documents.some((d: { id: string }) => d.id === otherDoc)).toBe(false);
    expect(JSON.stringify(r.body)).not.toMatch(/number/i);
    for (const path of ["employees", "documents", "members", "cases/board", "employee-imports", `documents/${myDoc}`, "renewal-submissions"]) {
      expect([path, (await http.get(`/orgs/${a}/${path}`).set(bearer(t))).status]).toEqual([path, 403]);
    }
    // HR has no self.read: /self is not an HR view.
    expect((await http.get(`/orgs/${a}/self`).set(bearer(await tokenFor(s, "A", "hr_manager")))).status).toBe(403);
  });

  test("renewal report: only for their own document, later than today and the current expiry, one open at a time; HR notified", async () => {
    const t = await token(me.id, a);
    expect((await http.post(`/orgs/${a}/self/documents/${otherDoc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(400) })).status).toBe(404);
    const early = await http.post(`/orgs/${a}/self/documents/${myDoc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(10) });
    expect([early.status, early.body.error]).toEqual([400, "not_later"]);
    const r = await http.post(`/orgs/${a}/self/documents/${myDoc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(400), note: "Renewed at the service centre" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ documentId: myDoc, status: "pending", newExpiresOn: inDays(400), employeeId: me.employeeId });
    expect((await http.post(`/orgs/${a}/self/documents/${myDoc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(401) })).body.error).toBe("already_pending");
    const hrNotes = await withDb(OWNER_URL, async (c) =>
      (await c.query("select user_id from notification where renewal_submission_id = $1 and kind = 'renewal.submitted'", [r.body.id])).rows.map((x) => x.user_id as string),
    );
    expect(hrNotes).toContain(user(s, "A", "hr_manager").id);
    expect(hrNotes).not.toContain(me.id);
    // The worker's own view shows it as pending.
    const view = await http.get(`/orgs/${a}/self`).set(bearer(t));
    expect(view.body.documents.find((d: { id: string }) => d.id === myDoc).pendingSubmission.newExpiresOn).toBe(inDays(400));
  });

  test("HR accepts: the document takes the new expiry, its version goes up, reminders are re-planned, the worker is told", async () => {
    const hr = await tokenFor(s, "A", "hr_manager");
    const list = await http.get(`/orgs/${a}/renewal-submissions`).set(bearer(hr));
    const sub = list.body.items.find((x: { documentId: string }) => x.documentId === myDoc);
    expect(sub).toMatchObject({ status: "pending", currentExpiresOn: inDays(20) });
    // The worker cannot decide their own report.
    expect((await http.post(`/orgs/${a}/renewal-submissions/${sub.id}/accept`).set(bearer(await token(me.id, a)))).status).toBe(403);
    const before = (await http.get(`/orgs/${a}/documents/${myDoc}`).set(bearer(hr))).body.version;
    const r = await http.post(`/orgs/${a}/renewal-submissions/${sub.id}/accept`).set(bearer(hr));
    expect(r.body.status).toBe("accepted");
    const doc = (await http.get(`/orgs/${a}/documents/${myDoc}`).set(bearer(hr))).body;
    expect(doc).toMatchObject({ expiresOn: inDays(400), version: before + 1 });
    const reminders = await withDb(OWNER_URL, async (c) => (await c.query("select expires_on::text, status from reminder where document_id = $1", [myDoc])).rows);
    expect(reminders.filter((x) => x.status === "pending").every((x) => x.expires_on === inDays(400))).toBe(true);
    expect((await http.post(`/orgs/${a}/renewal-submissions/${sub.id}/reject`).set(bearer(hr)).send({ reason: "late" })).body.error).toBe("invalid_state");
    const told = await withDb(OWNER_URL, async (c) =>
      (await c.query("select data from notification where user_id = $1 and kind = 'renewal.reviewed' and renewal_submission_id = $2", [me.id, sub.id])).rows,
    );
    expect(told).toHaveLength(1);
    expect(told[0].data).toMatchObject({ status: "accepted", newExpiresOn: inDays(400) });
  });

  test("HR rejects with a reason the worker sees; a reason is required", async () => {
    const t = await token(other.id, a);
    const r = await http.post(`/orgs/${a}/self/documents/${otherDoc}/renewals`).set(bearer(t)).send({ newExpiresOn: inDays(500) });
    const hr = await tokenFor(s, "A", "hr_manager");
    expect((await http.post(`/orgs/${a}/renewal-submissions/${r.body.id}/reject`).set(bearer(hr)).send({})).status).toBe(400);
    const rej = await http.post(`/orgs/${a}/renewal-submissions/${r.body.id}/reject`).set(bearer(hr)).send({ reason: "Please bring the new card to HR" });
    expect(rej.body).toMatchObject({ status: "rejected", reason: "Please bring the new card to HR" });
    const mine = await http.get(`/orgs/${a}/self`).set(bearer(t));
    expect(mine.body.submissions.find((x: { id: string }) => x.id === r.body.id).reason).toBe("Please bring the new card to HR");
    // The other worker cannot see this report.
    expect((await http.get(`/orgs/${a}/self`).set(bearer(await token(me.id, a)))).body.submissions.some((x: { id: string }) => x.id === r.body.id)).toBe(false);
  });

  test("HR grants self-service by email: invited, then visible as status; duplicates and linked employees refused", async () => {
    const hr = await tokenFor(s, "A", "hr_manager");
    const target = emp("A", 12);
    expect((await http.get(`/orgs/${a}/employees/${target.id}/self-service`).set(bearer(hr))).body).toEqual({ status: "none", email: null });
    const g = await http.post(`/orgs/${a}/employees/${target.id}/self-service`).set(bearer(hr)).send({ email: "New.Worker@Sample.test" });
    expect(g.body).toEqual({ status: "invited", email: "new.worker@sample.test" });
    const m = await withDb(OWNER_URL, async (c) =>
      (await c.query("select m.status, r.key from membership m join role r on r.id = m.role_id where m.org_id = $1 and m.invited_email = $2", [a, "new.worker@sample.test"])).rows,
    );
    expect(m).toEqual([{ status: "invited", key: "employee_self" }]);
    expect((await http.post(`/orgs/${a}/employees/${emp("A", 13).id}/self-service`).set(bearer(hr)).send({ email: "new.worker@sample.test" })).body.error).toBe("email_in_use");
    expect((await http.post(`/orgs/${a}/employees/${me.employeeId}/self-service`).set(bearer(hr)).send({ email: "x@sample.test" })).body.error).toBe("already_active");
    // An existing member with another role cannot be turned into a self-service link.
    expect((await http.post(`/orgs/${a}/employees/${emp("A", 13).id}/self-service`).set(bearer(hr)).send({ email: user(s, "A", "finance").email })).body.error).toBe("already_member");
    // A finance user cannot grant (no employee.write).
    expect((await http.post(`/orgs/${a}/employees/${emp("A", 14).id}/self-service`).set(bearer(await tokenFor(s, "A", "finance"))).send({ email: "y@sample.test" })).status).toBe(403);
  });

  test("the general member invite cannot hand out employee_self (it holds permissions no admin has)", async () => {
    const r = await http.post(`/orgs/${a}/members`).set(bearer(await tokenFor(s, "A", "company_admin"))).send({ email: "sneaky@sample.test", roleKey: "employee_self" });
    expect([r.status, r.body.error]).toEqual([403, "role_exceeds_inviter"]);
  });

  test("a due reminder for a worker's own document also goes to the worker", async () => {
    const doc = await hrDoc(other.employeeId, qToday());
    const deps = testWorkerDeps();
    for (let i = 0; i < 20; i++) {
      await dispatchReminders(deps, endOfQatarToday(), 500);
      const left = await withDb(OWNER_URL, async (c) =>
        (await c.query("select 1 from reminder where document_id = $1 and status in ('pending', 'processing') and due_at <= $2", [doc, endOfQatarToday()])).rowCount,
      );
      if (!left) break;
    }
    // Leave the shared test database as we found it: send the emails those reminders queued, so later suites
    // (worker.spec processes 50 jobs per pass) do not find their own jobs stuck behind ours.
    for (let i = 0; i < 1000; i++) {
      const r = await runJobs(deps, new Date());
      if (r.done + r.retry + r.dead === 0) break;
    }
    const to = await withDb(OWNER_URL, async (c) => (await c.query("select user_id from notification where document_id = $1 and kind = 'document.expiry'", [doc])).rows.map((x) => x.user_id as string));
    expect(to).toContain(other.id);
    expect(to).toContain(user(s, "A", "hr_manager").id);
    expect(to).not.toContain(me.id);
  });
});

describe("M8.1: a photo or PDF with the renewal report", () => {
  const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n% synthetic renewed card\n"), Buffer.from("SAMPLE-ONLY\n%%EOF\n")]);
  const drainJobs = async () => {
    const deps = testWorkerDeps();
    for (let i = 0; i < 1000; i++) {
      const r = await runJobs(deps, new Date());
      if (r.done + r.retry + r.dead === 0) break;
    }
  };
  const report = async (who: { id: string; employeeId: string }, days: number) => {
    const doc = await hrDoc(who.employeeId, inDays(15));
    const r = await http.post(`/orgs/${a}/self/documents/${doc}/renewals`).set(bearer(await token(who.id, a))).send({ newExpiresOn: inDays(days) });
    expect(r.status).toBe(201);
    return { doc, sub: r.body.id as string };
  };
  const upload = async (userId: string, sub: string, body: Buffer) =>
    http.post(`/orgs/${a}/self/renewals/${sub}/file`).set(bearer(await token(userId, a))).set("Content-Type", "application/pdf").set("X-File-Name", "new-card.pdf").send(body);

  test("the worker attaches one file to their own pending report; it is scanned before HR can open it or accept", async () => {
    const { doc, sub } = await report(me, 700);
    // Someone else's report is not found; a non-file is refused.
    expect((await upload(other.id, sub, PDF)).status).toBe(404);
    expect((await upload(me.id, sub, Buffer.from("just text, not a document"))).status).toBe(415);
    const up = await upload(me.id, sub, PDF);
    expect(up.status).toBe(201);
    expect(up.body.file).toMatchObject({ scanStatus: "pending", contentType: "application/pdf", sizeBytes: PDF.length });
    expect((await upload(me.id, sub, PDF)).body.error).toBe("file_exists");
    const hr = await tokenFor(s, "A", "hr_manager");
    // Not accepted while the file is still being scanned.
    expect((await http.post(`/orgs/${a}/renewal-submissions/${sub}/accept`).set(bearer(hr))).body.error).toBe("file_pending");
    // Not part of the document yet.
    expect((await http.get(`/orgs/${a}/documents/${doc}/attachments`).set(bearer(hr))).body.items).toEqual([]);
    await drainJobs();
    const listed = (await http.get(`/orgs/${a}/renewal-submissions`).set(bearer(hr))).body.items.find((x: { id: string }) => x.id === sub);
    expect(listed.file.scanStatus).toBe("clean");
    // HR opens the file through the usual user-bound link.
    const link = await http.post(`/orgs/${a}/documents/${doc}/attachments/${listed.file.attachmentId}/download-link`).set(bearer(hr));
    expect(link.status).toBe(200);
    const file = await http.get(link.body.url).set(bearer(hr)).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => cb(null, Buffer.concat(parts)));
    });
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    // Accepted: the file becomes one of the document's attachments; no more files once decided.
    expect((await http.post(`/orgs/${a}/renewal-submissions/${sub}/accept`).set(bearer(hr))).body.status).toBe("accepted");
    expect((await http.get(`/orgs/${a}/documents/${doc}/attachments`).set(bearer(hr))).body.items.map((x: { id: string }) => x.id)).toEqual([listed.file.attachmentId]);
    const { sub: sub2 } = await report(me, 701);
    await http.post(`/orgs/${a}/renewal-submissions/${sub2}/reject`).set(bearer(hr)).send({ reason: "no" });
    expect((await upload(me.id, sub2, PDF)).body.error).toBe("not_pending");
  });

  test("database: a worker may add a file only to their own PENDING report (the policy, not just the API)", async () => {
    const pending = await report(me, 703);
    const decided = await report(me, 704);
    await http.post(`/orgs/${a}/renewal-submissions/${decided.sub}/reject`).set(bearer(await tokenFor(s, "A", "hr_manager"))).send({ reason: "no" });
    const insert = (q: (sql: string, p?: unknown[]) => Promise<unknown>, doc: string, sub: string) => {
      const id = uuidv7();
      return q(
        `insert into attachment (id, org_id, document_id, storage_key, content_type, size_bytes, sha256, uploaded_by, renewal_submission_id)
         values ($1, $2, $3, $4, 'application/pdf', 10, '\\x00', $5, $6)`,
        [id, a, doc, `org/${a}/att/${id}`, me.id, sub],
      );
    };
    // Allowed on a pending report of their own (rolled back afterwards)...
    await asUser(me.id, async (q) => {
      await insert(q, pending.doc, pending.sub);
    });
    // ...refused by the database on a decided one, and on a company document with no report.
    await asUser(me.id, async (q) => {
      await expect(insert(q, decided.doc, decided.sub)).rejects.toThrow(/row-level security policy "attachment_self_only"/);
    });
    await asUser(me.id, async (q) => {
      const id = uuidv7();
      await expect(
        q("insert into attachment (id, org_id, document_id, storage_key, content_type, size_bytes, sha256, uploaded_by) values ($1, $2, $3, $4, 'application/pdf', 10, '\\x00', $5)", [id, a, pending.doc, `org/${a}/att/${id}`, me.id]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  test("an infected file is never accepted, and the worker cannot read anyone else's files", async () => {
    const { EICAR } = await import("../src/platform/providers");
    const { sub } = await report(other, 702);
    expect((await upload(other.id, sub, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(EICAR)]))).status).toBe(201);
    await drainJobs();
    const hr = await tokenFor(s, "A", "hr_manager");
    const r = await http.post(`/orgs/${a}/renewal-submissions/${sub}/accept`).set(bearer(hr));
    expect([r.status, r.body.error]).toEqual([409, "file_not_clean"]);
    // HR can still reject it with a reason.
    expect((await http.post(`/orgs/${a}/renewal-submissions/${sub}/reject`).set(bearer(hr)).send({ reason: "The file failed the virus check" })).body.status).toBe("rejected");
    // Database: a worker sees only the file on their own report, never company attachments or another worker's file.
    await asUser<{ renewal_submission_id: string | null; uploaded_by: string }>(me.id, async (q) => {
      const rows = (await q("select renewal_submission_id, uploaded_by from attachment")).rows;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((x) => x.renewal_submission_id !== null && x.uploaded_by === me.id)).toBe(true);
    });
  });
});
