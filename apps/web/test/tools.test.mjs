// M7 end-to-end tests: the public free tools on the production build. Two web servers: drafts off (the
// default) and drafts in preview. Both point API_URL at a closed port, which proves the tools need no
// API, no session and no stored data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OFF = "http://127.0.0.1:3131";
const PREVIEW = "http://127.0.0.1:3132";
const procs = [];

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

before(async () => {
  const nextBin = join(here, "..", "node_modules", "next", "dist", "bin", "next");
  const env = { ...process.env, API_URL: "http://127.0.0.1:1", NEXT_TELEMETRY_DISABLED: "1", WEB_DEV_AUTH: "", WEB_DEMO: "" };
  delete env.NODE_ENV;
  for (const [url, drafts] of [[OFF, ""], [PREVIEW, "preview"]]) {
    const port = new URL(url).port;
    procs.push(spawn(process.execPath, [nextBin, "start", "-p", port, "-H", "127.0.0.1"], { cwd: join(here, ".."), env: { ...env, FREE_TOOLS_DRAFTS: drafts }, stdio: "ignore" }));
  }
  await waitFor(`${OFF}/tools`);
  await waitFor(`${PREVIEW}/tools`);
});

after(() => {
  for (const p of procs) p.kill();
});

const get = async (base, path, headers = {}) => {
  const r = await fetch(`${base}${path}`, { headers, redirect: "manual" });
  return { status: r.status, body: await r.text(), headers: r.headers };
};

test("index: nine tools; general and checked ones linked; the remaining draft marked and not linked while off", async () => {
  const r = await get(OFF, "/tools");
  assert.equal(r.status, 200);
  assert.ok(!r.headers.get("set-cookie"), "no cookie for a public page");
  for (const id of ["service-duration", "wage-rates", "renewal-planner", "gratuity", "final-settlement", "annual-leave", "overtime", "notice-period"]) assert.ok(r.body.includes(`href="/tools/${id}"`), id);
  assert.ok(!r.body.includes(`href="/tools/minimum-wage"`), "the draft is not linked while off");
  assert.equal((r.body.match(/>Checked against the law</g) ?? []).length, 5);
  // Count rendered badges only (the RSC payload repeats the text in a script).
  assert.equal((r.body.match(/>Draft: rules being checked</g) ?? []).length, 1);
  const p = await get(PREVIEW, "/tools");
  assert.ok(p.body.includes('href="/tools/minimum-wage"'), "linked in preview");
});

test("drafts are off by default: no form, no numbers, no summary, even with inputs in the URL", async () => {
  const r = await get(OFF, "/tools/minimum-wage?basic=900&food=300&housing=500&asOf=2026-01-01");
  assert.equal(r.status, 200);
  assert.ok(r.body.includes("This calculator is waiting for its rules to be checked"));
  assert.ok(!r.body.includes('action="/tools/minimum-wage"'), "no calculator form");
  assert.ok(!r.body.includes('name="basic"'), "no inputs");
  assert.ok(!r.body.includes("Below the minimum"), "no result");
  assert.equal((await get(OFF, "/tools/minimum-wage/summary.txt?basic=900&asOf=2026-01-01")).status, 404);
  assert.equal((await get(OFF, "/tools/no-such-tool")).status, 404);
});

test("a general tool calculates from the URL, explains each step and offers a text summary", async () => {
  const q = "monthly=3000&dayBasis=30&hoursPerDay=8";
  const r = await get(OFF, `/tools/wage-rates?${q}`);
  assert.equal(r.status, 200);
  assert.match(r.body, /data-testid="headline">QAR 100\.00</);
  assert.ok(r.body.includes("Daily = monthly ÷ days"));
  assert.ok(r.body.includes("not an official determination"));
  assert.ok(!r.body.includes("DRAFT, NOT LEGAL ADVICE"), "a general tool is not a draft");
  const s = await fetch(`${OFF}/tools/wage-rates/summary.txt?${q}`);
  assert.equal(s.status, 200);
  assert.match(s.headers.get("content-disposition") ?? "", /attachment; filename="saqrih-wage-rates-summary.txt"/);
  const text = await s.text();
  assert.ok(text.includes("Daily rate: QAR 100.00") && text.includes("not an official determination"));
});

test("bad input is shown on the field, with aria-invalid and a message, and no result", async () => {
  const r = await get(OFF, "/tools/wage-rates?monthly=abc");
  assert.ok(r.body.includes("Please correct the highlighted fields."));
  assert.match(r.body, /id="f-monthly"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="f-monthly"/);
  assert.ok(r.body.includes('id="f-monthly-error"') && r.body.includes("Enter an amount like 3500"));
  assert.ok(!r.body.includes('data-testid="headline"'));
});

test("preview: the remaining draft computes under the draft banner, with what is still to be checked; the summary says DRAFT", async () => {
  const q = "basic=900&food=300&housing=500&asOf=2026-01-01";
  const r = await get(PREVIEW, `/tools/minimum-wage?${q}`);
  assert.ok(r.body.includes("DRAFT, NOT LEGAL ADVICE."));
  assert.match(r.body, /data-testid="headline">Below the minimum</);
  assert.ok(r.body.includes("Still to be checked"));
  const text = await (await fetch(`${PREVIEW}/tools/minimum-wage/summary.txt?${q}`)).text();
  assert.ok(text.includes("DRAFT: these rules have not yet been checked against the official text of the law"));
});

test("checked tools: on by default, with what they were checked against, the article sources, and no draft banner", async () => {
  const q = "startDate=2016-01-17&endDate=2026-11-27&lastBasic=12000";
  const r = await get(OFF, `/tools/gratuity?${q}`);
  assert.match(r.body, /data-testid="headline">QAR 91,318\.36</);
  assert.ok(r.body.includes("Checked on 2026-11-29 against the texts of the law listed under Sources"));
  assert.ok(r.body.includes("Not reviewed by a lawyer; not legal advice."));
  assert.ok(r.body.includes("Labour Law No. 14 of 2004, Arts. 1, 3, 8, 54, 56, 61, 72 (English translation as originally issued; the Arabic text prevails, Art. 9)"));
  assert.ok(!r.body.includes("DRAFT, NOT LEGAL ADVICE"));
  assert.ok(!r.body.includes('name="dailyBasis"'), "Art. 8 fixes the daily basis; no choice offered");
  const text = await (await fetch(`${OFF}/tools/gratuity/summary.txt?${q}`)).text();
  assert.ok(text.includes("Checked on 2026-11-29 against the texts listed under Sources") && text.includes("Not reviewed by a lawyer"));
  const fs = await get(OFF, "/tools/final-settlement?startDate=2016-01-17&endDate=2026-11-27&lastBasic=12000&untakenLeaveDays=10&noticeDaysNotGiven=30&unpaidWages=500&owed=318.36");
  assert.match(fs.body, /data-testid="headline">QAR 107,500\.00</);
  const notice = await get(OFF, "/tools/notice-period?startDate=2026-01-01&noticeOn=2026-03-01&situation=probation_worker_leaves&contractMonths=2");
  assert.match(notice.body, /data-testid="headline">2 months</);
  assert.ok(notice.body.includes("Decree-Law No. 18 of 2020"));
});

test("privacy and security: strict CSP, no third-party resources, no cookies, works with the API down", async () => {
  for (const path of ["/tools", "/tools/renewal-planner?expiresOn=2027-06-30&leadDays=45&today=2027-01-01"]) {
    const r = await get(OFF, path);
    assert.equal(r.status, 200, path); // API_URL is a closed port: no API dependency
    const csp = r.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    assert.match(csp, /style-src 'self' 'nonce-[^']+'(;|$)/);
    assert.match(csp, /connect-src 'self'/);
    assert.doesNotMatch(r.body, /<(script|link|img)[^>]+(src|href)="https?:\/\//, `${path}: no third-party resources`);
    assert.doesNotMatch(r.body, /\sstyle="/);
    assert.ok(!r.headers.get("set-cookie"));
  }
});

test("Arabic: right-to-left page, Arabic labels, the English-only explanation is marked as English", async () => {
  const r = await get(OFF, "/tools/service-duration?startDate=2020-01-15&endDate=2025-01-14", { cookie: "saqrih_lang=ar" });
  assert.match(r.body, /<html lang="ar" dir="rtl"/);
  assert.ok(r.body.includes("أول يوم عمل"));
  assert.ok(r.body.includes("شرح هذه الأداة بالإنجليزية"));
  assert.match(r.body, /<h2 id="result" lang="en" dir="ltr">Service<\/h2>/);
});

test("accessibility and keyboard (static): axe clean; skip link first; one h1", async () => {
  const { JSDOM } = await import("jsdom");
  const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const pages = [
    [OFF, "/tools"],
    [OFF, "/tools/minimum-wage"],
    [OFF, "/tools/gratuity?startDate=2016-01-17&endDate=2026-11-27&lastBasic=12000"],
    [OFF, "/tools/final-settlement?startDate=2016-01-17&lastBasic=12000&untakenLeaveDays=5"],
    [OFF, "/tools/wage-rates?monthly=abc"],
    [OFF, "/tools/renewal-planner?expiresOn=2026-12-01&today=2027-01-01"],
    [PREVIEW, "/tools/minimum-wage?basic=900&foodProvided=on&housing=500&asOf=2026-01-01"],
  ];
  for (const [base, p] of pages) {
    const { body } = await get(base, p);
    const dom = new JSDOM(body, { runScripts: "outside-only", pretendToBeVisual: true });
    dom.window.eval(axeSource);
    const result = await dom.window.axe.run(dom.window.document, { rules: { "color-contrast": { enabled: false } } });
    assert.deepEqual([p, Array.from(result.violations, (v) => `${v.id} (${v.nodes.length})`)], [p, []]);
    const doc = dom.window.document;
    assert.equal(doc.querySelector("a[href], button, input, select")?.getAttribute("href"), "#main", `${p}: skip link first`);
    assert.equal(doc.querySelectorAll("h1").length, 1, `${p}: one h1`);
    dom.window.close();
  }
});
