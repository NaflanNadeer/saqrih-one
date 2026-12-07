// Real-browser tests (M7.1): the production build in Microsoft Edge or Google Chrome, driven by
// playwright-core with the browser already installed on the machine (no browser download). Checks what
// jsdom cannot: real keyboard focus and tab order, the CSP as the browser enforces it, colour contrast on
// rendered pixels, narrow-screen layout, and right-to-left rendering.
// If no installed Edge/Chrome is found the tests are skipped, and the reason is printed.
// Callbacks passed to page.evaluate run inside the browser, where these globals exist:
/* global document, window, getComputedStyle */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const API_PORT = 3141;
const WEB_PORT = 3142;
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DB = "saqrih_webtest4";
const procs = [];
let browser = null;
let skipReason = "";
let s;
const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

before(async () => {
  const { chromium } = await import("playwright-core");
  for (const channel of ["msedge", "chrome"]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch (e) {
      skipReason += `${channel}: ${String(e.message).split("\n")[0]}; `;
    }
  }
  if (!browser) {
    console.log(`# browser tests skipped: no installed Edge or Chrome (${skipReason})`);
    return;
  }
  const env = { ...process.env, DB_NAME: DB, NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed", "--demo"], { env, encoding: "utf8" });
  assert.equal(mig.status, 0, mig.stderr);
  s = (await import(pathToFileURL(join(root, "scripts", "seed-data.mjs")).href)).buildSeed({ demo: true });
  const dir = mkdtempSync(join(tmpdir(), "saqrih-webtest4-"));
  const personas = join(dir, "personas.json");
  assert.equal(spawnSync(process.execPath, [join(root, "scripts", "dev-personas.mjs"), personas, "--demo"]).status, 0);
  procs.push(
    spawn(process.execPath, [join(root, "apps", "api", "dist", "main.js")], {
      env: {
        ...process.env,
        NODE_ENV: "test",
        PORT: String(API_PORT),
        DATABASE_APP_URL: `postgres://saqrih_app:dev-app-pw@127.0.0.1:5432/${DB}`,
        DATABASE_WORKER_URL: `postgres://saqrih_worker:dev-worker-pw@127.0.0.1:5432/${DB}`,
        DOCUMENT_MASTER_KEY: Buffer.from("web-test-master-key-32-bytes!!!!").toString("base64"),
        STORAGE_DIR: join(dir, "storage"),
        LOG_LEVEL: "silent",
        DEV_AUTH_ENABLED: "true",
        DEV_AUTH_SECRET: "web-test-only-secret-that-is-32-chars-long",
      },
      stdio: "ignore",
    }),
  );
  const webEnv = { ...process.env, API_URL: API, NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "true", WEB_DEMO: "local", DEV_PERSONAS_FILE: personas, FREE_TOOLS_DRAFTS: "" };
  delete webEnv.NODE_ENV;
  procs.push(spawn(process.execPath, [join(here, "..", "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], { cwd: join(here, ".."), env: webEnv, stdio: "ignore" }));
  await waitFor(`${API}/health`);
  await waitFor(`${WEB}/sign-in`);
});

after(async () => {
  await browser?.close();
  for (const p of procs) p.kill();
});

const org = (k) => s.orgs.find((o) => o.key === k).id;
const userOf = (k, role) => s.users.find((u) => u.orgKey === k && u.roleKey === role);

/** A browser context signed in as a persona (cookie from the dev token, like the sign-in form sets). */
async function signedIn(k, role, opts = {}) {
  const r = await fetch(`${API}/dev/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: userOf(k, role).id, orgId: org(k), mfa: true }) });
  const { token } = await r.json();
  const ctx = await browser.newContext(opts);
  const cookies = [{ name: "saqrih_session", value: token, url: WEB, httpOnly: true, sameSite: "Lax" }];
  if (opts.lang) cookies.push({ name: "saqrih_lang", value: opts.lang, url: WEB });
  await ctx.addCookies(cookies);
  return ctx;
}

/** Collects CSP violations as the browser reports them. */
async function watchCsp(page) {
  const violations = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to (load|apply|execute)/i.test(m.text())) violations.push(m.text().slice(0, 200));
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => console.error(`Content Security Policy violation: ${e.violatedDirective} ${e.blockedURI}`));
  });
  return violations;
}

const maybe = (name, fn) => test(name, async (t) => (browser ? fn(t) : t.skip(`no installed Edge or Chrome: ${skipReason}`)));

maybe("keyboard only: the skip link is the first Tab stop and visible, and a persona can sign in without a mouse", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${WEB}/sign-in`);
  // The sign-in page has no skip link; Tab reaches the persona list, then the button.
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "persona");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON");
  await Promise.all([page.waitForURL(`${WEB}/home`), page.keyboard.press("Enter")]);
  // On an app page, the first Tab stop is the skip link, and it is on screen while focused.
  await page.keyboard.press("Tab");
  const skip = await page.evaluate(() => {
    const a = document.activeElement;
    const r = a.getBoundingClientRect();
    return { href: a.getAttribute("href"), top: r.top, height: r.height, width: r.width };
  });
  assert.equal(skip.href, "#main");
  assert.ok(skip.top >= 0 && skip.height > 10 && skip.width > 40, `visible when focused: ${JSON.stringify(skip)}`);
  await page.keyboard.press("Enter");
  assert.match(page.url(), /#main$/);
  await ctx.close();
});

maybe("forms work in a real browser: a new employee is created through the form (Origin check passes)", async () => {
  // Regression: with Referrer-Policy no-referrer, browsers send `Origin: null` on form posts and the CSRF
  // check refused every form. fetch-based tests set Origin themselves and could not see it.
  const ctx = await signedIn("E", "company_admin");
  const page = await ctx.newPage();
  await page.goto(`${WEB}/employees/new`);
  await page.fill('input[name="staffNo"]', "E-BROWSER-1");
  await page.fill('input[name="fullName"]', "Browser Created (sample)");
  await Promise.all([page.waitForURL(/\/employees\/[0-9a-f-]{36}/), page.click('form[action="/actions/employees/create"] button')]);
  assert.ok((await page.content()).includes("Browser Created (sample)"));
  await ctx.close();
});

maybe("focus is visible on every Tab stop of the dashboard (outline or ring drawn)", async () => {
  const ctx = await signedIn("A", "hr_manager");
  const page = await ctx.newPage();
  await page.goto(`${WEB}/home`);
  for (let i = 0; i < 15; i += 1) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(() => {
      const a = document.activeElement;
      const cs = getComputedStyle(a);
      return { tag: a.tagName, text: (a.textContent ?? "").trim().slice(0, 30), outline: cs.outlineStyle, width: parseFloat(cs.outlineWidth), shadow: cs.boxShadow };
    });
    assert.ok((f.outline !== "none" && f.width >= 2) || f.shadow !== "none", `stop ${i + 1} (${f.tag} "${f.text}") has no visible focus`);
  }
  await ctx.close();
});

maybe("the browser enforces the CSP and reports no violations: no blocked scripts or styles on any page", async () => {
  const pages = ["/home", "/employees", "/documents", "/calendar", "/imports", "/cases", "/settings/members", "/tools", "/tools/wage-rates?monthly=3000"];
  const ctx = await signedIn("A", "company_admin");
  for (const p of pages) {
    const page = await ctx.newPage();
    const violations = await watchCsp(page);
    await page.goto(`${WEB}${p}`, { waitUntil: "networkidle" });
    assert.deepEqual([p, violations], [p, []]);
    // Styles really applied (a blocked stylesheet would leave the default body margin).
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).marginTop), "0px", `${p}: stylesheet applied`);
    await page.close();
  }
  await ctx.close();
});

maybe("axe in a real browser, colour contrast included, finds no violations", async () => {
  const pages = [
    ["E", "company_admin", "/home"],
    ["A", "hr_manager", "/home"],
    ["A", "hr_manager", "/employees"],
    ["A", "hr_manager", "/documents"],
    ["A", "hr_manager", "/cases"],
    ["A", "company_admin", "/settings/members"],
    ["A", "employee_self", "/my"],
    ["A", "employee_self", "/my/payslips"],
    ["A", "employee_self", "/my/leave"],
    ["A", "hr_manager", "/leave"],
    ["A", "employee_self", "/my/requests"],
    ["A", "hr_manager", "/requests"],
    ["A", "hr_manager", "/announcements"],
    ["A", "hr_manager", "/attendance"],
    ["A", "hr_manager", "/reports"],
    ["A", "company_admin", "/settings/billing"],
    ["A", "employee_self", "/my/attendance"],
    ["A", "hr_manager", "/renewals"],
    ["A", "hr_manager", "/payroll"],
    [null, null, "/sign-in"],
    [null, null, "/tools"],
    [null, null, "/"],
    [null, null, "/pricing"],
    [null, null, "/contact"],
    [null, null, "/privacy"],
    [null, null, "/help"],
    [null, null, "/help/getting-started-personal"],
    [null, null, "/tools/wps-check"],
    [null, null, "/tools/renewal-planner?expiresOn=2026-12-01&today=2027-01-01"],
    [null, null, "/tools/wage-rates?monthly=abc"],
  ];
  for (const [k, role, p] of pages) {
    // bypassCSP only so axe itself can be injected; CSP enforcement is the previous test.
    const ctx = k ? await signedIn(k, role, { bypassCSP: true }) : await browser.newContext({ bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(`${WEB}${p}`, { waitUntil: "networkidle" });
    await page.addScriptTag({ content: axeSource });
    const violations = await page.evaluate(async () => {
      const r = await window.axe.run(document);
      return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    });
    assert.deepEqual([p, violations], [p, []]);
    await ctx.close();
  }
});

maybe("narrow phones (360 px): no sideways scrolling, tables stack, touch targets at least 44 px", async () => {
  const pages = ["/home", "/employees", "/documents", "/settings/members", "/tools", "/tools/gratuity"];
  const ctx = await signedIn("A", "company_admin", { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  for (const p of pages) {
    const page = await ctx.newPage();
    await page.goto(`${WEB}${p}`, { waitUntil: "networkidle" });
    const m = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      width: document.documentElement.clientWidth,
      small: [...document.querySelectorAll("button, select, input:not([type=hidden]):not([type=checkbox]), a.button")]
        .filter((e) => e.getBoundingClientRect().width > 0)
        .map((e) => ({ h: e.getBoundingClientRect().height, what: e.outerHTML.slice(0, 60) }))
        .filter((x) => x.h < 44),
    }));
    assert.ok(m.scroll <= m.width + 1, `${p}: page is ${m.scroll}px wide in a ${m.width}px viewport`);
    assert.deepEqual([p, m.small], [p, []]);
    await page.close();
  }
  await ctx.close();
});

maybe("Arabic renders right to left: the brand sits on the right, the language switch on the left", async () => {
  const ctx = await signedIn("A", "hr_manager", { lang: "ar" });
  const page = await ctx.newPage();
  await page.goto(`${WEB}/home`);
  assert.equal(await page.evaluate(() => document.documentElement.dir), "rtl");
  const pos = await page.evaluate(() => {
    const brand = document.querySelector("header span").getBoundingClientRect();
    const lang = document.querySelector('header button[lang="en"]').getBoundingClientRect();
    return { brand: brand.left, lang: lang.left, width: document.documentElement.clientWidth };
  });
  assert.ok(pos.brand > pos.width / 2, `brand on the right: ${JSON.stringify(pos)}`);
  assert.ok(pos.lang < pos.brand, "language switch to the left of the brand");
  await ctx.close();
});

maybe("worker pages on a phone, in Arabic: right to left, no sideways scrolling, 44 px targets, the report form works by keyboard", async () => {
  const ctx = await signedIn("A", "employee_self", { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, lang: "ar" });
  for (const p of ["/my", "/notifications", "/tools", "/tools/gratuity"]) {
    const page = await ctx.newPage();
    await page.goto(`${WEB}${p}`, { waitUntil: "networkidle" });
    const m = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      scroll: document.documentElement.scrollWidth,
      width: document.documentElement.clientWidth,
      small: [...document.querySelectorAll("button, select, summary, input:not([type=hidden]):not([type=checkbox]), a.button")]
        .filter((e) => e.getBoundingClientRect().width > 0)
        .map((e) => ({ h: Math.round(e.getBoundingClientRect().height), what: e.outerHTML.slice(0, 60) }))
        .filter((x) => x.h < 44),
    }));
    assert.equal(m.dir, "rtl", p);
    assert.ok(m.scroll <= m.width + 1, `${p}: page is ${m.scroll}px wide in a ${m.width}px viewport`);
    assert.deepEqual([p, m.small], [p, []]);
    await page.close();
  }
  // Keyboard: reach "I have renewed it", open it with Enter, and land in the date field.
  const page = await ctx.newPage();
  await page.goto(`${WEB}/my`);
  let tag = "";
  for (let i = 0; i < 30 && tag !== "SUMMARY"; i += 1) {
    await page.keyboard.press("Tab");
    tag = await page.evaluate(() => document.activeElement?.tagName ?? "");
  }
  assert.equal(tag, "SUMMARY", "the report toggle is reachable by Tab");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.closest("details").open), true);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("name")), "newExpiresOn");
  await ctx.close();
});
