import type { INestApplication } from "@nestjs/common";
import { loadConfig } from "@saqrih/config";
import { runJobs } from "../src/worker/runner";
import { APP_URL, OWNER_URL, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, withDb, type Seed } from "./helpers";

// M9.3: invitations are emailed by the worker through the sign-in provider, and can be resent or cancelled.
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let a: string;
let admin: { Authorization: string };
const sent: { email: string; needsMfa: boolean }[] = [];
let mode: "emailed" | "has_account" | "down" = "emailed";
const deps = {
  ...testWorkerDeps(),
  accounts: {
    async invite(email: string, needsMfa: boolean) {
      if (mode === "down") throw new Error(`secret detail ${email}`);
      sent.push({ email, needsMfa });
      return mode;
    },
  },
};
const unique = () => `inv-${Math.random().toString(36).slice(2, 10)}@sample.test`;
async function drain() {
  for (let i = 0; i < 1000; i++) {
    const r = await runJobs(deps, new Date());
    if (r.done + r.retry + r.dead === 0) return;
  }
}
const invite = async (email: string, roleKey = "pro_officer") => (await http.post(`/orgs/${a}/members`).set(admin).send({ email, roleKey })).body.id as string;
const mails = (email: string) => sent.filter((m) => m.email === email);
/** Moves this invitation's queued emails to an earlier hour. */
const anHourLater = (id: string) =>
  withDb(OWNER_URL, (c) => c.query("update job set idempotency_key = idempotency_key || gen_random_uuid() where payload->>'membershipId' = $1", [id]));

beforeAll(async () => {
  s = loadSeed();
  a = orgId(s, "A");
  ({ app, http } = await startApp());
  admin = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
  await drain();
});
afterAll(async () => {
  await deps.db.onModuleDestroy();
  await app.close();
});

test("an invitation is emailed once; an admin's includes two-step set-up; resend works once an hour", async () => {
  const [e1, e2] = [unique(), unique()];
  const id = await invite(e1);
  await invite(e2, "company_admin");
  await drain();
  expect(mails(e1)).toEqual([{ email: e1, needsMfa: false }]);
  expect(mails(e2)).toEqual([{ email: e2, needsMfa: true }]);
  const again = () => http.post(`/orgs/${a}/members/${id}/resend`).set(admin);
  expect((await again()).body.error).toBe("recently_sent");
  await anHourLater(id);
  expect((await again()).status).toBe(204);
  await drain();
  expect(mails(e1)).toHaveLength(2);
});

test("someone who already has an account gets a plain email instead; a provider failure is retried and leaks nothing", async () => {
  const [e1, e2] = [unique(), unique()];
  mode = "has_account";
  await invite(e1);
  await drain();
  expect(deps.email.captured.filter((m) => m.to === e1)).toHaveLength(1);
  mode = "down";
  const id = await invite(e2);
  await runJobs(deps, new Date());
  mode = "emailed";
  const job = () => withDb(OWNER_URL, async (c) => (await c.query("select status, last_error from job where payload->>'membershipId' = $1", [id])).rows[0]);
  expect(await job()).toEqual({ status: "queued", last_error: "account_provider_error" });
  await runJobs(deps, new Date(Date.now() + 60_000));
  expect(mails(e2)).toHaveLength(1);
});

test("cancel: not emailed, gone from the list; never an existing member, another company's invitation or without permission", async () => {
  const e = unique();
  const id = await invite(e);
  const del = (org: string, m: string, auth: object) => http.delete(`/orgs/${org}/members/${m}`).set(auth as { Authorization: string });
  const b = orgId(s, "B");
  expect((await del(b, id, { Authorization: `Bearer ${await tokenFor(s, "B", "company_admin")}` })).status).toBe(404);
  expect((await del(a, id, { Authorization: `Bearer ${await token(user(s, "A", "auditor").id, a)}` })).status).toBe(403);
  const list = async () => (await http.get(`/orgs/${a}/members`).set(admin)).body.items as { id: string; pendingInvite: boolean; invitedEmail: string | null }[];
  expect((await list()).find((m) => m.id === id)?.invitedEmail).toBe(e);
  const member = (await list()).find((m) => !m.pendingInvite)!;
  expect((await del(a, member.id, admin)).status).toBe(404);
  expect((await del(a, id, admin)).status).toBe(204);
  await drain();
  expect(mails(e)).toHaveLength(0);
  expect((await list()).some((m) => m.id === id)).toBe(false);
  // Even a faulty query cannot delete a real member.
  await withDb(APP_URL, async (c) => {
    await c.query("begin");
    await c.query("select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', '', true)", [user(s, "A", "company_admin").id, a]);
    expect((await c.query("delete from membership where id = $1", [member.id])).rowCount).toBe(0);
    await c.query("rollback");
  });
});

test("correcting a worker's email replaces the old invitation", async () => {
  const e = { id: (await http.post(`/orgs/${a}/employees`).set(admin).send({ staffNo: `INV-${Date.now()}`, fullName: "Invited Sample", status: "active" })).body.id as string };
  const [wrong, right] = [unique(), unique()];
  for (const email of [wrong, right]) expect((await http.post(`/orgs/${a}/employees/${e.id}/self-service`).set(admin).send({ email })).status).toBe(200);
  await drain();
  expect([mails(wrong).length, mails(right).length]).toEqual([0, 1]);
  const left = await withDb(OWNER_URL, async (c) => (await c.query("select invited_email from membership where invited_email = any($1)", [[wrong, right]])).rows);
  expect(left).toEqual([{ invited_email: right }]);
  // Leave the shared database as other suites expect.
  await withDb(OWNER_URL, async (c) => {
    await c.query("delete from employee where id = $1", [e.id]);
    await c.query("delete from membership where invited_email = $1", [right]);
  });
});

test("the invite secret needs a Keycloak issuer", () => {
  expect(() => loadConfig({ ...process.env, DATABASE_APP_URL: APP_URL, STORAGE_DIR: "x", DOCUMENT_MASTER_KEY: Buffer.alloc(32).toString("base64"), KEYCLOAK_INVITE_SECRET: "x" })).toThrow(/Keycloak OIDC_ISSUER/);
});
