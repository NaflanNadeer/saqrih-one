import { test } from "node:test";
import assert from "node:assert/strict";
import { type WpsEmployer, type WpsRecord, buildSif, checkSifFile, checkWps, isQatarIban, wpsExtraIncome, wpsNet } from "./wps";

/** A synthetic IBAN with a correct checksum. */
function iban(bank: string, account: string): string {
  const bban = bank + account.padStart(21, "0");
  for (let c = 2; c < 99; c++) {
    const v = `QA${String(c).padStart(2, "0")}${bban}`;
    if (isQatarIban(v)) return v;
  }
  throw new Error("no checksum");
}
const employer: WpsEmployer = { employerEid: "10007230", payerEid: "44332211", payerBank: "QNB", payerIban: iban("QNBA", "693123456"), month: "2026-11" };
const base: WpsRecord = {
  ref: "1", qid: "27822001001", visa: null, name: "Sample Person", bank: "QNB", account: "693123456", days: 30, basic: 100000, housing: 0, food: 0, transport: 0,
  overtime: 0, otherIncome: 0, deductions: 0, overtimeHours: 0, deductionCode: null, paymentType: null, notes: null,
};
const codes = (patch: Partial<WpsRecord>, e = employer) => checkWps(e, [{ ...base, ...patch }]).map((i) => `${i.level}:${i.code}`);

// Commercial Bank's specification, Annex 1: [net, basic, extra income, deductions, housing, food, transport, overtime].
const CBQ_SAMPLE = [
  [15000, 15000, 0, 0, 0, 0, 0, 0],
  [16000, 24000, 0, 8000, 0, 0, 0, 0],
  [6500, 11000, 0, 4500, 0, 0, 0, 0],
  [30000, 30000, 0, 0, 0, 0, 0, 0],
  [37000, 28500, 10000, 1500, 2500, 1500, 1000, 0],
  [14500, 17500, 0, 3000, 0, 0, 0, 0],
  [15000, 13000, 2000, 0, 1500, 0, 500, 0],
  [25000, 22000, 3000, 0, 0, 0, 0, 2000],
  [21775, 21500, 275, 0, 0, 0, 275, 0],
];

test("net salary and the file total match all nine sample records in Commercial Bank's specification", () => {
  let total = 0;
  for (const [net, basic, extra, deductions, housing, food, transport, overtime] of CBQ_SAMPLE as [number, number, number, number, number, number, number, number][]) {
    const r = { basic, deductions, housing, food, transport, overtime, otherIncome: extra - housing - food - transport - overtime };
    assert.equal(wpsExtraIncome(r), extra);
    assert.equal(wpsNet(r), net);
    total += net;
  }
  assert.equal(total, 180775); // "Total Salaries" in the sample header
});

test("writes the exact V1 layout: name, header, order of fields, quoting, CRLF", () => {
  const { fileName, content } = buildSif(
    employer,
    [
      base,
      { ...base, ref: "2", qid: null, visa: "222225522612", name: "Sample, Second", bank: "CBQ", account: iban("CBQA", "77"), days: 20, basic: 1100050, housing: 150000, transport: 50000, overtime: 10000, overtimeHours: 2050, deductions: 25, deductionCode: "99", notes: 'Loan "A"' },
    ],
    "2026-12-04T09:05",
  );
  assert.equal(fileName, "SIF_10007230_QNB_20261204_0905.csv");
  const lines = content.split("\r\n");
  assert.equal(lines.length, 6); // 5 lines and the final line end
  assert.equal(lines[1], `10007230,20261204,0905,44332211,,QNB,${employer.payerIban},202611,14100.25,2,1`);
  assert.equal(lines[3], "000001,27822001001,,Sample Person,QNB,693123456,M,30,1000.00,1000.00,0.00,0.00,0.00,,,0.00,0.00,0.00,0.00,0,,");
  assert.equal(lines[4], `000002,,222225522612,"Sample, Second",CBQ,${iban("CBQA", "77")},M,20,13100.25,11000.50,20.50,2100.00,0.25,,"Loan ""A""",1500.00,0.00,500.00,100.00,99,,`);
  assert.equal(lines[0]!.split(",").length, 11);
  assert.equal(lines[2]!.split(",").length, 22);
});

test("finds each problem a bank would reject", () => {
  assert.deepEqual(codes({}), []);
  const cases: [Partial<WpsRecord>, string][] = [
    [{ qid: "123" }, "error:qid"],
    [{ qid: null }, "error:no_qid"],
    [{ name: "Single" }, "error:name_one_word"],
    [{ name: "=cmd() x" }, "error:name"],
    [{ bank: "XXX" }, "error:bank"],
    [{ bank: "CBQ" }, "error:iban"], // another bank needs an IBAN
    [{ account: "QA00QNBA000000000000693123456" }, "error:iban"], // wrong checksum
    [{ account: iban("CBQA", "1") }, "warning:iban_bank"],
    [{ basic: 0, otherIncome: 5 }, "error:basic"],
    [{ basic: 10.5 }, "error:amount"],
    [{ deductions: 100001, deductionCode: "01" }, "error:net"],
    [{ deductions: 5 }, "error:deduction_code"],
    [{ deductions: 5, deductionCode: "99" }, "error:deduction_note"],
    [{ notes: "two\nlines" }, "error:notes"],
    [{ days: -1 }, "error:days"],
    [{ days: 10 }, "warning:days_few"],
    [{ overtime: 5 }, "warning:overtime_mismatch"],
    [{ paymentType: "Gift" }, "error:payment_type"],
  ];
  for (const [patch, expected] of cases) assert.ok(codes(patch).includes(expected), `${expected}: ${codes(patch).join()}`);
  assert.deepEqual(checkWps(employer, [base, { ...base, ref: "2" }]).map((i) => `${i.ref}:${i.code}`), ["2:duplicate_person", "2:duplicate_account"]);
  assert.deepEqual(checkWps({ ...employer, payerBank: "HSB" }, []).map((i) => i.code), ["payer_bank", "payer_iban_bank", "no_records"]);
  assert.throws(() => buildSif(employer, [{ ...base, qid: "1" }], "2026-12-04T09:05"), /qid/);
});

test("the public checker: a file made here passes; layout, totals and records are each explained", () => {
  const file = buildSif(employer, [base, { ...base, ref: "2", qid: "27822001002", account: "693123457", basic: 250050, housing: 50000 }], "2026-12-01T09:30").content;
  const ok = checkSifFile(file);
  assert.deepEqual([ok.records, ok.total, ok.month, ok.issues], [2, 400050, "2026-11", []]);
  const bad = file.replace(",4000.50,2,1\r\n", ",4000.00,3,1\r\n").replace("Sample Person", "Sample").replace("3000.50,2500.50", "3000.50,2500.00");
  const codes = checkSifFile(bad).issues.map((i) => `${i.ref}:${i.code}`);
  for (const c of ["2:sif_total", "2:sif_count", "4:name_one_word", "5:sif_net"]) assert.ok(codes.includes(c), `${c} in ${codes}`);
  assert.deepEqual(checkSifFile("hello").issues.map((i) => i.code), ["sif_header", "sif_columns"]);
});
