import { existsSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { INestApplication } from "@nestjs/common";
import { loadConfig } from "@saqrih/config";
import { SignJWT } from "jose";
import { createLogger, scrub } from "../src/logging/logger";
import { LOG_FILE, SECRET, TEST_MASTER_KEY, loadSeed, orgId, startApp, token, user, type Seed } from "./helpers";

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

describe("authentication", () => {
  test("health is public; everything else needs a token", async () => {
    expect((await http.get("/health")).status).toBe(200);
    expect((await http.get("/me")).status).toBe(401);
    expect((await http.get(`/orgs/${orgId(s, "A")}`)).status).toBe(401);
  });

  test("garbage, tampered, wrong-secret and expired tokens are rejected", async () => {
    const good = await token(user(s, "A", "hr_manager").id, orgId(s, "A"));
    const [h, p] = good.split(".");
    const tampered = `${h}.${p}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
    const wrongKey = await new SignJWT({ org: orgId(s, "A") })
      .setProtectedHeader({ alg: "HS256" }).setSubject(user(s, "A", "hr_manager").id)
      .setIssuer("saqrih-dev-issuer").setAudience("saqrih-api").setExpirationTime("5m")
      .sign(new TextEncoder().encode("another-secret-that-is-also-32-chars-long"));
    const expired = await new SignJWT({ org: orgId(s, "A") })
      .setProtectedHeader({ alg: "HS256" }).setSubject(user(s, "A", "hr_manager").id)
      .setIssuer("saqrih-dev-issuer").setAudience("saqrih-api").setIssuedAt(1).setExpirationTime(2)
      .sign(new TextEncoder().encode(SECRET));
    for (const bad of ["x", tampered, wrongKey, expired, `${good} extra`]) {
      expect((await http.get("/me").set("Authorization", `Bearer ${bad}`)).status).toBe(401);
    }
  });

  test("config refuses dev auth in production", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", DATABASE_APP_URL: "postgres://x@y/z", DEV_AUTH_ENABLED: "true", DEV_AUTH_SECRET: SECRET, DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, STORAGE_DIR: "/x" }),
    ).toThrow(/DEV_AUTH_ENABLED must be false in production/);
  });

  test("config refuses the development storage, scanner and email providers in production", () => {
    const prod = { NODE_ENV: "production", DATABASE_APP_URL: "postgres://x@y/z", DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, STORAGE_DIR: "/x" };
    expect(() => loadConfig(prod)).toThrow(/STORAGE_DRIVER=local is refused in production/);
    expect(() => loadConfig(prod)).toThrow(/SCANNER=dev-eicar is refused in production/);
    expect(() => loadConfig(prod)).toThrow(/EMAIL_DRIVER=capture is refused in production/);
    expect(() => loadConfig({ ...prod, NODE_ENV: "development", DOCUMENT_MASTER_KEY: "c2hvcnQ=" })).toThrow(/DOCUMENT_MASTER_KEY: must be 32 bytes/);
  });

  test("dev token endpoint validates its body", async () => {
    expect((await http.post("/dev/token").send({ userId: "nope" })).status).toBe(400);
    expect((await http.post("/dev/token").send({ userId: user(s, "A", "hr_manager").id, orgId: orgId(s, "A") })).status).toBe(200);
  });

  test("errors carry no stack traces or internal messages", async () => {
    const r = await http.get("/orgs/x").set("Authorization", "Bearer x");
    expect(Object.keys(r.body).sort()).toEqual(["error", "requestId"]);
  });
});

describe("log redaction", () => {
  test("scrub removes QIDs, IBANs, emails and JWTs from any text", () => {
    const line = scrub("qid 28935601234 iban QA11QNBA100000000015240729615 mail a.b@sample.test jwt eyJhbGciOiJI.eyJzdWIiOiIx.abcdefghijkl");
    expect(line).not.toMatch(/28935601234|QA11QNBA|a\.b@sample|eyJhbGci/);
  });

  test("a logger call with sensitive fields is written scrubbed", async () => {
    const sink = new PassThrough();
    const chunks: string[] = [];
    sink.on("data", (d: Buffer) => chunks.push(d.toString()));
    const log = createLogger("info", sink);
    log.info({ qid: "29160805567", iban: "QA12CBQA100000000025017265688", note: "contact maria@sample.test" }, "test");
    await new Promise((r) => setTimeout(r, 50));
    const out = chunks.join("");
    expect(out).toContain("[REDACTED_QID]");
    expect(out).not.toMatch(/29160805567|QA12CBQA|maria@sample/);
  });

  test("the API log from this whole run contains no seeded emails, QIDs, IBANs or tokens", async () => {
    // Generate traffic that would leak if logging were careless.
    const t = await token(user(s, "A", "company_admin").id, orgId(s, "A"));
    await http.post(`/orgs/${orgId(s, "A")}/members`).set("Authorization", `Bearer ${t}`).send({ email: "leak.check@sample.test", roleKey: "hr_manager" });
    await http.get(`/orgs/28935601234`).set("Authorization", `Bearer ${t}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(LOG_FILE)).toBe(true);
    const log = readFileSync(LOG_FILE, "utf8");
    expect(log.length).toBeGreaterThan(0);
    for (const u of s.users) expect(log).not.toContain(u.email);
    expect(log).not.toContain("leak.check@sample.test");
    expect(log).not.toMatch(/(?<!\d)\d{11}(?!\d)/);
    expect(log).not.toMatch(/QA\d{2}[A-Z]{4}/);
    expect(log).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\./);
  });
});
