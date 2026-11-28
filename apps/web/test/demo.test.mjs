// M6.2 end-to-end tests: the local demo mode (ADR-016) and pilot polish. The production build runs
// with WEB_DEMO=local in front of a real API on its own database seeded with the demo company.
// Covers: persona sign-in only on loopback Host names (web and API), the refusal of dev sign-in in a
// production build without the demo flag, the demo banner, the getting-started checklist, the import
// template and wizard help, readable errors, no inline styles under a strict style CSP, and static
// keyboard checks (skip link, tab order, one h1).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const API_PORT = 3121;
const WEB_PORT = 3122;
const REFUSED_PORT = 3123;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = "saqrih_webtest3";
const SECRET = "web-test-only-secret-that-is-32-chars-long";
const procs = [];
let s;

async function waitFor(url, ok = (st) => st < 500) {
  for (let i = 0; i < 120; i += 1) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (ok(r.status)) return r.status;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

before(async () => {
  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed", "--demo"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed({ demo: true });
  const dir = mkdtempSync(join(tmpdir(), "saqrih-webtest3-"));
  const personas = join(dir, "personas.json");
  const per = spawnSync(process.execPath, [join(root, "scripts", "dev-personas.mjs"), personas, "--demo"], { encoding: "utf8" });
  assert.equal(per.status, 0, per.stderr);
  const apiEnv = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(API_PORT),
    DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
    DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
    DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
    STORAGE_DIR: join(dir, "storage"),
    LOG_LEVEL: "silent",
    DEV_AUTH_ENABLED: "true",
    DEV_AUTH_SECRET: SECRET,
  };
  procs.push(spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], { env: apiEnv, stdio: "ignore" }));
  const nextBin = join(here, "..", "node_modules", "next", "dist", "bin", "next");
  const webEnv = { ...process.env, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "true", DEV_PERSONAS_FILE: personas };
  delete webEnv.NODE_ENV;
  procs.push(spawn(process.execPath, [nextBin, "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], { cwd: join(here, ".."), env: { ...webEnv, WEB_DEMO: "local" }, stdio: "ignore" }));
  // The same production build with dev sign-in asked for but no demo flag: must refuse to serve.
  procs.push(spawn(process.execPath, [nextBin, "start", "-p", String(REFUSED_PORT), "-H", "127.0.0.1"], { cwd: join(here, ".."), env: { ...webEnv, WEB_DEMO: "" }, stdio: "ignore" }));
  await waitFor(`${API}/health`);
  await waitFor(`${WEB}/sign-in`);
});

after(() => {
  for (const p of procs) p.kill();
});

const org = (k) => s.orgs.find((o) => o.key === k).id;
const userOf = (k, role) => s.users.find((u) => u.orgKey === k && u.roleKey === role);
async function tokenFor(userId, orgId) {
  const r = await fetch(`${API}/dev/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId, orgId, mfa: true }) });
  return (await r.json()).token;
}
const cookieFor = async (k, role) => `saqrih_session=${await tokenFor(userOf(k, role).id, org(k))}`;
const html = async (path, cookie) => {
  const r = await fetch(`${WEB}${path}`, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  return { status: r.status, body: await r.text(), headers: r.headers };
};
const post = (path, cookie, fields) =>
  fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, origin: WEB, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
const multipart = (path, cookie, fields, file) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append("file", new Blob([file.bytes], { type: file.type }), file.name);
  return fetch(`${WEB}${path}`, { method: "POST", redirect: "manual", headers: { cookie, origin: WEB }, body: fd });
};
const locationOf = (r) => r.headers.get("location") ?? "";

/** A raw HTTP request with a chosen Host header (fetch does not allow overriding Host). */
function rawRequest(port, path, { method = "GET", host, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { ...headers, host } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const persona = (k, role) => `${userOf(k, role).id}:${org(k)}`;

test("demo: the sign-in page shows the banner, the tour and the new-signup company; signing in works over http", async () => {
  const page = await html("/sign-in");
  assert.equal(page.status, 200);
  assert.ok(page.body.includes("Demo on this computer: synthetic data only."));
  assert.ok(page.body.includes("Suggested tour"));
  assert.ok(page.body.includes('label="Qatar Bay Logistics W.L.L. (sample, new signup)"'));
  const r = await post("/auth/sign-in", "", { persona: persona("E", "company_admin"), back: "/home" });
  assert.equal(r.status, 303);
  assert.equal(locationOf(r), "/home");
  const cookie = r.headers.get("set-cookie") ?? "";
  assert.match(cookie, /saqrih_session=/);
  assert.match(cookie, /HttpOnly/i);
  assert.doesNotMatch(cookie, /;\s*Secure/i); // plain http on loopback: a Secure cookie would be dropped
  const home = await html("/home", cookie.split(";")[0]);
  assert.ok(home.body.includes("Demo on this computer"), "banner on app pages too");
});

test("demo: persona sign-in only for loopback Host names (DNS rebinding), on the web and the API", async () => {
  const body = new URLSearchParams({ persona: persona("A", "hr_manager"), back: "/home" }).toString();
  const form = { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) };
  for (const host of [`localhost:${WEB_PORT}`, `127.0.0.1:${WEB_PORT}`]) {
    const ok = await rawRequest(WEB_PORT, "/auth/sign-in", { method: "POST", host, headers: { ...form, origin: `http://${host}` }, body });
    assert.equal(ok.status, 303, host);
  }
  const evil = `rebind.example:${WEB_PORT}`;
  const refused = await rawRequest(WEB_PORT, "/auth/sign-in", { method: "POST", host: evil, headers: { ...form, origin: `http://${evil}` }, body });
  assert.equal(refused.status, 404);
  assert.ok(!refused.headers["set-cookie"]);
  const pageViaEvil = await rawRequest(WEB_PORT, "/sign-in", { host: evil });
  assert.ok(!pageViaEvil.body.includes('name="persona"'), "no persona list for a non-loopback Host");

  const tokenBody = JSON.stringify({ userId: userOf("A", "hr_manager").id, orgId: org("A"), mfa: true });
  const json = { "content-type": "application/json", "content-length": Buffer.byteLength(tokenBody) };
  assert.equal((await rawRequest(API_PORT, "/dev/token", { method: "POST", host: `127.0.0.1:${API_PORT}`, headers: json, body: tokenBody })).status, 200);
  assert.equal((await rawRequest(API_PORT, "/dev/token", { method: "POST", host: `rebind.example:${API_PORT}`, headers: json, body: tokenBody })).status, 404);
});

test("a production build with WEB_DEV_AUTH=true but without WEB_DEMO=local refuses to serve", async () => {
  const status = await waitFor(`http://127.0.0.1:${REFUSED_PORT}/sign-in`, () => true);
  assert.equal(status, 500);
  const page = await fetch(`http://127.0.0.1:${REFUSED_PORT}/sign-in`);
  assert.ok(!(await page.text()).includes('name="persona"'));
  const signIn = await fetch(`http://127.0.0.1:${REFUSED_PORT}/auth/sign-in`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: `http://127.0.0.1:${REFUSED_PORT}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ persona: persona("A", "hr_manager") }).toString(),
  });
  assert.equal(signIn.status, 500);
  assert.ok(!signIn.headers.get("set-cookie"));
});

test("getting started: a new company sees the checklist, steps tick from real data; established companies do not", async () => {
  const c = await cookieFor("E", "company_admin");
  const first = await html("/home", c);
  assert.ok(first.body.includes("Getting started"));
  assert.match(first.body, /0<!-- --> of <!-- -->4<!-- --> done|0 of 4 done/);
  assert.match(first.body, /<a href="\/imports">Add your employees/);
  const created = await post("/actions/employees/create", c, { staffNo: "E-1", fullName: "First Hire (sample)", nationality: "np", status: "active", back: "/employees/new" });
  assert.match(locationOf(created), /^\/employees\/[0-9a-f-]{36}/);
  const second = await html("/home", c);
  assert.match(second.body, /1<!-- --> of <!-- -->4<!-- --> done|1 of 4 done/);
  assert.match(second.body, /<li data-done="true">/);
  assert.ok(!(await html("/home", await cookieFor("A", "hr_manager"))).body.includes("Getting started"));
  // An auditor can do none of the steps: no checklist.
  assert.ok(!(await html("/home", await cookieFor("A", "auditor"))).body.includes("Getting started"));
});

test("import: the template's headers map every field; the wizard says how dates were read and explains blockers", async () => {
  const c = await cookieFor("E", "company_admin");
  const tpl = await fetch(`${WEB}/imports/template.csv`, { headers: { cookie: c } });
  assert.equal(tpl.status, 200);
  assert.match(tpl.headers.get("content-disposition") ?? "", /attachment/);
  // Raw bytes: Response.text() would silently drop the BOM while decoding.
  const bytes = Buffer.from(await tpl.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "starts with a UTF-8 BOM for Excel");
  const header = bytes.subarray(3).toString("utf8").trim();
  assert.equal(header.split(",").length, 11);
  // Dates that read either way (03/04/2024): the API needs an explicit format.
  const csv = `${header}\r\nE-10,Template Row (sample),np,Driver,,,03/04/2024,,active,,\r\nE-11,Second Row (sample),in,Cleaner,,,05/06/2024,,active,,\r\n`;
  const up = await multipart("/actions/imports/upload", c, { back: "/imports" }, { bytes: Buffer.from(csv), type: "text/csv", name: "from-template.csv" });
  const id = locationOf(up).match(/^\/imports\/([0-9a-f-]{36})/)?.[1];
  assert.ok(id, locationOf(up));
  const step1 = await html(`/imports/${id}`, c);
  const selected = [...step1.body.matchAll(/<select name="col_(\w+)">(?:(?!<\/select>).)*?<option value="(\d+)" selected=""/gs)].map((m) => m[1]);
  assert.equal(selected.length, 11, `pre-selected: ${selected.join(",")}`);
  assert.ok(step1.body.includes("Staff number and name are required."));
  const fields = (dateFormat) => {
    const f = { id, back: `/imports/${id}`, onExisting: "skip", dateFormat };
    ["staffNo", "fullName", "nationality", "jobTitle", "branch", "department", "joinedOn", "leftOn", "status", "workEmail", "phone"].forEach((k, i) => (f[`col_${k}`] = String(i)));
    return f;
  };
  await post("/actions/imports/preview", c, fields(""));
  const blocked = await html(`/imports/${id}`, c);
  assert.ok(blocked.body.includes("Every date in the file could be day-first or month-first."));
  assert.ok(!blocked.body.includes('id="step-commit"'), "no import step while blocked");
  await post("/actions/imports/preview", c, fields("DMY"));
  const chosen = await html(`/imports/${id}`, c);
  assert.ok(chosen.body.includes("Dates read as DD/MM/YYYY"));
  assert.ok(chosen.body.includes("(as you chose)"));
  assert.match(chosen.body, /<select name="dateFormat">(?:(?!<\/select>).)*<option value="DMY" selected=""/s, "the choice stays selected");
  assert.ok(chosen.body.includes('id="step-commit"'), "the import step appears once the format is chosen");
  // Readable error instead of the bare code.
  const noConfirm = await post("/actions/imports/commit", c, { id, create: "2", update: "0", back: `/imports/${id}` });
  const err = await html(locationOf(noConfirm), c);
  assert.ok(err.body.includes("Tick the confirmation box first."));

  // An unambiguous file: "detected", and the select stays on Auto.
  const iso = `${header}\r\nE-20,Iso Row (sample),np,Driver,,,2024-04-25,,active,,\r\n`;
  const up2 = await multipart("/actions/imports/upload", c, { back: "/imports" }, { bytes: Buffer.from(iso), type: "text/csv", name: "iso.csv" });
  const id2 = locationOf(up2).match(/^\/imports\/([0-9a-f-]{36})/)[1];
  await post("/actions/imports/preview", c, { ...fields(""), id: id2, back: `/imports/${id2}` });
  const detected = await html(`/imports/${id2}`, c);
  assert.ok(detected.body.includes("Dates read as YYYY-MM-DD"));
  assert.ok(detected.body.includes("(detected from the file)"));
});

const PAGES = ["/sign-in", "/home", "/employees", "/employees/new", "/documents", "/calendar", "/imports", "/cases", "/notifications", "/settings/members", "/settings/delegations"];

test("styles: strict style-src in production and no inline style attributes or un-nonced <style> on any page", async () => {
  const c = await cookieFor("A", "company_admin");
  for (const p of PAGES) {
    const r = await html(p, p === "/sign-in" ? undefined : c);
    assert.equal(r.status, 200, p);
    const csp = r.headers.get("content-security-policy") ?? "";
    const style = csp.split(";").map((x) => x.trim()).find((x) => x.startsWith("style-src")) ?? "";
    assert.match(style, /^style-src 'self' 'nonce-[A-Za-z0-9+/=]+'$/, `${p}: ${style}`);
    assert.doesNotMatch(r.body, /\sstyle="/, `${p} has an inline style attribute`);
    const nonce = style.match(/'nonce-([^']+)'/)[1];
    for (const m of r.body.matchAll(/<style\b[^>]*>/g)) assert.ok(m[0].includes(`nonce="${nonce}"`), `${p}: ${m[0]}`);
  }
  // And none in the source either, so the rule cannot regress unnoticed in a page not listed above.
  const offenders = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.tsx$/.test(e.name) && /\sstyle=\{/.test(readFileSync(f, "utf8"))) offenders.push(f);
    }
  };
  walk(join(here, "..", "src"));
  assert.deepEqual(offenders, []);
});

test("keyboard (static): skip link first and visible on focus, no positive tabindex, one h1 per page, translated landmarks", async () => {
  const { JSDOM } = await import("jsdom");
  const c = await cookieFor("A", "company_admin");
  for (const p of PAGES.filter((x) => x !== "/sign-in")) {
    const { body } = await html(p, c);
    const doc = new JSDOM(body).window.document;
    const focusable = [...doc.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, [tabindex]")];
    assert.equal(focusable[0]?.getAttribute("href"), "#main", `${p}: the skip link is the first stop`);
    assert.ok(doc.getElementById("main"), `${p}: skip target exists`);
    assert.deepEqual(focusable.filter((e) => Number(e.getAttribute("tabindex")) > 0).map((e) => e.outerHTML), [], `${p}: positive tabindex`);
    assert.equal(doc.querySelectorAll("h1").length, 1, `${p}: one h1`);
  }
  const css = readFileSync(join(here, "..", "src", "app", "globals.css"), "utf8");
  assert.match(css, /\.skip-link:focus[^{]*\{[^}]*inset-block-start:\s*var\(--space\)/, "the skip link moves on screen when focused");
  // Arabic: landmarks and the skip link are translated too.
  const ar = await html("/home", `${c}; saqrih_lang=ar`);
  assert.ok(ar.body.includes('aria-label="القائمة الرئيسية"'));
  assert.ok(ar.body.includes("انتقل إلى المحتوى"));
});

test("accessibility: axe finds no violations on the demo sign-in, the checklist and the wizard pages", async () => {
  const { JSDOM } = await import("jsdom");
  const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const e = await cookieFor("E", "company_admin");
  const list = await (await fetch(`${API}/orgs/${org("E")}/employee-imports`, { headers: { Authorization: `Bearer ${e.split("=")[1]}` } })).json();
  const pages = [["/sign-in"], ["/home", e], ["/imports", e], ...list.items.slice(0, 2).map((b) => [`/imports/${b.id}`, e]), ["/settings/members", e]];
  for (const [p, cookie] of pages) {
    const { body } = await html(p, cookie);
    const dom = new JSDOM(body, { runScripts: "outside-only", pretendToBeVisual: true });
    dom.window.eval(axeSource);
    const result = await dom.window.axe.run(dom.window.document, { rules: { "color-contrast": { enabled: false } } });
    assert.deepEqual([p, Array.from(result.violations, (v) => `${v.id} (${v.nodes.length})`)], [p, []]);
    dom.window.close();
  }
});

// Keep the personas file format in step with what the sign-in page expects.
test("dev-personas --demo includes the new-signup admin", () => {
  const out = join(mkdtempSync(join(tmpdir(), "saqrih-personas-")), "p.json");
  assert.equal(spawnSync(process.execPath, [join(root, "scripts", "dev-personas.mjs"), out, "--demo"]).status, 0);
  const list = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(list.some((p) => p.orgId === org("E") && p.role === "company_admin"));
  writeFileSync(out, "[]");
});
