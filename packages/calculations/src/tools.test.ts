import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANNUAL_LEAVE_RULE,
  InputError,
  type RuleMeta,
  TOOLS,
  findTool,
  isReleased,
  ruleInForce,
  serviceDuration,
  submitted,
  summaryText,
} from "./index";

const run = (id: string, values: Record<string, string>) => findTool(id)!.run(values);
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof InputError) return `${e.field}:${e.code}`;
    throw e;
  }
  return "no error";
};

test("rules: general and owner-approved rules are released, each approved rule checked against a primary text; drafts are not", () => {
  for (const t of TOOLS) {
    const r = t.rule;
    assert.ok(r.assumptions.length > 0 && r.limitations.length > 0, `${t.id}: assumptions and limitations`);
    if (r.status === "general") {
      assert.equal(r.framework, null, `${t.id}: a general tool states no legal framework`);
      assert.equal(isReleased(r), true);
    } else if (r.status === "owner-approved") {
      assert.equal(isReleased(r), true, t.id);
      assert.equal(r.approvedOn, "2026-11-29");
      assert.ok(r.sources.every((x) => x.kind === "primary" && x.checkedOn && x.url && x.copy?.startsWith("docs/sources/")), `${t.id}: primary text, linked, with the checked copy`);
      assert.doesNotMatch(r.version, /draft/);
      // Every assumption of a legal rule cites the article it relies on, or says why it is an assumption.
      assert.ok(r.assumptions.filter((a) => /Arts?\. \d/.test(a)).length >= r.assumptions.length - 2, `${t.id}: assumptions cite articles`);
    } else {
      assert.equal(r.status, "draft-pending-counsel", t.id);
      assert.equal(isReleased(r), false, `${t.id} must not be released`);
      assert.ok(r.openQuestions.length > 0, `${t.id}: open questions`);
      assert.match(r.version, /-draft$/);
    }
  }
  const counsel: RuleMeta = { ...ANNUAL_LEAVE_RULE, status: "counsel-approved", openQuestions: [], approvedBy: undefined, approvedOn: undefined };
  assert.equal(isReleased(counsel), false, "approval needs who and when");
  assert.equal(isReleased({ ...counsel, approvedBy: "Counsel (example)", approvedOn: "2027-01-01" }), true);
  assert.deepEqual(
    TOOLS.map((t) => [t.id, t.rule.status]),
    [
      ["service-duration", "general"],
      ["wage-rates", "general"],
      ["renewal-planner", "general"],
      ["gratuity", "owner-approved"],
      ["final-settlement", "owner-approved"],
      ["annual-leave", "owner-approved"],
      ["overtime", "owner-approved"],
      ["notice-period", "owner-approved"],
      ["minimum-wage", "owner-approved"],
    ],
  );
});

test("rules: owner approval releases a rule only with sign-off, no open questions, and every primary source checked", () => {
  const primary = { title: "Labour Law Art. 79", kind: "primary" as const, url: "https://www.almeezan.qa/example" };
  const base: RuleMeta = { ...ANNUAL_LEAVE_RULE, status: "owner-approved", openQuestions: [], approvedBy: "Owner", approvedOn: "2026-11-28", sources: [{ ...primary, checkedOn: "2026-11-28" }] };
  assert.equal(isReleased(base), true);
  assert.equal(isReleased({ ...base, approvedOn: undefined }), false, "needs the date");
  assert.equal(isReleased({ ...base, openQuestions: ["?"] }), false, "open questions block release");
  assert.equal(isReleased({ ...base, sources: [primary] }), false, "a primary source not checked");
  assert.equal(isReleased({ ...base, sources: [{ ...primary, checkedOn: "2026-11-28", url: undefined }] }), false, "the checked text must be linked");
  assert.equal(isReleased({ ...base, sources: [{ title: "a firm's summary", kind: "secondary", checkedOn: "2026-11-28" }] }), false, "a summary alone is not enough");
});

test("notice period (Arts. 39, 49 as amended): one month in the first two years, two after; probation cases; cost of no notice", () => {
  // Art. 8: a year is 365 days. 2024 is a leap year, so 2024-01-01..2025-12-30 is 730 days (two years) and the next day is more.
  const short = run("notice-period", { startDate: "2024-01-01", noticeOn: "2025-12-30" });
  assert.equal(short.headline.value, "1 month");
  assert.equal(short.figures[0]!.value, "2026-01-30");
  assert.equal(run("notice-period", { startDate: "2024-01-01", noticeOn: "2025-12-31" }).headline.value, "2 months");
  assert.equal(run("notice-period", { startDate: "2024-01-01", noticeOn: "2025-01-31", contractMonths: "3" }).headline.value, "3 months");
  assert.equal(run("notice-period", { startDate: "2020-01-01", noticeOn: "2026-01-31" }).figures[0]!.value, "2026-03-31");
  // Cost of not giving notice = basic wage for the period (Art. 49).
  assert.equal(run("notice-period", { startDate: "2020-01-01", noticeOn: "2026-01-31", basic: "4000" }).figures[2]!.value, "QAR 8,000.00");
  // Probation (Art. 39).
  assert.equal(run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-03-01", situation: "probation_employer" }).headline.value, "1 month");
  assert.equal(run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-03-01", situation: "probation_worker_moves" }).headline.value, "1 month");
  assert.equal(run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-03-01", situation: "probation_worker_leaves", contractMonths: "2" }).headline.value, "2 months");
  assert.equal(errorOf(() => run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-03-01", situation: "probation_worker_leaves" })), "contractMonths:required");
  assert.equal(errorOf(() => run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-03-01", situation: "probation_worker_leaves", contractMonths: "3" })), "contractMonths:out_of_range", "at most two months");
  assert.equal(errorOf(() => run("notice-period", { startDate: "2026-01-01", noticeOn: "2026-07-01", situation: "probation_employer" })), "situation:probation_too_long");
  assert.equal(errorOf(() => run("notice-period", { startDate: "2026-02-01", noticeOn: "2026-01-01" })), "noticeOn:before_start");
  assert.equal(errorOf(() => run("notice-period", { startDate: "2015-01-01", noticeOn: "2020-08-30" })), "noticeOn:before_rule", "the amended Art. 49 is not applied before it existed");
});

test("final settlement (Arts. 54, 81, 49): gratuity + leave not taken + notice not given + unpaid wages; Art. 61 removes gratuity and notice", () => {
  // 12,000 basic → 400/day. Gratuity for 2016-01-17..2026-11-27 = 91,318.36 (the M1 vector).
  const r = run("final-settlement", { startDate: "2016-01-17", endDate: "2026-11-27", lastBasic: "12000", untakenLeaveDays: "10", noticeDaysNotGiven: "30", unpaidWages: "500", owed: "318.36" });
  assert.equal(r.figures[0]!.value, "QAR 91,000.00");
  assert.equal(r.figures[1]!.value, "QAR 4,000.00");
  assert.equal(r.figures[2]!.value, "QAR 12,000.00");
  assert.equal(r.headline.value, "QAR 107,500.00");
  const fired = run("final-settlement", { startDate: "2016-01-17", endDate: "2026-11-27", lastBasic: "12000", endReason: "article61_dismissal", untakenLeaveDays: "10", noticeDaysNotGiven: "30" });
  assert.equal(fired.headline.value, "QAR 4,000.00", "leave not taken is still paid (Art. 81: for any reason)");
  assert.match(fired.warnings[0]!, /Art\. 61/);
  assert.equal(run("final-settlement", { startDate: "2016-01-17", endDate: "2026-11-27", lastBasic: "12000", endReason: "resignation" }).figures[0]!.value, "QAR 91,318.36", "resignation keeps the gratuity (Art. 54)");
});

test("rules: the version in force is chosen by date; no version means no answer", () => {
  const v = (from: string | null, to: string | null) => ({ rule: { ...ANNUAL_LEAVE_RULE, effectiveFrom: from, effectiveTo: to, version: `${from}-${to}` } });
  const versions = [v(null, "2020-12-31"), v("2021-01-01", null)];
  assert.equal(ruleInForce(versions, "2019-05-01")?.rule.version, "null-2020-12-31");
  assert.equal(ruleInForce(versions, "2021-01-01")?.rule.version, "2021-01-01-null");
  assert.equal(ruleInForce([v("2021-01-01", null)], "2020-06-01"), null);
});

test("service duration: inclusive days, whole months, month ends and leap years", () => {
  assert.deepEqual(serviceDuration("2020-01-15", "2025-01-14"), { totalDays: 1827, years: 5, months: 0, days: 0 });
  assert.deepEqual(serviceDuration("2024-03-01", "2024-03-01"), { totalDays: 1, years: 0, months: 0, days: 1 });
  // 31 January → 29 February 2024: one month (to 29 Feb, clamped) and one day, never negative.
  assert.deepEqual(serviceDuration("2024-01-31", "2024-02-29"), { totalDays: 30, years: 0, months: 1, days: 1 });
  assert.deepEqual(serviceDuration("2023-03-01", "2024-02-29"), { totalDays: 366, years: 1, months: 0, days: 0 });
  assert.equal(errorOf(() => serviceDuration("2025-01-02", "2025-01-01")), "endDate:before_start");
  assert.equal(errorOf(() => serviceDuration("2025-02-30", "2025-03-01")), "startDate:date_invalid");
  const r = run("service-duration", { startDate: "2020-01-15", endDate: "2025-01-14" });
  assert.equal(r.headline.value, "5 years, 0 months, 0 days");
});

test("wage rates: the user's basis, exact arithmetic, bad input refused", () => {
  const r = run("wage-rates", { monthly: "3,000", dayBasis: "30", hoursPerDay: "8" });
  assert.equal(r.headline.value, "QAR 100.00");
  assert.equal(r.figures[0]!.value, "QAR 12.50");
  assert.equal(run("wage-rates", { monthly: "3650", dayBasis: "365/12" }).headline.value, "QAR 120.00");
  assert.equal(errorOf(() => run("wage-rates", { monthly: "12abc" })), "monthly:money_format");
  assert.equal(errorOf(() => run("wage-rates", { monthly: "100", dayBasis: "31" })), "dayBasis:unknown_option");
  assert.equal(errorOf(() => run("wage-rates", { monthly: "100", hoursPerDay: "25" })), "hoursPerDay:out_of_range");
});

test("renewal planner: start date, due and expired, late start warned", () => {
  const ok = run("renewal-planner", { expiresOn: "2027-06-30", leadDays: "45", today: "2027-01-01" });
  assert.equal(ok.headline.value, "2027-05-16");
  assert.equal(ok.figures[0]!.value, "Valid");
  const due = run("renewal-planner", { expiresOn: "2027-01-20", leadDays: "30", today: "2027-01-01" });
  assert.equal(due.figures[0]!.value, "Due soon");
  assert.match(due.warnings[0]!, /past your planned start date/);
  const expired = run("renewal-planner", { expiresOn: "2026-12-01", today: "2027-01-01" });
  assert.equal(expired.figures[0]!.value, "Expired");
  assert.match(expired.warnings[0]!, /Expired 31 days ago/);
});

test("gratuity tool: same numbers as the gratuity module, with steps and warnings", () => {
  const r = run("gratuity", { startDate: "2016-01-17", endDate: "2026-11-27", lastBasic: "12000" });
  assert.equal(r.headline.value, "QAR 91,318.36"); // the gratuity module's hand-checked vector
  assert.ok(r.steps.some((s) => s.label.startsWith("Gross =")));
  assert.match(run("gratuity", { startDate: "2026-01-01", endDate: "2026-11-27", lastBasic: "5000" }).warnings[0]!, /under one year/);
  assert.deepEqual(run("gratuity", { startDate: "2016-01-01", endDate: "2026-11-27", lastBasic: "5000", endReason: "resignation" }).warnings, [], "resignation keeps the gratuity (Art. 54)");
  assert.equal(errorOf(() => run("gratuity", { startDate: "2026-01-02", endDate: "2026-01-01", lastBasic: "5000" })), "endDate:before_start");
  assert.equal(errorOf(() => run("gratuity", { startDate: "2020-01-01", endDate: "2026-01-01", lastBasic: "0" })), "lastBasic:must_be_positive");
  assert.equal(errorOf(() => run("gratuity", { startDate: "2020-01-01", lastBasic: "5000", endReason: "fired" })), "endReason:unknown_option");
});

test("annual leave (Art. 79): 21 days under five years, 28 from five, contract more honoured, accrual", () => {
  assert.equal(run("annual-leave", { startDate: "2023-01-01", asOf: "2025-07-02" }).headline.value, "21 days a year");
  assert.equal(run("annual-leave", { startDate: "2019-01-01", asOf: "2025-01-01" }).headline.value, "28 days a year");
  // "More than five years" (Art. 79) with 365-day years (Art. 8): day 1,825 is five years, day 1,826 more.
  assert.equal(run("annual-leave", { startDate: "2020-01-01", asOf: "2024-12-29" }).headline.value, "21 days a year");
  assert.equal(run("annual-leave", { startDate: "2020-01-01", asOf: "2024-12-30" }).headline.value, "28 days a year");
  assert.equal(run("annual-leave", { startDate: "2023-01-01", asOf: "2025-07-02", contractDays: "30" }).headline.value, "30 days a year");
  // 915 days served (2024 is a leap year): 2 completed 365-day years, 185 days into year three → 21 × 185 ÷ 365 = 10.64
  const r = run("annual-leave", { startDate: "2023-01-01", asOf: "2025-07-03", takenThisYear: "4" });
  assert.equal(r.figures[0]!.value, "10.64 days");
  assert.equal(r.figures[1]!.value, "6.64 days");
  assert.match(run("annual-leave", { startDate: "2025-01-01", asOf: "2025-03-01" }).warnings[0]!, /first year/);
});

test("overtime (Arts. 74, 75): 125%, 150% night, 250% rest day on the basic hourly wage", () => {
  // 2,400 ÷ 30 ÷ 8 = 10/hour → 10 × (1.25×10 + 1.5×4 + 2.5×8) = 125 + 60 + 200 = 385
  const r = run("overtime", { basic: "2400", normalHours: "10", nightHours: "4", restDayHours: "8" });
  assert.equal(r.headline.value, "QAR 385.00");
  assert.equal(r.figures[0]!.value, "QAR 10.00");
  assert.equal(errorOf(() => run("overtime", { basic: "2400", normalHours: "-1" })), "normalHours:number_format");
});

test("minimum wage (Law 17/2020, Decision 25/2020): 1,000 basic, 300 food and 500 accommodation unless provided; shortfall; not-fixed wages; dates", () => {
  assert.equal(run("minimum-wage", { basic: "1000", food: "300", housing: "500", asOf: "2026-01-01" }).headline.value, "Meets the minimum");
  assert.equal(run("minimum-wage", { basic: "1000", foodProvided: "on", housingProvided: "on", asOf: "2026-01-01" }).headline.value, "Meets the minimum");
  const low = run("minimum-wage", { basic: "900", food: "250", housing: "500", asOf: "2026-01-01" });
  assert.equal(low.headline.value, "Below the minimum by QAR 150.00 a month");
  assert.equal(low.figures[0]!.value, "✗ QAR 900.00 (short QAR 100.00)");
  assert.ok(low.warnings[0]!.includes("(Law Arts. 3, 4)"));
  // Law Art. 4: a wage that is not fixed is topped up to the minimum.
  const piece = run("minimum-wage", { basic: "820", notFixed: "on", foodProvided: "on", housingProvided: "on", asOf: "2026-01-01" });
  assert.equal(piece.headline.value, "Below the minimum by QAR 180.00 a month");
  assert.ok(piece.warnings[0]!.includes("pay the difference each month (Law Art. 4)"));
  // Decision Art. 5: in force six months after publication; never before 27 February 2021, warned until May 2021.
  assert.equal(errorOf(() => run("minimum-wage", { basic: "1000", asOf: "2021-02-26" })), "asOf:before_rule");
  assert.match(run("minimum-wage", { basic: "1000", food: "300", housing: "500", asOf: "2021-03-01" }).warnings.join(), /six months after/);
});

test("summary text: inputs, result, steps, assumptions, the draft notice and 'not an official determination'", () => {
  const tool = findTool("gratuity")!;
  const values = { startDate: "2016-01-17", endDate: "2026-11-27", lastBasic: "12000" };
  assert.equal(submitted(tool, values), true);
  assert.equal(submitted(tool, {}), false);
  const text = summaryText(tool, values, tool.run(values), "2026-11-28");
  for (const s of ["Estimated gratuity: QAR 91,318.36", "Checked on 2026-11-29 against the texts listed under Sources", "not an official determination", "Assumptions", "Rule QA.LABOUR.GRATUITY v1.0.0", "Last basic monthly wage (QAR): 12000"]) {
    assert.ok(text.includes(s), s);
  }
  const general = findTool("service-duration")!;
  assert.ok(!summaryText(general, { startDate: "2020-01-01" }, general.run({ startDate: "2020-01-01", endDate: "2021-01-01" }), "x").includes("DRAFT"));
});
