# ADR-021: Payroll and the WPS file

Status: Accepted (M11.1). **No bank has accepted a file made by this software.** Sources: `docs/sources/wps`.

## Decision
- **One format: SIF version 1**, checked against QNB's and Commercial Bank's specifications. The older format is not built.
- **Paying bank: QNB or Commercial Bank only.** For the others, no full specification is on file. Employees can have accounts at any listed bank.
- **Production can't download the file.** `WpsExports` is off when `NODE_ENV` is `production`. Turning it on is a code change, made after a bank accepts a test file.
- **Two people.** Nobody who entered an amount, an employee's bank account or the company's WPS details can approve that payroll.
- **The approver approves exactly what they saw.** The page carries a keyed fingerprint of everything in the file. If a bank account, name, ID or amount changed since, nothing is approved.
- **The approved file is stored, encrypted, and never rebuilt.** A database trigger stops changes to an approved payroll. Reopening withdraws the file and keeps it in the history.
- **Only company members see payroll data.** Database policies exclude self-service workers, agencies and Saqrih support. The `payroll` delegation scope still grants nothing.
- **Amounts are whole dirhams**, so totals can't drift.

## Where the specifications are unclear
| Question | What we do | Why |
| --- | --- | --- |
| How is net salary worked out? | Basic + extra income − deductions. The allowance columns are a breakdown of extra income | Commercial Bank's text, and all nine of its sample records. QNB's samples disagree with each other |
| Decimals | Always two (`15000.00`) | The text says "exact number of digits"; the samples show none |
| Deduction reason | Two digits (`04`); `0` when there is no deduction | The list of codes has two digits; the samples show one |
| SIF version | `1` | Both specifications' samples. HSBC wants `01` |

Ask the bank about all four when testing the first file.

## Consequences
- A company needs at least two people with payroll access.
- The list of banks is from 2021, and some have merged since. A mismatch between a bank and its IBAN is a warning, not an error.

## Added in M11.2
- **Salary import saves every row or none, and the file isn't stored.** It accepts IBANs only: spreadsheets drop the leading zeros of plain account numbers.
- **Unchanged rows are not edits**, so uploading the sheet untouched doesn't stop someone approving.
- **A payroll is compared with the latest earlier approved file**, not with the current salary records. A changed bank account shows as a warning before approval.
- **Payslips need a separate "publish" step.** Workers read them through one database function, `app_my_payslips()`. The payroll tables stay closed to them.
