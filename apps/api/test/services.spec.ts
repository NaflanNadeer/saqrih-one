import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { INestApplication } from "@nestjs/common";
import { loadConfig } from "@saqrih/config";
import { AwsClient } from "aws4fetch";
import request from "supertest";
import { createApp } from "../src/app";
import { createLogger } from "../src/logging/logger";
import { EICAR, type EmailMessage } from "../src/platform/providers";
import { ClamAvScanner } from "../src/platform/services";
import { workerDeps } from "../src/worker/main";
import { DEFAULT_HANDLERS, type WorkerDeps, runJobs } from "../src/worker/runner";
import { APP_URL, OWNER_URL, SECRET, TEST_MASTER_KEY, WORKER_URL, inDays, loadSeed, orgId, tokenFor, withDb, type Seed } from "./helpers";

// M10.1 with REAL local services: Mailpit (SMTP), SeaweedFS (S3) and ClamAV. Nothing leaves this computer.
// Runs only when SERVICES_HOME has them (infra/local-services/README.md).
const home = process.env.SERVICES_HOME;
const suite = home ? describe : describe.skip;
const [SMTP, MAIL, S3, CLAM] = [3191, 3192, 3193, 3194];
const procs: ChildProcess[] = [];
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const QID = "0d0c0000-0000-7000-8000-000000000001";
const aws = new AwsClient({ accessKeyId: "local-key", secretAccessKey: "local-secret", region: "us-east-1", service: "s3" });
const BUCKET = `http://127.0.0.1:${S3}/saqrih-files`;

async function until(what: string, ok: () => Promise<boolean>, seconds = 120) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await ok().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start`);
}

suite("real local services", () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let s: Seed;
  let a: string;
  let deps: WorkerDeps;
  let hr: { Authorization: string };
  const logs: string[] = [];
  const scanner = new ClamAvScanner("127.0.0.1", CLAM);
  let clam: ChildProcess;

  const run = (exe: string, args: string[], cwd?: string) => {
    const p = spawn(exe, args, { cwd, stdio: "ignore" });
    procs.push(p);
    return p;
  };
  const startClam = async () => {
    const dir = join(home!, "clamav", readdirSync(join(home!, "clamav"))[0]!);
    const conf = join(mkdtempSync(join(tmpdir(), "saqrih-clam-")), "clamd.conf");
    writeFileSync(conf, readFileSync(join(__dirname, "..", "..", "..", "infra", "local-services", "clamd.conf"), "utf8").replace("TCPSocket 3310", `TCPSocket ${CLAM}`) + `\nDatabaseDirectory ${join(dir, "database")}\n`);
    clam = run(join(dir, "clamd.exe"), [`--config-file=${conf}`], dir);
    await until("ClamAV", async () => (await scanner.scan(Buffer.from("hello"))) === "clean", 240);
  };
  async function drain(now = () => new Date()) {
    for (let i = 0; i < 1000; i++) {
      const r = await runJobs(deps, now());
      if (r.done + r.retry + r.dead === 0) return;
    }
  }
  const db = <T>(q: string, p: unknown[]) => withDb(OWNER_URL, async (c) => (await c.query(q, p)).rows as T[]);
  const inbox = async (to: string) =>
    ((await (await fetch(`http://127.0.0.1:${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as { messages: { ID: string; MessageID: string; Subject: string }[] }).messages;

  beforeAll(async () => {
    s = loadSeed();
    a = orgId(s, "A");
    const data = mkdtempSync(join(tmpdir(), "saqrih-s3-"));
    const conf = join(data, "s3.json");
    writeFileSync(conf, JSON.stringify({ identities: [{ name: "saqrih", credentials: [{ accessKey: "local-key", secretKey: "local-secret" }], actions: ["Admin", "Read", "Write", "List"] }] }));
    run(join(home!, "mailpit", "mailpit.exe"), ["--smtp", `127.0.0.1:${SMTP}`, "--listen", `127.0.0.1:${MAIL}`]);
    run(join(home!, "seaweedfs", "weed.exe"), ["server", "-ip=127.0.0.1", `-dir=${data}`, "-master.port=3195", "-volume.port=3196", "-filer.port=3197", "-s3", `-s3.port=${S3}`, `-s3.config=${conf}`, "-volume.max=5", "-master.volumeSizeLimitMB=64"]);
    await until("Mailpit", async () => (await fetch(`http://127.0.0.1:${MAIL}/api/v1/info`)).ok);
    await until("SeaweedFS", async () => [200, 409].includes((await aws.fetch(BUCKET, { method: "PUT" })).status));
    await startClam();

    const config = loadConfig({
      NODE_ENV: "test", DATABASE_APP_URL: APP_URL, DATABASE_WORKER_URL: WORKER_URL, DEV_AUTH_ENABLED: "true", DEV_AUTH_SECRET: SECRET, DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, LOG_LEVEL: "info",
      STORAGE_DRIVER: "s3", S3_ENDPOINT: `http://127.0.0.1:${S3}`, S3_BUCKET: "saqrih-files", S3_ACCESS_KEY_ID: "local-key", S3_SECRET_ACCESS_KEY: "local-secret",
      SCANNER: "clamav", CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: String(CLAM),
      EMAIL_DRIVER: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(SMTP), SMTP_SECURITY: "none", SMTP_FROM: "Saqrih One <no-reply@sample.test>",
    });
    const log = createLogger("info", new Writable({ write: (l: Buffer, _e, done) => { logs.push(l.toString()); done(); } }));
    app = await createApp(config, log);
    await app.init();
    http = request(app.getHttpServer());
    deps = workerDeps(config, log);
    hr = bearer(await tokenFor(s, "A", "hr_manager"));
  }, 600_000);
  afterAll(async () => {
    await deps?.db.onModuleDestroy();
    await app?.close();
    for (const p of procs) p.kill();
  });

  // ---- files ----------------------------------------------------------------------------------------
  const PDF = Buffer.from("%PDF-1.4\n% SYNTHETIC sample document\n%%EOF\n");
  /** A PDF with the harmless EICAR test file attached inside it, as a real infected document would be. */
  const infectedPdf = () => {
    const parts = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.txt) 4 0 R] >> >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /Filespec /F (a.txt) /EF << /F 5 0 R >> >>\nendobj\n",
      `5 0 obj\n<< /Type /EmbeddedFile /Length ${EICAR.length} >>\nstream\n${EICAR}\nendstream\nendobj\n`,
    ];
    let body = "%PDF-1.4\n";
    const at = parts.map((p) => { const o = body.length; body += p; return o; });
    const xref = body.length;
    body += `xref\n0 6\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(body, "latin1");
  };
  let docId: string;
  const upload = async (file: Buffer) => {
    docId ??= (await http.post(`/orgs/${a}/documents`).set(hr).send({ typeId: QID, employeeId: s.employees.find((e) => e.orgKey === "A")!.id, expiresOn: inDays(500) })).body.id;
    const r = await http.post(`/orgs/${a}/documents/${docId}/attachments`).set(hr).set("Content-Type", "application/pdf").send(file);
    expect([r.status, r.body.scanStatus]).toEqual([201, "pending"]);
    return { id: r.body.id as string, object: `${BUCKET}/org/${a}/att/${r.body.id}` };
  };
  const link = (id: string, auth = hr, org = a) => http.post(`/orgs/${org}/documents/${docId}/attachments/${id}/download-link`).set(auth);
  const status = async (id: string) => (await db<{ scan_status: string }>("select scan_status from attachment where id = $1", [id]))[0]!.scan_status;

  test("a clean file: private, encrypted, quarantined until scanned, then downloadable by its own company only", async () => {
    const f = await upload(PDF);
    expect((await link(f.id)).status).toBe(409); // quarantined
    const stored = Buffer.from(await (await aws.fetch(f.object)).arrayBuffer());
    expect(stored.length).toBeGreaterThan(PDF.length);
    expect(stored.includes("SYNTHETIC")).toBe(false);
    expect((await fetch(f.object)).status).toBe(403); // strangers
    expect((await fetch(`${BUCKET}?list-type=2`)).status).toBe(403);
    await drain();
    expect(await status(f.id)).toBe("clean");
    const url = (await link(f.id)).body.url as string;
    const got = await http.get(url).set(hr).buffer(true).parse((r, cb) => { const b: Buffer[] = []; r.on("data", (d: Buffer) => b.push(d)); r.on("end", () => cb(null, Buffer.concat(b))); });
    expect((got.body as Buffer).equals(PDF)).toBe(true);
    const other = bearer(await tokenFor(s, "B", "hr_manager"));
    expect((await http.get(url).set(other)).status).toBe(404);
    expect((await link(f.id, other, orgId(s, "B"))).status).toBe(404);
    await deps.store.delete(`org/${a}/att/${f.id}`);
    await deps.store.delete(`org/${a}/att/${f.id}`); // deleting twice is fine
    expect((await aws.fetch(f.object)).status).toBe(404);
    expect((await http.get(url).set(hr)).status).toBe(500); // gone, never an empty file
  });

  test("ClamAV finds the EICAR test file inside a PDF: never downloadable, and deleted from storage", async () => {
    const f = await upload(infectedPdf());
    await drain();
    expect(await status(f.id)).toBe("infected");
    expect((await link(f.id)).status).toBe(409);
    expect((await aws.fetch(f.object)).status).toBe(404);
  });

  test("scanner down: the file stays locked, is scanned when it returns, or is marked failed in the end", async () => {
    clam.kill();
    await until("ClamAV stop", () => scanner.scan(Buffer.from("x")).then(() => false, () => true));
    const [f, g] = [await upload(PDF), await upload(PDF)];
    await db("update job set max_attempts = 1 where payload->>'attachmentId' = $1 returning 1", [g.id]);
    await drain();
    expect([await status(f.id), await status(g.id)]).toEqual(["pending", "error"]);
    for (const x of [f, g]) expect((await link(x.id)).status).toBe(409);
    await startClam();
    await drain(() => new Date(Date.now() + 60_000));
    expect([await status(f.id), await status(g.id)]).toEqual(["clean", "error"]);
  }, 300_000);

  test("the storage passes its own privacy check", () => deps.store.verifyPrivate());

  // ---- email ----------------------------------------------------------------------------------------
  const queueEmail = async () => {
    const u = s.users.find((x) => x.orgKey === "A" && x.roleKey === "auditor")!;
    const to = `mail-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@sample.test`;
    const [m] = await db<{ id: string }>("insert into email_message (org_id, user_id, to_address, template, data) values ($1, $2, $3, 'case_update', $4) returning id", [a, u.id, to, JSON.stringify({ refNo: "C-1", event: "comment", title: "Sample" })]);
    await db("insert into job (org_id, kind, payload, idempotency_key) values ($1, 'email.send', $2, $3) returning 1", [a, JSON.stringify({ emailId: m!.id }), `email:${m!.id}`]);
    return { id: m!.id, to };
  };

  test("an email arrives once, even when three workers run its job together", async () => {
    const m = await queueEmail();
    const job = { id: m.id, org_id: a, kind: "email.send", payload: { emailId: m.id }, attempts: 1, max_attempts: 5 };
    // A slow mail server, so all three are really sending at once.
    const slow = { name: "smtp", send: async (x: EmailMessage) => { await new Promise((r) => setTimeout(r, 1000)); return deps.email.send(x); } };
    await Promise.all([1, 2, 3].map(() => DEFAULT_HANDLERS["email.send"]!({ ...deps, email: slow }, job, new Date())));
    await drain();
    const got = await inbox(m.to);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ Subject: "Update on C-1", MessageID: `${m.id}@sample.test` });
    expect((await db("select status, provider from email_message where id = $1", [m.id]))[0]).toEqual({ status: "accepted", provider: "smtp" });
  });

  test("an invitation to someone who already has an account arrives by email", async () => {
    deps.accounts = { invite: async () => "has_account" };
    const email = `joined-${Date.now()}@sample.test`;
    expect((await http.post(`/orgs/${a}/members`).set(bearer(await tokenFor(s, "A", "company_admin"))).send({ email, roleKey: "auditor" })).status).toBe(201);
    await drain();
    expect((await inbox(email)).map((m) => m.Subject)).toEqual(["You have been invited to Saqrih One"]);
  });

  test("no address, file name, key or message text reached the logs", () => {
    const all = logs.join("\n");
    expect(all).toContain("scan_unavailable"); // the log was really captured
    for (const x of ["@sample.test", "local-secret", "SYNTHETIC", "Update on C-1", "/files/ey"]) expect(all).not.toContain(x);
  });
});
