import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateGratuity, GRATUITY_RULE } from "./gratuity";

// Test vectors. Expected values are hand-computed from the draft rule; counsel review may change them.
test("10.87 years at QAR 12,000 basic, ÷30 basis, 21 days → QAR 91,318.36", () => {
  const r = calculateGratuity({ startDate: "2016-01-17", endDate: "2026-11-27", lastBasicMonthly: 12000 });
  assert.equal(r.serviceDays, 3968);
  assert.equal(r.dailyWage, 400);
  assert.equal(r.eligible, true);
  assert.equal(r.payable, 91318.36);
});

test("331 days of service → not eligible", () => {
  const r = calculateGratuity({ startDate: "2026-01-01", endDate: "2026-11-27", lastBasicMonthly: 5000 });
  assert.equal(r.serviceDays, 331);
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "under_one_year");
  assert.equal(r.payable, 0);
});

test("Article 61 dismissal → not eligible regardless of service", () => {
  const r = calculateGratuity({
    startDate: "2016-01-01",
    endDate: "2026-11-27",
    lastBasicMonthly: 5000,
    endReason: "article61_dismissal",
  });
  assert.equal(r.eligible, false);
  assert.equal(r.reason, "article61_dismissal");
});

test("exactly 365 days → eligible for one year", () => {
  const r = calculateGratuity({ startDate: "2025-01-01", endDate: "2025-12-31", lastBasicMonthly: 3000 });
  assert.equal(r.serviceDays, 365);
  assert.equal(r.payable, 2100); // 100/day × 21 × 1
});

test("unpaid leave reduces service and can drop below eligibility", () => {
  const r = calculateGratuity({
    startDate: "2025-01-01",
    endDate: "2025-12-31",
    lastBasicMonthly: 3000,
    unpaidLeaveDays: 10,
  });
  assert.equal(r.serviceDays, 355);
  assert.equal(r.eligible, false);
});

test("contract days below 21 are lifted to the statutory floor; above 21 are honoured", () => {
  const low = calculateGratuity({ startDate: "2020-01-01", endDate: "2024-12-31", lastBasicMonthly: 3000, daysPerYear: 14 });
  const high = calculateGratuity({ startDate: "2020-01-01", endDate: "2024-12-31", lastBasicMonthly: 3000, daysPerYear: 30 });
  assert.equal(low.daysPerYear, 21);
  assert.equal(high.daysPerYear, 30);
  assert.ok(high.payable > low.payable);
});

test("deduction is capped at the gross amount", () => {
  const r = calculateGratuity({ startDate: "2024-01-01", endDate: "2024-12-31", lastBasicMonthly: 3000, owedToEmployer: 999999 });
  assert.equal(r.payable, 0);
  assert.equal(r.deduction, r.gross);
});

test("year365 basis uses basic × 12 ÷ 365", () => {
  const r = calculateGratuity({ startDate: "2025-01-01", endDate: "2025-12-31", lastBasicMonthly: 3650, dailyBasis: "year365" });
  assert.equal(r.dailyWage, 120);
  assert.equal(r.payable, 2520);
});

test("invalid inputs are rejected", () => {
  assert.throws(() => calculateGratuity({ startDate: "2025-02-30", endDate: "2025-12-31", lastBasicMonthly: 1 }), RangeError);
  assert.throws(() => calculateGratuity({ startDate: "2025-12-31", endDate: "2025-01-01", lastBasicMonthly: 1 }), RangeError);
  assert.throws(() => calculateGratuity({ startDate: "2025-01-01", endDate: "2025-12-31", lastBasicMonthly: 0 }), RangeError);
});

test("result carries the draft rule version", () => {
  const r = calculateGratuity({ startDate: "2025-01-01", endDate: "2025-12-31", lastBasicMonthly: 3000 });
  assert.equal(r.ruleVersion, GRATUITY_RULE.version);
  assert.equal(GRATUITY_RULE.status, "draft-pending-counsel");
});
