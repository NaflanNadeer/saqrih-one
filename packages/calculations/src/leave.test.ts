import { test } from "node:test";
import assert from "node:assert/strict";
import { leaveBalance } from "./leave";

const base = { joinedOn: "2023-01-01", openingDays: 0, openingOn: "2022-12-31", contractDays: null, taken: 0 };

test("21 days a year, 28 after five years, a longer contract applies, taken days come off", () => {
  assert.equal(leaveBalance(base, "2022-12-31"), 0);
  assert.equal(leaveBalance(base, "2023-12-31"), 21); // 365 days
  assert.equal(leaveBalance({ ...base, taken: 10 }, "2023-12-31"), 11);
  assert.equal(leaveBalance({ ...base, contractDays: 30 }, "2023-12-31"), 30);
  assert.equal(leaveBalance({ ...base, contractDays: 15 }, "2023-12-31"), 21); // never below the law
  assert.equal(leaveBalance(base, "2027-12-30"), 105); // 5 × 365 days
  assert.equal(leaveBalance(base, "2028-12-29"), 133); // one more year, at 28
});

test("starts from the balance the company entered, counting only what is earned after that day", () => {
  assert.equal(leaveBalance({ ...base, openingDays: 7.5, openingOn: "2025-12-31" }, "2025-12-31"), 7.5);
  assert.equal(leaveBalance({ ...base, openingDays: 7.5, openingOn: "2025-12-31" }, "2026-12-31"), 28.5);
});
