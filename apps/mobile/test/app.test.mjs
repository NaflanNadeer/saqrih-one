// The employee app end to end: its browser preview at phone size, with a real API, worker and database.
// SHOTS=<folder> also saves a picture of each screen.
/* global document, window, getComputedStyle */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const web = createRequire(join(root, "apps", "web", "package.json"));
const { chromium } = web("playwright-core");
const axe = readFileSync(web.resolve("axe-core/axe.min.js"), "utf8");
const [API, APP] = ["http://127.0.0.1:3191", "http://127.0.0.1:3192"];
const DB = "saqrih_webtest8";
const PDF = "%PDF-1.4\n%sample letter\n%%EOF\n";
const procs = [];
let s, browser, page, names;

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    if (await fetch(url).then((r) => r.status < 500, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}
const start = (file, args, env) => procs.push(spawn(process.execPath, [join(root, file), ...args], { env: { ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent", ...env }, stdio: "ignore" }));

before(async () => {
  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed", "--demo"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed({ demo: true });
  const dir = mkdtempSync(join(tmpdir(), "saqrih-mobile-"));
  const people = join(dir, "people.json");
  assert.equal(spawnSync(process.execPath, [join(root, "scripts", "dev-personas.mjs"), people, "--demo"]).status, 0);
  const common = {
    DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
    DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
    DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
    STORAGE_DIR: join(dir, "files"),
  };
  start("apps/worker/dist/main.js", [], { ...common, WORKER_POLL_MS: "300" });
  start("apps/api/dist/main.js", [], { ...common, PORT: "3191", DEV_AUTH_ENABLED: "true", DEV_AUTH_SECRET: "web-test-only-secret-that-is-32-chars-long" });
  start("apps/mobile/scripts/preview.mjs", ["3192"], { API_URL: API, DEV_PERSONAS_FILE: people });
  await waitFor(`${API}/health`);
  await waitFor(APP);
  names = (await (await fetch(`${APP}/people.json`)).json()).map((p) => p.name);
  for (const channel of ["msedge", "chrome"]) browser ??= await chromium.launch({ channel, headless: true }).catch(() => undefined);
  assert.ok(browser, "Edge or Chrome is needed");
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  page.setDefaultTimeout(15_000);
});
after(async () => {
  await browser?.close();
  for (const p of procs) p.kill();
});

// Screens behind the current one stay in the page, switched off.
const visible = (l) => l.and(page.locator(":not([inert], [inert] *)")).filter({ visible: true }).first();
const button = (name) => visible(page.getByRole("button", { name, exact: true }));
const link = (name) => visible(page.getByRole("link", { name }));
const text = (t) => visible(page.getByText(t)).waitFor();
const heading = (name) => visible(page.getByRole("heading", { name, exact: true, level: 1 })).waitFor();
const tab = (name) => visible(page.getByRole("tab", { name })).click();
const attach = async () => {
  const chooser = page.waitForEvent("filechooser");
  await button("Choose a PDF").click();
  await (await chooser).setFiles({ name: "paper.pdf", mimeType: "application/pdf", buffer: Buffer.from(PDF) });
  await text("paper.pdf");
};
let shot = 0;
/** No accessibility violations, colour contrast included. "region" is about web page landmarks, which phone screens do not have. */
async function check(name) {
  await page.waitForTimeout(400); // screen transition
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${String((shot += 1)).padStart(2, "0")}-${name}.png`) });
  await page.evaluate(axe);
  const found = await page.evaluate(async () => (await window.axe.run(document, { rules: { region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).slice(0, 2).join(" | ")}`));
  assert.deepEqual([name, found], [name, []]);
}
async function hr(path, init = {}) {
  const org = s.orgs.find((o) => o.key === "A").id;
  const user = s.users.find((u) => u.orgKey === "A" && u.roleKey === "hr_manager").id;
  const t = await (await fetch(`${API}/dev/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: user, orgId: org, mfa: true }) })).json();
  const r = await fetch(`${API}/orgs/${org}${path}`, { ...init, headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json", ...init.headers } });
  assert.ok(r.ok, `${path}: ${r.status} ${r.ok ? "" : await r.text()}`);
  return r.json();
}

test("the calculators work before signing in, and say what is missing", async () => {
  await page.goto(APP);
  await heading("Saqrih One");
  await check("sign-in");
  await link(/Free tools/).click();
  await heading("Free tools");
  await check("tools");
  await link(/End-of-service gratuity|gratuity/i).click();
  await button("Calculate").click();
  await text("Required.");
  await check("tool");
});

test("a worker signs in, sees what is expiring and reports a renewal with its file", async () => {
  await page.goto(APP);
  await button(names[0]).click();
  await heading("Home");
  await text("Needs attention");
  await check("home");
  await tab("Documents");
  await heading("My documents");
  await check("documents");
  await visible(page.getByRole("link", { name: /Expired|Due soon|Valid/ })).click();
  await button("Send").click();
  await visible(page.getByRole("alert")).waitFor(); // no date yet
  await visible(page.getByRole("button", { name: /^New expiry date/ })).click();
  await button("Next year").click();
  await button("Next year").click();
  await visible(page.getByRole("button", { name: /^15 / })).click();
  await attach();
  await check("renewal");
  await button("Send").click();
  await text(/Waiting for HR to check/);
  const [sent] = (await hr("/renewal-submissions?status=pending")).items.filter((r) => r.employeeId === s.selfLinks[0].employeeId);
  assert.match(sent.newExpiresOn, /-15$/);
  assert.ok(sent.file, "with its file");
});

test("a worker asks for a certificate; HR's letter arrives and opens on the phone", async () => {
  await page.goto(APP);
  await button(names[0]).click();
  await tab("Requests");
  await button("Ask HR").click();
  await visible(page.getByRole("radio", { name: "Employment certificate" })).click();
  await visible(page.getByLabel("Details")).fill("For a visa");
  await attach();
  await visible(page.getByRole("checkbox", { name: "Urgent" })).click();
  await check("new-request");
  await button("Send").click();
  await heading("Employment certificate");
  const [r] = (await hr("/staff-requests?state=open")).items;
  assert.deepEqual([r.type, r.urgent], ["employment_certificate", true]);
  assert.equal((await hr(`/staff-requests/${r.id}`)).files.length, 1);
  await hr(`/staff-requests/${r.id}/files`, { method: "POST", body: PDF, headers: { "content-type": "application/pdf", "x-file-name": "letter.pdf" } });
  await hr(`/staff-requests/${r.id}/status`, { method: "POST", body: JSON.stringify({ status: "done", text: "Here is your letter" }) });
  for (let i = 0; i < 60 && (await hr(`/staff-requests/${r.id}`)).files.some((f) => f.scanStatus === "pending"); i += 1) await new Promise((x) => setTimeout(x, 250));

  await link(/Back/).click();
  await tab("Home");
  await link(/Notifications/).click();
  await heading("Notifications");
  await check("notifications");
  await link(/Employment certificate \(Finished\)/).click();
  await text("Here is your letter");
  await check("request");
  const download = page.waitForEvent("download");
  await button("letter.pdf").click();
  assert.equal(readFileSync(await (await download).path(), "utf8"), PDF);
});

test("leave: asked for, shown, withdrawn; payslips open", async () => {
  await page.goto(APP);
  await button(names[0]).click();
  await tab("Services");
  await heading("Services");
  await check("services");
  await link(/My leave/).click();
  for (const day of [/^First day/, /^Last day/]) {
    await visible(page.getByRole("button", { name: day })).click();
    if (day.source === "^First day") await button("Next month").click();
    await visible(page.getByRole("button", { name: /^1[25] / })).click();
  }
  await check("leave");
  await button("Send").click();
  await visible(page.getByRole("button", { name: /^Withdraw/ })).click();
  await text("Annual · Cancelled");
  await link(/Back/).click();
  // Running a payroll needs two more people; payroll.spec.ts covers the API's answer.
  const pay = { month: "2026-11", days: 30, basic: 2000, housing: 500, food: 300, transport: 0, overtime: 0, overtimeHours: 0, otherIncome: 0, deductions: 100, deductionCode: null, net: 2700 };
  await page.route("**/self/payslips", (r) => r.fulfill({ json: { items: [pay] } }));
  await link(/Payslips/).click();
  await heading("Payslips");
  await text("2700.00");
  await text("−100.00");
  await check("payslips");
});

test("Arabic is laid out right to left; signing out, an ended session and no connection are handled", async () => {
  await page.goto(APP);
  await button(names[0]).click();
  await tab("Profile");
  await visible(page.getByRole("radio", { name: "العربية" })).click();
  await heading("حسابي");
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("[role=tablist]")).direction), "rtl");
  await check("profile-ar");
  await tab("الرئيسية");
  await check("home-ar");
  await page.route("**/api/**", (r) => r.abort());
  await tab("المستندات");
  await text("لا يوجد اتصال. تحقق من الإنترنت وحاول مرة أخرى.");
  await page.unroute("**/api/**");
  await button("حاول مرة أخرى").click();
  await visible(page.getByRole("link", { name: /منتهٍ|منتهي|قريب|ساري|صالح/ })).waitFor();
  await page.route("**/api/**", (r) => r.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await tab("الطلبات");
  await heading("Saqrih One"); // the session ended: sign in again
  await page.unroute("**/api/**");
  await button(names[1]).click();
  await heading("الرئيسية");
  await tab("حسابي");
  await button("تسجيل الخروج").click();
  await heading("Saqrih One");
});

test("the preview answers this computer only, and offers employees only", async () => {
  assert.ok(names.length >= 2);
  const { request } = await import("node:http");
  const status = await new Promise((done) => request(`${APP}/people.json`, { headers: { host: "evil.test" } }, (r) => {
    // Read the reply to the end, so the connection closes cleanly instead of being reset after the test.
    r.resume();
    r.on("end", () => done(r.statusCode));
  }).on("error", () => done("reset")).end());
  assert.equal(status, 404);
  assert.match(await (await fetch(`${APP}/..%2f..%2fpackage.json`)).text(), /^<!DOCTYPE html>/i);
});
