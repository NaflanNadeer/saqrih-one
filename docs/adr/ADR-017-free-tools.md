# ADR-017: Free tools and calculator rules

Status: Accepted (M7). Amended in M7.1: the owner waived counsel review (see the end). Legal rules stay switched off until each is checked against the official text and approved by the owner.

## Context
The master prompt (§12, §38, §59) and the plan (milestone "free tools") ask for public calculators that:
- give value without registration;
- use verified, versioned legal rules with sources, assumptions, limitations and effective dates;
- explain each calculation;
- separate estimates from official entitlements;
- allow export;
- "receive appropriate Qatar legal review before production release".

Unverified legal calculation modules must stay "disabled by default until their approval requirements are met" (§48).

## Decision
- **One deterministic engine in `packages/calculations`.**
  - No model ever computes an entitlement.
  - Each tool is a registry entry (`tools.ts`) holding its fields, its parser for raw form strings, and its rule.
  - The web renders any tool from that entry, so inputs, validation and rules live in one place.
- **Every rule carries `RuleMeta`:**
  - code, version, title and framework;
  - effective dates (`ruleInForce` picks the version for a date, and gives no answer when none covers it);
  - sources, marked as primary law or secondary summary;
  - assumptions, limitations and open questions.
- **Three statuses.**
  - `general`: calendar or arithmetic only, states no legal rule. Released.
  - `draft-pending-counsel`: a reading of Qatar law from secondary summaries, not checked against the official text. Never released.
  - `counsel-approved`: released only when `approvedBy` and `approvedOn` are filled in and no open questions remain (`isReleased`).
- **M7 tools:**
  - Released (`general`): service duration, daily and hourly wage, document renewal planner.
  - Drafts: end-of-service gratuity (Art. 54/61), annual leave (Art. 79), overtime (Arts. 73–75), minimum wage (Law No. 17 of 2020).
  - Not built yet: notice period and final settlement. Their rules changed in 2020, and they should start from the counsel-reviewed text.
- **Drafts are off unless `FREE_TOOLS_DRAFTS=preview`.**
  - While off, a draft's page says it is awaiting legal review. It shows no form and no numbers, and its summary download is 404.
  - In preview, every page and summary carries "DRAFT, NOT LEGAL ADVICE".
  - The local demo turns the preview on only with `pnpm demo --draft-tools`.
- **Public, private by construction.**
  - Pages are server-rendered GET forms, so a result can be bookmarked.
  - There is no session and no cookie (apart from the language choice), no API call, no storage, and no third-party resources. Tests run with the API unreachable, and check the strict CSP and that no cookie is set.
  - Inputs appear in the URL. `Referrer-Policy: same-origin` means other sites never receive that URL as a referrer, and the server does not log query strings.
- **Every result shows:**
  - the headline;
  - figures and warnings;
  - each step;
  - assumptions, limitations, sources, open questions (drafts) and the rule version;
  - "an estimate, not an official determination".
- **Export:** `/tools/<id>/summary.txt` returns the same content as plain text.
- **Language.**
  - Interface text is EN with draft AR.
  - **The tools' explanations (steps, assumptions, limitations) are English only.** They are legal content, so they must not be machine-translated or left unreviewed (§50). In Arabic the page says so and marks those blocks `lang="en" dir="ltr"`.
- **Still `noindex`.** The site-wide `robots: noindex` stays until the product name and domain are cleared (plan D7) and the drafts are approved.

## Consequences
- **Releasing a legal tool is a data change plus a test change.** Counsel answers the open questions, the rule is corrected, its status becomes `counsel-approved` with who and when, and its test vectors are updated. No page code changes.
- **Rule history.** A future amendment becomes a new version with `effectiveFrom`, and the old version gets `effectiveTo`.
- **The WPS file checker** (§38, plan M6) is not in M7. It needs the banks' SIF specifications (master prompt §36). Building to a guessed format would mislead people about bank acceptance.

## Counsel checklist (to release the drafts)
Each draft lists its own open questions in code (`openQuestions`), and the same list appears on its page. In summary:
1. **Gratuity:**
   - daily-wage basis (÷30 or ×12÷365);
   - part years and unpaid leave;
   - resignation and Article 61;
   - domestic workers (Law No. 15 of 2017) and Qatari nationals in the pension scheme.
2. **Annual leave:**
   - calendar or working days;
   - when the 4-week rate starts;
   - accrual in the first year;
   - part years at the end of employment.
3. **Overtime:**
   - the hourly basis;
   - the rest-day premium when a substitute day is given;
   - the shift-worker exception and the night window;
   - any later amendments.
4. **Minimum wage:**
   - confirm the amounts and the effective date (20 March 2021);
   - coverage of domestic workers;
   - part-time work.
5. **For all four:** check against the official Arabic texts (Al Meezan), and confirm the exclusion lists.

## Amendment (M7.1): owner approval instead of counsel
- **The owner's decision (2026-11-28):** "no need for a lawyer, im the owner - do it yourself with the knowledge online."
- **New status `owner-approved`.** `isReleased` accepts it only when all of these hold:
  - `approvedBy` and `approvedOn` are set;
  - no open questions remain;
  - **every primary source has a `url` and a `checkedOn` date**, meaning the rule was compared with the official text, not a summary.

  A secondary summary alone never releases a rule.
- **What users see.** An owner-approved tool says "Checked against the official text of the law on <date> and approved by Saqrih One. Not reviewed by a lawyer; not legal advice." It never claims to be legal advice or reviewed by a lawyer. Drafts now read "rules being checked" instead of "awaiting legal review". The checklist above becomes the list of things to confirm from the official text.
- **Where the official texts must come from.** Labour Law Art. 9 makes the Arabic text authoritative. The official sources are Al Meezan and the Ministry of Labour (mol.gov.qa).
  - In M7.1 neither could be read from this machine: mol.gov.qa refused or timed out, and Al Meezan returns script-only pages and blocks automated browsers.
  - I did not try to get around those blocks. The owner saves the official PDFs into `docs/sources/`, and each rule is then checked against them.
- **Added in M7.1:** a notice-period draft (Art. 49 as amended by Decree-Law No. 18 of 2020). Like the others, it is off until checked.

## Amendment (M7.2): rules checked and released
- **Texts provided (2026-11-29, `docs/sources/`, see its README):**
  - the English translation of Labour Law No. 14 of 2004 as originally issued;
  - the Arabic Decree-Law No. 18 of 2020;
  - a file labelled as the Arabic labour law, which turned out to be **Law No. 3 of 1962**. It is repealed and not used.
- **Released as `owner-approved` (approved by the owner on 2026-11-29):**
  - gratuity (Arts. 1, 3, 8, 54, 56, 61, 72);
  - annual leave (Arts. 8, 72, 78–81);
  - overtime (Arts. 8, 73–76);
  - notice period (Arts. 39 and 49 as replaced by Decree-Law No. 18 of 2020);
  - a new final-settlement estimate (Arts. 8, 54, 61, 67, 72, 81 and Art. 49).

  Every assumption cites its article. The page says what the rule was checked against, and that it is not reviewed by a lawyer and not legal advice.
- **Corrections the text required:**
  - **Art. 8:** a month is 30 days and a year 365 days. The daily basis is fixed at ÷30, and the ×12÷365 choice was removed from gratuity and overtime. Year thresholds use 365-day years.
  - **Art. 54:** the gratuity doesn't depend on who ends the contract, so resignation keeps it. Only Art. 61 dismissal removes it. The "open question" warning was removed.
  - **Art. 1 (continuous service):** leave and permitted absence don't interrupt service. The "unpaid leave deducted" assumption was replaced by an optional "days to leave out" field, which defaults to 0.
  - **Art. 75:** rest-day work earns a substitute day off as well as basic + at least 150%. Both are shown.
  - **Art. 79:** four weeks applies once service is *more than* five years (from day 1,826).
  - **Art. 49 (amended):** the threshold is "after the second year", using 365-day years. Not giving notice costs the **basic** wage for the period. Notice dates before 31 August 2020 are refused.
  - **Art. 39 (amended, probation):** employer ending the contract: at least one month's notice. Worker moving to another employer: at least one month. Worker leaving Qatar: the agreed notice, at most two months. Probation is at most six months.
- **Still a draft:** the minimum-wage check. Law No. 17 of 2020 and Decision No. 25 of 2020 were not provided. (Released in M7.3, see below.)
- **Known gaps:** the Arabic text of Law No. 14 of 2004 (which prevails, Art. 9) was not available. The English translation has at least one error (Art. 73 "eighty four hours" for 48), and amendments other than Decree-Law No. 18 of 2020 were not checked.

## Amendment (M7.3): minimum wage released; no drafts left
- **Texts checked (2026-11-29):** Law No. 17 of 2020 and Ministerial Decision No. 25 of 2020, both unofficial English translations, in `docs/sources/`. The minimum-wage check is now `owner-approved`.
- **What the texts confirmed:** QAR 1,000 basic a month, plus QAR 500 accommodation and QAR 300 food a month whenever the employer does not provide them (Decision Art. 2). It covers workers **and domestic workers** (Law Art. 1).
- **What the texts added:**
  - **Wages that aren't fixed** are topped up to the minimum each month (Law Art. 4). The tool has a "not fixed" option and shows the shortfall.
  - The minimum is for **regular working hours** (Decision Art. 1).
  - The amount is **reviewed at least yearly** (Law Art. 2). The page says a later decision may have changed it.
- **Correction:** the draft's in-force date, 20 March 2021, came from memory and is not in the texts. The Decision is in force six months after Gazette publication (Art. 5), and the texts give no publication date. The tool now refuses dates before 27 February 2021 (the earliest possible) and warns until May 2021.
- **No drafts remain.** The draft gate (`FREE_TOOLS_DRAFTS`, page and summary checks) stays for future rules. Its release logic is unit-tested in `packages/calculations`; with no draft tool, the web tests check that the index shows no draft and that the flag changes nothing.
