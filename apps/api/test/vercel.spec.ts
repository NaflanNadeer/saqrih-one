import type { INestApplication } from "@nestjs/common";
import { loadConfig, withDerived } from "@saqrih/config";
import { runJobs } from "../src/worker/runner";
import { ScheduledWorker, WorkerRunController } from "../src/worker/run.controller";
import { APP_URL, STORAGE_DIR, TEST_MASTER_KEY, WORKER_URL, loadSeed, orgId, startApp, testWorkerDeps, token, tokenFor, user, type Seed } from "./helpers";

// Running everything from one Vercel project: settings Neon and Vercel provide, uploads switched off,
// invitations without Keycloak, and the scheduled worker run.

const BASE = { DATABASE_APP_URL: APP_URL, DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, STORAGE_DIR };
const PROD = {
  NODE_ENV: "production", DATABASE_APP_URL: "postgres://saqrih_app:a-real-password@db.example/x", DOCUMENT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  OIDC_ISSUER: "https://tenant.example.auth0.com/", OIDC_CLIENT_ID: "web", EMAIL_DRIVER: "smtp", SMTP_HOST: "smtp.example", SMTP_FROM: "a@example.com",
};

test("database addresses and the public URL come from what Neon and Vercel already provide; explicit values win", () => {
  const env = withDerived({ DATABASE_URL: "postgres://neondb_owner:owner@ep-1.neon.tech/neondb?sslmode=require", DB_APP_PASSWORD: "app-pw", DB_WORKER_PASSWORD: "w-pw", VERCEL_PROJECT_PRODUCTION_URL: "saqrih.vercel.app" });
  expect(env.DATABASE_APP_URL).toBe("postgres://saqrih_app:app-pw@ep-1.neon.tech/neondb?sslmode=verify-full");
  expect(env.DATABASE_WORKER_URL).toBe("postgres://saqrih_worker:w-pw@ep-1.neon.tech/neondb?sslmode=verify-full");
  expect(env.WEB_PUBLIC_URL).toBe("https://saqrih.vercel.app");
  expect(withDerived({ DATABASE_URL: "postgres://o:o@h/d", DB_APP_PASSWORD: "x", DATABASE_APP_URL: "postgres://mine@h/d" }).DATABASE_APP_URL).toBe("postgres://mine@h/d");
  expect(withDerived({ DATABASE_URL: "postgres://o:o@h/d" }).DATABASE_APP_URL).toBeUndefined(); // never the owner role
});

test("production without file storage: allowed, and only then is a missing scanner acceptable", () => {
  expect(loadConfig({ ...PROD, STORAGE_DRIVER: "none" }).STORAGE_DRIVER).toBe("none");
  expect(() => loadConfig({ ...PROD, STORAGE_DRIVER: "s3", S3_ENDPOINT: "https://s3.example", S3_BUCKET: "files", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" })).toThrow(/SCANNER=dev-eicar/);
  expect(() => loadConfig({ ...PROD, STORAGE_DRIVER: "none", EMAIL_DRIVER: "capture" })).toThrow(/EMAIL_DRIVER=capture/);
  expect(() => loadConfig({ ...BASE, CRON_SECRET: "short" })).toThrow(/CRON_SECRET/);
});

describe("with the app", () => {
  let app: INestApplication;
  let http: Awaited<ReturnType<typeof startApp>>["http"];
  let s: Seed;
  beforeAll(async () => {
    s = loadSeed();
    ({ app, http } = await startApp({ STORAGE_DRIVER: "none", MFA_REQUIRED: "off" }));
  });
  afterAll(() => app.close());

  test("MFA_REQUIRED=off: an admin signed in without two-step verification is let in (the owner's choice)", async () => {
    const a = orgId(s, "A");
    const r = await http.get(`/orgs/${a}`).set("Authorization", `Bearer ${await token(user(s, "A", "company_admin").id, a, false)}`);
    expect(r.status).toBe(200);
    expect(() => loadConfig({ ...BASE, MFA_REQUIRED: "none" })).toThrow(/MFA_REQUIRED/);
  });

  test("uploads are refused when there is no storage", async () => {
    const a = orgId(s, "A");
    const doc = s.documents.find((d) => d.orgId === a)!.id;
    const r = await http.post(`/orgs/${a}/documents/${doc}/attachments`).set("Authorization", `Bearer ${await tokenFor(s, "A", "hr_manager")}`)
      .set("Content-Type", "application/pdf").send(Buffer.from("%PDF-1.4\n%%EOF\n"));
    expect([r.status, r.body.error]).toEqual([503, "uploads_disabled"]);
  });

  test("an invitation without Keycloak is a plain email with the sign-in link", async () => {
    const email = `plain-${Math.random().toString(36).slice(2, 10)}@sample.test`;
    const admin = { Authorization: `Bearer ${await tokenFor(s, "A", "company_admin")}` };
    expect((await http.post(`/orgs/${orgId(s, "A")}/members`).set(admin).send({ email, roleKey: "pro_officer" })).status).toBe(201);
    const deps = { ...testWorkerDeps(), webUrl: "https://saqrih.example" };
    for (let i = 0; i < 100 && !deps.email.captured.some((m) => m.to === email); i++) await runJobs(deps, new Date());
    const mail = deps.email.captured.find((m) => m.to === email);
    expect(mail?.text).toContain(`Sign in at https://saqrih.example/sign-in with this email address (${email})`);
    await deps.db.onModuleDestroy();
  });
});

test("the scheduled worker run: absent without a secret, refuses a wrong one, then works through what is due", async () => {
  await expect(new WorkerRunController(new ScheduledWorker(loadConfig(BASE))).run("Bearer x")).rejects.toMatchObject({ status: 404 });
  const secret = "c".repeat(40);
  const worker = new ScheduledWorker(loadConfig({ ...BASE, CRON_SECRET: secret, DATABASE_WORKER_URL: WORKER_URL }));
  const run = new WorkerRunController(worker);
  await expect(run.run(`Bearer ${"d".repeat(40)}`)).rejects.toMatchObject({ status: 401 });
  await expect(run.run(undefined)).rejects.toMatchObject({ status: 401 });
  const r = await run.run(`Bearer ${secret}`);
  expect(r.passes).toBeGreaterThanOrEqual(1);
  await worker.get().db.onModuleDestroy();
});
