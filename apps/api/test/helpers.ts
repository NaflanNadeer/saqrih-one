import { createWriteStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { INestApplication } from "@nestjs/common";
import { loadConfig } from "@saqrih/config";
import { Client } from "pg";
import request from "supertest";
import { createApp } from "../src/app";
import { DevTokenVerifier } from "../src/auth/token";
import { DbService } from "../src/db/db.service";
import { createLogger } from "../src/logging/logger";
import { FieldCrypto } from "../src/platform/crypto";
import { CaptureEmailProvider, DevEicarScanner, LocalBlobStore } from "../src/platform/providers";
import { clock, qatarToday } from "../src/worker/queue";
import type { WorkerDeps } from "../src/worker/runner";

export const SECRET = "test-only-secret-that-is-at-least-32-chars";
export const APP_URL = "postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/saqrih_test";
export const WORKER_URL = "postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/saqrih_test";
export const OWNER_URL = "postgres://saqrih_owner:dev-owner-pw@127.0.0.1:5432/saqrih_test";
export const LOG_FILE = join(tmpdir(), "saqrih-test-api.log");
export const STORAGE_DIR = join(tmpdir(), "saqrih-test-storage");
/** Test-only master key (32 bytes). */
export const TEST_MASTER_KEY = Buffer.from("test-only-master-key-32-bytes!!!").toString("base64");

export interface SeedUser { id: string; email: string; name: string; orgKey: string; roleKey: string; index: number }
export interface Seed {
  orgs: { key: string; id: string; kind: string; name: string }[];
  users: SeedUser[];
  memberships: { id: string; orgId: string; userId: string; status: string }[];
  multi: SeedUser;
  agencyOwner: SeedUser;
  branches: { id: string; orgId: string; name: string }[];
  departments: { id: string; orgId: string; name: string }[];
  employees: { id: string; orgId: string; orgKey: string; staffNo: string; fullName: string; workEmail: string }[];
  documents: { id: string; orgId: string; typeId: string; employeeId: string | null; expiresInDays: number }[];
}

/** Bearer token for the first user with `roleKey` in org `orgKey`, with that org selected. */
export const tokenFor = async (s: Seed, orgKey: string, roleKey: string, nth = 0) =>
  token(user(s, orgKey, roleKey, nth).id, orgId(s, orgKey));

export function loadSeed(): Seed {
  return JSON.parse(readFileSync(join(tmpdir(), "saqrih-test-seed.json"), "utf8")) as Seed;
}

export const orgId = (s: Seed, key: string) => {
  const o = s.orgs.find((x) => x.key === key);
  if (!o) throw new Error(`no org ${key}`);
  return o.id;
};

export const user = (s: Seed, orgKey: string, roleKey: string, nth = 0) => {
  const u = s.users.filter((x) => x.orgKey === orgKey && x.roleKey === roleKey)[nth];
  if (!u) throw new Error(`no user ${orgKey}/${roleKey}/${nth}`);
  return u;
};

export const issuer = new DevTokenVerifier(SECRET);
export const token = (userId: string, org: string | null, mfa = true) => issuer.issue({ userId, orgId: org, mfa });

export async function startApp(extra: Record<string, string> = {}): Promise<{ app: INestApplication; http: ReturnType<typeof request> }> {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_APP_URL: APP_URL,
    DEV_AUTH_ENABLED: "true",
    DEV_AUTH_SECRET: SECRET,
    LOG_LEVEL: "info",
    DOCUMENT_MASTER_KEY: TEST_MASTER_KEY,
    STORAGE_DIR,
    ...extra,
  });
  const log = createLogger("info", createWriteStream(LOG_FILE, { flags: "a" }));
  const app = await createApp(config, log);
  await app.init();
  return { app, http: request(app.getHttpServer()) };
}

export async function withDb<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Worker dependencies for in-process passes (runOnce) with a capture email provider and the test log. */
export function testWorkerDeps(): WorkerDeps & { email: CaptureEmailProvider } {
  return {
    db: new DbService(WORKER_URL),
    crypto: new FieldCrypto(TEST_MASTER_KEY),
    store: new LocalBlobStore(STORAGE_DIR),
    scanner: new DevEicarScanner(),
    email: new CaptureEmailProvider(),
    log: createLogger("info", createWriteStream(LOG_FILE, { flags: "a" }), "saqrih-worker"),
  };
}

/**
 * Each test file runs in ONE Qatar day, for the test and for the product: the day it started. Without this, a run
 * that crossed midnight in Qatar (21:00 UTC) created a document on one day and checked it on the next.
 */
export function oneDayClock(start: Date): () => Date {
  const end = Date.parse(`${qatarToday(start)}T23:59:59+03:00`);
  return () => new Date(Math.min(Date.now(), end));
}
clock.now = oneDayClock(new Date());
export const qToday = () => qatarToday();
export const inDays = (n: number) => new Date(Date.parse(`${qToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** End of today in Qatar (23:59 local): every reminder due today is claimable, nothing due tomorrow. */
export const endOfQatarToday = () => new Date(`${qToday()}T23:59:00+03:00`);
