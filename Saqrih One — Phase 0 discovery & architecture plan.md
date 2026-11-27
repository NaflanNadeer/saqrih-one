# Saqrih One — Phase 0 discovery & architecture plan

Nov 27, 2026 · @Naflan

## Summary

**Recommendation:** start Saqrih One as a compliance and case layer for PRO agencies and the companies they serve, not as another payroll suite. The individual expatriate app, the marketplace and the AI assistant should wait until paying B2B pilots exist.

- **Payroll and WPS are crowded.** Rukn, Synergia, Keka, MenaITech, Bayzat, Zoho Payroll, greytHR and Stimes all market Qatar WPS file generation and gratuity calculation (Competitor research). Competing there first means fighting incumbents on their strongest feature.
- **Multi-client PRO case management looks open, but unproven.** None of the 14 vendor pages reviewed describes a multi-client PRO agency workspace. One Qatar PRO firm, QShield, runs on a customised general ERP (Odoo). That is a lead to test in interviews, not evidence of demand.
- **Free tools are a cheap acquisition channel.** Public calculators and a browser-only WPS file checker cost little to build and need no customer data.
- **Legal accuracy is a real risk.** One major vendor's help page describes Qatar resignation reductions to gratuity (for example, none under 3 years). The Article 54 sources reviewed describe no such rule. Calculators therefore need versioned rules and Qatar legal sign-off before launch.
- **The rules are still moving.** Ministerial Decision No. 50 of 2026 changed WPS payment timing, and banks are rolling out a new SIF format. WPS export must stay behind a feature flag until each bank's current specification is obtained and tested.

**Proposed order** (differs from the master prompt, which puts the personal app first): Phase 0 validation → M1 platform foundation → company and agency compliance MVP → free tools → employee self-service and personal accounts → WPS export per bank → OCR, assistant, marketplace.

**Decisions needed from the owner before M1:** the phase order above; hosting region; budget and team; Qatar legal counsel engagement; who approaches banks for SIF specifications; product name and trademark check. Details are in Risks, blockers and owner decisions.

## Current project state

There is no Saqrih One repository yet; the only code is a single-page prototype built earlier in this session. This document covers Phase 0 and the planning stage (master prompt §102, items 1–20). It contains no production code and makes no external integrations.

- **Saqrih today.** [Saqrih](https://www.saqrih.com/) is a Doha web and software studio offering web apps, SaaS, mobile apps, integrations and AI automation. Its site names no product of its own, so Saqrih One would be its first owned product.
- **Existing prototype.** [Qatar PRO Desk](https://claude.ai/artifact/3DQ8n7hGg5yf4gRL6aGaMs) is a browser-only demo with an expiry runway, a WhatsApp/email outbox (manual send), an Article 54 gratuity calculator and a CBQ-format SIF generator. It has no backend, no auth and no multi-tenancy, and keeps its data only in the browser. Its value is as a clickable demo for Phase 0 interviews, not as a codebase to extend.
- **What this document is:** research findings with sources, an MVP recommendation, the architecture, data and security design, a backlog, cost ranges and the first milestone, all marked as proposals.
- **What it is not:** customer validation, legal advice, or bank-confirmed specifications. Every claim that needs one of those is flagged as a blocker in Risks, blockers and owner decisions.

**Status vocabulary used throughout:** Planned · Designed · Implemented · Tested offline · Validated in staging · Independently reviewed · Approved for production · Released. Everything in this document is at **Planned** or **Designed**.

## Competitor research

Every Qatar-capable HR vendor reviewed sells payroll first. Document expiry is a side feature, and none of them describes a multi-client PRO agency workspace. This matrix comes from each vendor's own marketing page or app-store listing, read on 27 Nov 2026. "Not stated" means the page is silent, not that the feature is missing. Ratings, review counts and customer numbers are the vendors' own claims and have not been verified.

| Vendor | Focus and customers | Qatar WPS / SIF | Document expiry | Employee mobile | Multi-client / agency | Published price | Languages |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Rukn](https://ruknqa.com/) | Qatar manpower and facility firms; camps, timecards | Yes; format confirmed with bank in pilot | QID, passport, work permit, health card; daily summary | Browser web app, no native app | Not stated; roles scoped by camp/site | QAR 10 per active worker/month; 60-day free pilot | EN, AR; worker app adds HI, NE, BN, FIL, UR |
| [Synergia](https://synergia.qa/) | Qatar SMEs, 25 to thousands of staff | Yes, pre-validated files | Yes, advance alerts | Native iOS and Android | Not stated | Not published | Not stated |
| [Stimes](https://stimes.qa/) | Qatar contractors, MEP, manpower, FM | Yes, one-click SIF; bank integrations claimed | Not stated | PWA by link | Not stated | Not published; Lite per employee, Enterprise licence | Onboarding in EN, AR, HI, ML, TL |
| [Keka](https://www.keka.com/qa) | GCC payroll + HR; payroll per CR | Yes, bank-ready SIF; Qatar data hosting claimed | Visa/Iqama alerts (marketing) | Yes (marketing claim) | Payroll per CR; agencies not stated | Not on pages read | AR/EN bilingual claimed |
| [MenaITech](https://menaitech.com/en-qa/faqs-qatar/) | MENA HR/payroll suite; Doha office | Yes, QCB-aligned SIF | Not stated | [MenaME-Pro](https://apps.apple.com/us/app/-/id6745515650) app | Not stated | Not published | AR, EN |
| [Bayzat](https://www.capterra.co.uk/software/166098/Bayzat) | GCC HR, payroll, benefits; UAE/KSA-led | SIF generation (listing) | Not stated | Yes (listing) | Multi-entity enterprises | Per employee per month, amount not published | AR, EN |
| [AhlanHamad](https://ahlanhamad.com/) | GCC HR and payroll | Yes | Licence renewal alerts; visa management | Not stated | Not stated | 30-day trial; per employee | AR, EN, RTL |
| [Solvait](https://solvait.com/) | KSA-first HR; Qatar page exists | Wage-protection files (Arabic) | Residency and contract deadlines | Mobile app + WhatsApp agent | Not stated | Not published | AR, EN |
| [Zoho Payroll Qatar](https://www.zoho.com/en-qa/payroll/pricing) | SME payroll | Yes | Not stated | Employee portal | Not stated | From USD 10/org/month (5 staff) + USD 2/extra employee, annual | AR, EN |
| [greytHR](https://greythr.com/middle-east/pricing) | GCC SME payroll | Yes, SIF | Not stated | Self-service | Not stated | USD 50/month for 10 staff + USD 2/employee | Not stated |
| [Numbris](https://numbris.com/) | Cloud ERP for small businesses | GCC WPS files from payroll | "Documents expiring" counter only | Not stated | Partner programme only | Payroll USD 31/month (25 staff) | AR interface still being completed |
| [ZenHR](https://themiddleeastinsider.com/2026/03/02/zenhr-review-2026-best-arabic-hr-platform-gcc/?lang=ar) | Arabic-first GCC HR | Qatar listed (third-party review) | Not stated | Not stated | Not stated | About USD 5/employee/month (third-party) | AR-first |
| [HONO](https://www.hono.ai/) | Enterprise HCM; UAE office | Not stated | Not stated | iOS and Android | Not stated | Not published | Multilingual claimed |
| [Jisr](https://qatar.websummit.com/wp-media/2025/02/Jisr___Qatar_Summit_2025.docx.docx.pdf) | KSA HR; announced GCC expansion at Qatar Summit 2025 | Not stated | Not stated | Not stated | Not stated | Not published | Not stated |

**Government and bank channels** are partners, not competitors: they are where filings actually happen.

- **Metrash (MoI):** [a 2026 MoI webinar reported](https://www.gulf-times.com/article/733786/qatar/metrash-expands-digital-services-with-its-upgraded-app) more than 2.8 million active users, 500+ services and six languages. Residents [renew residence permits in-app](https://www.qatarliving.com/en/article/how-to-renew-your-residency-permit-using-metrash-app), and companies can [enrol for automatic RP renewal by direct debit](https://gulf-times.com/story/539238/rp-renewal-now-made-easy-with-new-metrash-app). Saqrih One should link to Metrash and never act inside it.
- **Bank WPS portals:** banks run their own portals. [QIB's](https://www.qib.com.qa/en/wps-account-opening-procedures) handles employee payroll-account opening with QID upload. File formats are bank-published ([CBQ spec](https://www.cbq.qa/EN/Wholesale/Ways-to-bank/Documents/wps_file_format_23072015.pdf)), and [QNB has announced a new QCB format](https://qnb.com/sites/qnb/qnbqatar/page/en/enwps.html).
- **PRO agencies today:** [QShield](https://odoo.com/blog/customer-reviews-6/qshield-odoo-built-to-defend-any-business-752), a Qatar PRO and immigration firm of 11–50 staff, runs on Odoo after a 4-month implementation. A Dubai PRO firm on Odoo [listed client document-expiry tracking as a core need](https://www.odoo.com/pl_PL/customers/pro-smart-business-13053119).

**International patterns worth borrowing** (not researched in depth): Remote publishes per-employee Qatar pricing ([USD 29 payroll, USD 699 EOR](https://remote.com/en-za/country-explorer/qatar/contractor-management)). Deel, Rippling, BambooHR, Personio and Employment Hero were not reviewed in this pass; they are listed as open research in Phase 0.

**Not yet verified:** real pricing behind "contact us" pages, app-store ratings, customer reviews, onboarding and migration practice, and security certifications. Each needs a demo request or trial, listed in the Phase 0 plan.

## Market gaps

Only two gaps have supporting evidence: PRO firms run generic tools, and vendor gratuity rules disagree. Everything else in the master prompt's differentiation list is a hypothesis to test in Phase 0.

| Claim | Evidence so far | Status | How Phase 0 tests it |
| --- | --- | --- | --- |
| PRO agencies lack a purpose-built multi-client case tool | No reviewed vendor describes one; QShield (Qatar) and a Dubai PRO firm run on customised Odoo | Partly supported | 20 agency interviews: current tools, client count, hours/week on chasing documents |
| Gratuity calculation is inconsistent across tools | [Keka's GCC help page](https://help.keka.com/hc/en-us/articles/39946742534033-End-of-Service-Gratuity-in-GCC-Countries) applies resignation reductions to Qatar; [Article 54 sources](https://www.gulf-times.com/story/359983/calculation-of-gratuity/amp) describe a flat 3-week minimum after one year | Supported, pending legal review | Counsel confirms the correct rule; test 5 public calculators against fixed cases |
| Companies miss renewals and pay fines | Rukn, Synergia and others market expiry alerts, which implies demand; no frequency data | Hypothesis | Ask 15 companies for last-year counts of late renewals and fines |
| Expatriates want an employer-independent personal account | No evidence collected | Hypothesis | Expatriate interviews across 4+ communities; clickable prototype test |
| Low-literacy, multilingual UI changes adoption | Rukn ships a 7-language worker app; Stimes onboards in 5 languages; Metrash offers 6 | Market signal, not proof | Usability sessions with workers in their own language |
| Employees bring employers (bottom-up acquisition) | No evidence collected | Hypothesis, high uncertainty | Measure "recommend to employer" clicks in the free-tools phase |
| A compliance layer beside existing payroll beats a replacement | Several incumbents already do payroll well | Hypothesis | Ask companies which payroll tool they use and whether they would switch |
| Free calculators drive sign-ups | Common SEO pattern; several competitors publish calculators | Hypothesis | Ship calculators; track sign-ups per 1,000 visits |

The claim that "no one in Qatar does X" should not appear in sales material until a demo or trial confirms it for each named competitor.

## Qatar regulatory dependencies

Nine rule sets constrain the MVP, and none has had Qatar legal review yet. Sources below are secondary summaries (law firms, ILO, news). The Qatar government does not publish official English translations, so the Arabic text in Al Meezan is authoritative.

| Area | Rule (source) | Product impact | Blocker |
| --- | --- | --- | --- |
| Gratuity | Labour Law 14/2004 Art. 54: at least 3 weeks' last basic wage per year after one year ([Gulf Times](https://www.gulf-times.com/story/359983/calculation-of-gratuity/amp), [Clyde & Co](https://www.clydeco.com/en/insights/2016/02/termination-of-employment-and-end-of-service-benef)); Art. 61 dismissal forfeits it | Versioned rule; daily-wage basis (÷30 or ×12÷365) is a configuration choice | Counsel to confirm basis, pro-rating, unpaid-leave and resignation treatment |
| Excluded workers | Domestic workers sit under Law 15/2017: 3-week minimum gratuity, accrues from 10 Oct 2017, payable after 12 months ([Clyde & Co](https://www.clydeco.com/en/insights/2020/07/domestic-workers-law-in-qatar)); Art. 3 exclusions (government, some QP entities) | Calculator asks for the employment framework first; separate rule sets | Counsel to list frameworks and Qatari-national pension interaction |
| Minimum wage | Law 17/2020: QAR 1,000 basic, plus QAR 300 food and QAR 500 housing unless provided ([ILO](https://www.ilo.org/resource/article/introducing-new-minimum-wage)); minister may revise rates | Payroll validator warning; rule needs an effective date | Confirm current rates each release |
| WPS timing | Ministerial Decision 50/2026 amends MD 4/2015: pay within 7 days of the due date; monthly wages due on the 1st ([Envoy](https://www.envoyglobal.com/news-alert/qatar-amends-wage-protection-system-payment-requirements/)) | Payroll calendar and late-file alerts | Read the Al Meezan text; confirm effective date |
| SIF format | CBQ/QCB spec: 11 header fields, 22 record fields, CSV ([CBQ](https://www.cbq.qa/EN/Wholesale/Ways-to-bank/Documents/wps_file_format_23072015.pdf)); QNB announces a new format; a vendor blog says 2026 files must separate fixed and variable pay ([greytHR](https://www.greythr.com/middle-east/blog/qatar-wps-compliance-2026/), unverified) | Spec registry with one version per bank; export disabled by default | Current spec from each target bank, and a test upload per bank |
| Data protection | PDPPL Law 13/2016, regulator NCSA, 14 guidelines ([Clyde & Co](https://www.clydeco.com/en/insights/2021/03/new-regulatory-guidelines-on-the-qatar-persona-1)); special-nature data needs extra care; employment-context processing basis ([DLA Piper](https://www.dlapiperdataprotection.com/index.html?c=QA&t=law)); breach notice when serious damage is likely ([FaceUp](https://www.faceup.com/en/laws-and-regulations/qatar-personal-data-privacy-protection-law)) | Controller/processor split (company = controller, Saqrih = processor for company data; Saqrih = controller for personal accounts); DPA template; breach runbook | Counsel to confirm roles, children's data, health-card data handling |
| Cross-border hosting | Summaries differ: some describe free cross-border flow unless it breaches the law or seriously harms the subject ([DataGuidance](https://www.dataguidance.com/jurisdiction/qatar-federal)); others describe adequacy or approval tests ([Chambers 2026](https://practiceguides.chambers.com/practice-guides/comparison/1129/18517/29027-29028-29029-29030-29031)) | Hosting-region decision; Keka markets in-Qatar hosting, so buyers may expect it | Owner decision plus counsel opinion before M1 infrastructure |
| Government systems | No public API known for MoI/Metrash or MoL; Metrash is MoI's own channel | Link out only; never collect Metrash passwords or OTPs; record statuses as "company-reported" | None for MVP; any integration needs written authorisation |
| App stores | Apple 3.1.1: digital features need in-app purchase; 3.1.3(b) multiplatform access allowed only if also sold in-app; 5.1.1(ix) regulated-field apps from a legal entity ([Apple](https://developer.apple.com/app-store/review/guidelines/)) | Company plans sold on web; employee app free, with no purchase prompts; individual premium needs IAP | Confirm with Apple and Google policy review before the individual premium launch |

Calculators show a "legal information, not advice" notice, the rule version and its effective date. A calculation is stored with the rule version that produced it, so a later rule change never rewrites history.

## Minimum commercially viable product

The MVP is the smallest product a PRO agency would pay for: one place to see every client's expiring documents, run renewals as cases, and stop chasing clients on WhatsApp. It is web-first. A light employee mobile app follows once companies are live.

**In the MVP**

- Organisations of three kinds: company, agency, and Saqrih platform. Users join through memberships with roles.
- Agency-to-company delegation with scoped grants. The company can revoke them, and revocation takes effect immediately.
- Employee records and company records, entered by hand or imported from Excel/CSV with column mapping, preview, validation and an error report.
- Document records (type, number, issue/expiry date, owner, data source) with optional attachments in private storage.
- A reminder engine: configurable offsets, email and in-app first, then WhatsApp utility templates once a provider is approved. Delivery logs, dedupe, and reminders rescheduled when an expiry changes.
- Renewal cases with a checklist, assignee, due date, comments, attachments and a status history, in Kanban and table views.
- An agency client portal, so a client company can see its renewals, upload requested documents and approve a quote.
- A compliance calendar and three reports: expiring, overdue, and missing documents.
- An audit log of sensitive actions.
- Manual invoicing for pilots (bank transfer), with no payment gateway yet.

**Built alongside, as acquisition tools:** a public gratuity calculator (versioned rules, after legal review) and a WPS file checker that runs entirely in the browser, so payroll files never reach Saqrih servers.

**Explicitly out of the MVP:** payroll runs and payslips, leave, attendance, OCR, the AI assistant, the marketplace, individual premium, custom-domain white-labelling, bank SIF export and any government integration.

**MVP done means** 3 paying pilots (at least one agency) are running live renewals, reminders have been delivered with logs for 60 days, and cross-tenant tests pass with no open critical findings.

The feature dependency map is drawn below; it shows why tenancy and permissions must come before any feature that holds customer data.

&#91;embedded content: feature dependency map · 4 layers\]

Each layer depends on everything to its left. The dashed column waits for pilot evidence and its own approvals.

## Technical architecture

The design is one TypeScript modular monolith (NestJS API plus a worker process from the same codebase) over PostgreSQL, Redis and private object storage. It is deployed in a Qatar cloud region unless counsel advises otherwise. Microservices are not justified at MVP scale; module boundaries leave room to extract services later.

| Layer | Choice | Why | ADR |
| --- | --- | --- | --- |
| Monorepo | pnpm workspaces + Turborepo | Shared types, validation and API client across web, mobile and API | ADR-001 |
| API | NestJS, REST, OpenAPI 3.1 generated from code | Structured modules, guards for authorisation, mature ecosystem | ADR-002 |
| Database | PostgreSQL 16; Prisma or Drizzle for migrations (decide in M1 spike); row-level security as defence in depth | Relational ownership model; RLS backs up app-level tenant checks | ADR-003 |
| Auth | Decide in M1: self-hosted (Keycloak or Ory) vs managed. Needs OIDC, MFA, device sessions, phone OTP, Google/Apple sign-in, and must be in-region | Identity data has the strictest residency question | ADR-004 |
| Queue / jobs | Redis + BullMQ; durable schedules held in Postgres and enqueued by a scheduler | Reminders survive restarts; idempotent job keys | ADR-005 |
| Files | S3-compatible private buckets, per-tenant prefixes, signed URLs ≤ 5 minutes, ClamAV scan before release | Identity documents never get public URLs | ADR-006 |
| Web | Next.js (App Router), CSS Modules, own component library in packages/ui; no Tailwind | Matches brief; one design system for portal, admin and marketing | ADR-007 |
| Mobile | Expo (React Native) + Expo Router, expo-secure-store, FCM/APNs through expo-notifications | One codebase for Android and iOS; OTA updates for non-native fixes | ADR-008 |
| Notifications | One notification service: in-app, email (transactional provider), push, WhatsApp Cloud API through an approved BSP | One place for templates, preferences, dedupe and delivery logs | ADR-009 |
| Hosting | Candidates with Doha regions: [Google Cloud me-central1](https://cloud.google.com/blog/products/infrastructure/new-google-cloud-region-now-open-in-qatar) (open since 2023) and [Azure Qatar Central](https://www.theregister.com/2022/08/16/azure_cloud_region_qatar/) (since 2022). AWS's nearest regions are Bahrain and UAE | PDPPL position and buyer expectations; managed Postgres and Redis must be available in-region | ADR-010 (owner decision) |
| Infra | Docker, Terraform, GitHub Actions; dev, staging, prod in separate projects | Reproducible environments, reviewed changes | ADR-011 |
| Observability | OpenTelemetry → managed logs and metrics; Sentry (self-hosted or in-region) with PII scrubbing | Errors without leaking QIDs or salaries | ADR-012 |

**Repository layout:** `apps/api`, `apps/worker`, `apps/web` (client and agency portals), `apps/admin`, `apps/marketing`, `apps/mobile`; `packages/ui`, `types`, `api-client` (generated), `validation` (zod), `i18n`, `calculations` (pure, versioned rules with test vectors), `config`; plus `infrastructure/`, `database/`, `docs/adr/`, `docs/milestones/`.

**Rules that keep the monolith healthy:**

- Each module owns its tables, and other modules call its service, never its tables.
- Calculations live only in `packages/calculations` and run on the server. The web free tools import the same package, so results cannot drift between clients.
- Every query runs through a tenant-scoped repository that requires an `orgId` from the verified membership, never from the request body.
- Feature flags default to off for WPS export, WhatsApp, OCR, AI and payments.

The component diagram is drawn below.

&#91;embedded content: component architecture · MVP\]

Clients never touch the database or storage directly. The worker shares the API's code and tenant rules, and filings with banks and government stay with people.

## Data model, ownership and account separation

Every row has exactly one owner, either a personal workspace or an organisation, and crossing that boundary always needs an explicit, revocable grant. Employer records and a person's own records are different rows. They are linked, never merged.

**The separation in one sentence:** a `user` owns a `personal_workspace`; a company owns `employee` rows; an `employment_link` joins the two only after the person accepts, and sharing a personal document with the employer creates a `share_grant` and never copies the record.

| Entity | Owner | Key fields | Notes |
| --- | --- | --- | --- |
| user | the person | id, email/phone (verified), locale, mfa | Login identity only; holds no employer data |
| personal\_workspace | user | id, user\_id | Created at sign-up; survives every job change |
| organisation | org | id, kind (company / agency / platform), legal\_name, cr\_no, eid, verified\_at | Kind drives which modules are enabled |
| membership | org | org\_id, user\_id, role\_id, status, mfa\_required | A user can hold memberships in many orgs |
| role / permission | org (custom) or platform (built-in) | role\_id, permission keys | Permissions are strings such as `doc.read.employee`, checked on the server |
| branch / department | org | org\_id, name, parent\_id | Used for scoping and filters |
| employee | company org | org\_id, staff\_no, name, nationality, joined\_on, left\_on, status | The employer's record; can exist without any user |
| employment\_link | both (bilateral) | employee\_id, user\_id, invited\_by, accepted\_at, ended\_at, scopes | Offboarding sets ended\_at; the personal workspace is untouched |
| dependent | personal workspace | workspace\_id, relation, name, dob (optional) | Never visible to employers unless shared; extra safeguards for children |
| document\_type | platform + org overrides | code (QID, PASSPORT, HEALTH\_CARD, CR, TRADE\_LICENSE…), jurisdiction, default reminder offsets | Applicability rules attach here |
| document | personal workspace or org | owner\_kind, owner\_id, subject (employee / dependent / org / self), type, number (encrypted), issued\_on, expires\_on, source (self / employer / agency / OCR-reviewed), verified\_by | One table, strict owner columns, RLS on owner |
| document\_version / attachment | same as document | document\_id, storage\_key, sha256, scan\_status, uploaded\_by | Immutable; old versions retained per policy |
| share\_grant | grantor | resource, grantee\_org, scopes, expires\_at, revoked\_at | Person to employer, or company to agency |
| delegation | client company | agency\_org\_id, client\_org\_id, scopes (renewals, employee basic, documents, no payroll by default), granted\_by, revoked\_at | Every agency query joins through an active delegation |
| reminder\_schedule / reminder | owner of document | document\_id, offset\_days, due\_at, status, dedupe\_key | Recomputed when expires\_on changes; obsolete reminders cancelled |
| notification / delivery | recipient org or workspace | channel, template\_id, locale, provider\_id, status, attempts | Delivered only when the provider confirms |
| case | org (company or agency acting under a delegation) | ref\_no, client\_org\_id, subject, service\_type, status, assignee, due\_on, fees (agency / government kept separate) | Internal status is never shown as a government status |
| case\_event / comment / checklist\_item | case owner | case\_id, kind, actor, at, payload | Append-only timeline |
| calc\_rule\_version / calc\_record | platform / creator | rule\_code, version, effective\_from, source\_refs, review\_status; inputs, outputs, rule\_version | Results are never recomputed silently |
| wps\_spec\_version / wps\_export | platform / company | bank, version, field schema; period, file hash, approved\_by | Later phase; export behind a flag |
| consent / data\_request | person or org | purpose, basis, given\_at, withdrawn\_at; access / export / delete | PDPPL evidence |
| audit\_event | platform (append-only) | at, actor, org\_id, action, resource, ip, request\_id | Holds no document content; write-only role; hash-chained |

**Data classification** decides storage, logging and retention:

| Class | Examples | Handling |
| --- | --- | --- |
| C4 restricted | Passport and QID images, document numbers, IBANs, salaries, health-card data | Encrypted at application level (envelope keys per tenant); masked in UI; never logged; signed-URL access is audited |
| C3 confidential | Names, phone numbers, emails, employment dates, case notes | Encrypted at rest; tenant-scoped; scrubbed from error reports |
| C2 internal | Org settings, templates, aggregate counts | Standard controls |
| C1 public | Calculator rules, help content | Public |

Retention periods per class need counsel input (Labour Law record-keeping, PDPPL minimisation). Until then the default is to keep while the account is active, then delete 90 days after closure, except audit events and records under legal hold.

## Multi-tenant access model

Access is denied unless three things line up: an active membership in the acting org, a role permission for the action, and a path from that org to the resource. The path is ownership, an active delegation, or an active share grant. The server checks all three on every request. The UI only hides what the server would refuse anyway.

**How a request is authorised**

1. The token identifies the user and the workspace they selected (personal or an org). The workspace switcher only changes this claim.
2. The API loads the membership for (user, org) and rejects the request if it is missing, suspended, or lacks the required MFA.
3. The guard checks the permission key, for example `case.update`.
4. The repository adds the scope: `owner_org = :org`, OR an active delegation from the resource owner to `:org` that covers the scope, OR an active share grant to `:org`.
5. Postgres RLS re-checks the same predicate through `SET app.org_id`, so a missed filter in code still returns nothing.
6. Sensitive reads and every write create an audit event.

Revocation needs no cache flush: delegations and grants are checked live, and cached lists carry the delegation version in their key.

**MVP permission matrix** (✓ allowed · S scoped · – denied; custom roles can narrow these defaults, never widen them past the org's own rights):

| Action | Individual | Employee | Company admin | HR manager | PRO officer | Finance | Auditor | Agency officer | Saqrih support |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Own personal documents and dependents | ✓ | ✓ | own only | own only | own only | own only | own only | own only | – |
| View own employer record | – | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | – | – |
| List employees | – | – | ✓ | ✓ | ✓ | ✓ | read | S (delegated clients) | break-glass |
| Edit employee documents | – | request a correction | ✓ | ✓ | ✓ | – | – | S (renewal scope) | – |
| View document images | own | own | ✓ | ✓ | ✓ | – | – | S, logged | – |
| View salary and IBAN | – | own | ✓ | ✓ | – | ✓ | read | – (unless granted) | – |
| Create and update cases | – | – | ✓ | ✓ | ✓ | – | read | S | – |
| Approve quotes | – | – | ✓ | ✓ | – | ✓ | – | – | – |
| Bulk import / bulk update | – | – | ✓ | ✓ | – | – | – | S, client approves | – |
| Export reports | own data | own data | ✓ | ✓ | S | ✓ | ✓ | S | – |
| Manage roles and delegations | – | – | ✓ | – | – | – | – | – | – |
| Read the audit log | own | own | ✓ | – | – | – | ✓ | own agency | security admin only |

**Break-glass support access** needs a ticket number, the customer admin's approval, a 60-minute expiry, read-only scope by default, and an audit entry the customer can see. There is no general "impersonate user" feature.

**Required isolation tests** (run in CI on every merge):

- Company A cannot read, list, export or guess the IDs of Company B's employees, documents, cases or files.
- An agency cannot reach a client whose delegation is missing, expired or revoked.
- An employee cannot reach another employee's record or payslip.
- An employer cannot see a linked employee's personal documents without a grant.
- Background jobs and exports keep the org of the job that created them.
- Signed URLs expire and are bound to the requesting user.

## Security threat model

The worst realistic failure is one tenant reading another tenant's identity documents. Cross-tenant isolation, file access and agency delegation therefore get the most controls and the earliest tests. Ratings are initial estimates for discussion.

| # | Threat | Asset | Risk | Main controls | Verified by |
| --- | --- | --- | --- | --- | --- |
| T1 | IDOR or a missing tenant filter exposes another org's records | All C3/C4 data | High | Scoped repositories, RLS, UUIDv7 IDs, deny by default | Isolation test suite; external pentest before pilot |
| T2 | Revoked or over-broad agency access persists | Client employee data | High | Live delegation checks, narrow default scopes, payroll excluded unless granted, revocation audit | Revocation e2e test (access fails on the next request) |
| T3 | Leaked or long-lived file URLs | Passport/QID images | High | Private buckets, ≤ 5-minute signed URLs bound to the user, download audit, optional watermark | URL-expiry test; bucket policy scan |
| T4 | Account takeover of an HR admin or agency owner | Whole tenant | High | MFA required for privileged roles, rate limits, device sessions, new-device alerts, passkey option | Auth test cases; credential-stuffing simulation |
| T5 | Malicious upload (malware, polyglot, oversized file) | Platform, other users | Medium | Type sniffing, size caps, ClamAV scan, re-encoded image previews, files quarantined until clean | Upload fuzz tests |
| T6 | Spreadsheet formula injection in exports; parser exploits on import | Users' machines, data integrity | Medium | Escape leading `= + - @` in exports, sandboxed parsing in the worker, row limits | Import/export test fixtures |
| T7 | Sensitive data in logs, analytics or crash reports | C4 fields | Medium | Field-level redaction at the logger, Sentry scrubbing, analytics events with IDs only | Log-scan CI check for QID/IBAN patterns |
| T8 | Insider or support misuse | Any tenant | Medium | Break-glass only, customer-visible audit, separate admin app on its own auth realm, least privilege | Quarterly access review |
| T9 | Duplicate or misdirected WhatsApp/email messages | Privacy, cost, trust | Medium | Dedupe keys, per-recipient opt-in, previews with no document numbers, cost caps per org | Notification idempotency tests |
| T10 | Impersonating an employer to link to employees | Employees' personal data | Medium | Verified org before invites, expiring single-use invites, a consent screen naming the org and scopes | Linking e2e test |
| T11 | Tampered audit log or calculation history | Evidence | Low–medium | Append-only table, hash chain, write-only DB role, offsite copy | Integrity check job |
| T12 | Supply-chain compromise (npm) | Build and runtime | Medium | Lockfiles, Renovate with review, SCA and secret scanning, minimal dependencies, signed builds | CI gates |
| T13 | Phishing that imitates Saqrih One or government services | Users | Medium | No links that ask for government credentials; branded sender domains with DMARC; in-app message centre as the canonical channel | Content review checklist |
| T14 | Backup exposure or failed restore | All data | Medium | Encrypted backups, separate account, quarterly restore drill, defined RPO/RTO | Restore test report |

The baseline follows the OWASP ASVS (web/API) and MASVS (mobile) checklists. Each milestone report lists the controls added and tested.

## Initial UI/UX design system

The Saqrih palette works for surfaces and accents but not for small text. Lime on white measures 1.31:1 and sage on white 3.67:1, both below the WCAG AA minimum of 4.5:1 for body text. Body text therefore uses forest or a darkened sage, and lime is kept for fills on dark grounds.

| Token | Value | Use | Contrast (measured) |
| --- | --- | --- | --- |
| `ink.forest` | #162D24 | Primary text, dark surfaces, app bar | 14.63:1 on white |
| `accent.lime` | #C8F04A | Primary button fill and focus ring on forest; never text on white | 11.16:1 forest on lime |
| `ink.sage` | #718C78 | Icons, dividers, large text (18 pt+) only | 3.67:1 on white |
| `ink.sage-strong` | #4F6B57 | Secondary text | 5.88:1 on white |
| `surface` | #FFFFFF | Page ground | – |
| `status.expired` | #B42318 | Expired / critical; always paired with an icon and a word | 6.57:1 on white |
| `status.due` | #8A5A00 | Due within 30 days | 5.93:1 on white |
| `status.ok` | #1F6F43 | Valid / complete | 6.15:1 on white |

**Type:** Manrope (display and UI) with a system fallback. For Arabic, IBM Plex Sans Arabic or Noto Sans Arabic (choose by a reading test with Arabic users). Other scripts use Noto Sans in Devanagari, Malayalam, Tamil, Sinhala and Bengali, and Noto Nastaliq Urdu for Urdu. Scripts load as subsets per locale to save bandwidth. The type scale is 13 / 15 / 17 / 22 / 28 / 36, with body at 16–17 on mobile.

**Layout and behaviour:**

- 8-point spacing and 48-pixel minimum touch targets.
- Logical CSS properties (`margin-inline-start`) so Arabic and Urdu mirror without forked styles.
- Dates shown with a localised month name plus the ISO date, since expiries are where mistakes cost money.
- Numbers in Western digits by default, with an Eastern Arabic option.
- Status is never shown by colour alone: icon, word and days-left always appear together ("Expires in 12 days").
- Every data badge shows its source: Self-entered, From employer, From agency. No badge ever says "Verified by government" without an authorised source.
- Low-bandwidth mode: no web fonts for Indic scripts on 2G or 3G, list virtualisation, images only on request.

**Navigation** follows the master prompt: Employee (Home, Documents, Requests, Services, Profile); Company (Dashboard, Employees, Compliance, Tasks, More); Agency (Dashboard, Clients, Cases, Tasks, More). A workspace switcher sits in the header and shows the org name and logo, so the active tenant is always visible.

**First components for packages/ui:**

- Button, Field (with an error slot), Select, DatePicker (keyboard and screen-reader tested), Table with a mobile stack, StatusChip, DocumentCard, CaseCard, Kanban column, Empty / Error / Offline / Permission-denied states, Toast with undo, ConfirmDialog for destructive actions.
- The screen inventory in §54 of the master prompt maps onto these. Screens are designed in Phase 0 as a clickable prototype, not built.

## Phased backlog, timeline and team

With a five-person team, a pilot-ready compliance MVP is about 5–6 months from approval: 8 weeks of Phase 0 with M1 alongside, then about 14 weeks of build (M2–M5). Paying pilots run in weeks 23–34 (about months 6–8). These are estimates, not commitments. Each milestone ends in a review report, and the next one starts only with owner approval.

| Milestone | Objective | Main scope | Exit evidence | Est. weeks |
| --- | --- | --- | --- | --- |
| P0 | Validate demand and pricing | Interviews, competitor demos, clickable prototype, counsel and bank outreach, go/no-go | Interview log, pricing signal, 3–5 pilot letters of intent | 6–8 |
| M1 | Platform foundation | Monorepo, CI, API skeleton, auth spike, orgs/memberships/roles, RLS, audit log, design tokens | Isolation tests green; ADR-001–012 accepted | 4 |
| M2 | Records and import | Employees, company records, branches/departments, Excel/CSV import with mapping and rollback | 10,000-row synthetic import in under 2 minutes; injection tests pass | 3 |
| M3 | Documents and reminders | Document types, documents, attachments with scanning, reminder engine, email and in-app channels | Expiry change re-plans reminders; no duplicates in 10,000-reminder soak test | 4 |
| M4 | Agency and cases | Agency orgs, delegation and revocation, cases, Kanban, client portal, quotes | Revocation e2e; client sees only its own cases | 4 |
| M5 | Pilot hardening | Reports, calendar, Saqrih admin (verification, break-glass), WhatsApp via BSP (flagged), backups, pentest | Pentest with no open criticals; restore drill passes | 3 |
| Pilot | Prove value | 3–5 customers live, weekly feedback, manual invoicing | Renewal on paid plans; time-saved measures | 8–12 |
| M6 | Free tools | Public gratuity calculator (counsel-approved rules), browser-only WPS file checker, EN/AR marketing site | Counsel sign-off; checker sends no network requests with file data | 3–4 (parallel with Pilot) |
| M7 | Employee app and personal accounts | Expo app, invites and linking, personal vault, dependents, push | Linking hides private documents; app-store review passed | 10–12 |
| M8 | WPS export | Spec registry, per-bank exporters, finance approval, export history | Test file accepted by each launch bank | 6–8 per first two banks |
| Later | Payslips, leave, OCR, assistant, marketplace, GCC | Each gated by its own validation | Per gate | – |

**Team assumed:** tech lead and full-stack engineer, two full-stack engineers, a React Native engineer from M6, a half-time product designer, a half-time QA engineer. Also needed: a part-time Qatar employment and data-protection counsel, and the owner acting as product owner for interviews and sales. A smaller team stretches the timeline roughly in proportion.

The roadmap drawing below shows the phases and the gates between them.

&#91;embedded content: roadmap · 5 phases, 4 gates\]

Bands are not drawn to scale. The diamonds are the gates: each needs evidence and owner approval before the next band starts.

## External services and cost estimates

Non-people running costs at pilot scale are roughly USD 1,200–2,500 a month. People are the main cost by a wide margin. Figures marked "approx." are planning estimates from general market knowledge; they need quotes before budgeting.

| Service | Purpose | Cost basis | Est. at pilot |
| --- | --- | --- | --- |
| Cloud in a Doha region (GCP or Azure) | API, worker, Postgres HA, Redis, object storage, staging + prod | Managed services; [Doha pricing runs above the cheapest regions](https://cloudprice.net/gcp/regions/me-central1) | approx. USD 800–1,800/month |
| WhatsApp Business Platform via a BSP | Renewal reminders (utility templates) | Meta per-message pricing; [Qatar utility about USD 0.0091 per message](https://whautomate.com/whatsapp-business-api-pricing-qatar) (third-party rate card); [rates update on Meta's calendar](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md); BSP fees extra | 5,000 employees × 4 reminders × 2 recipients = 40,000 messages ≈ USD 364/year plus BSP |
| Transactional email | Invites, reminders, digests | Volume-based | approx. USD 20–100/month |
| Push (FCM / APNs) | Mobile reminders | Free at this scale | USD 0 |
| Error tracking and logs | Sentry or equivalent, in-region or scrubbed | Seats + events | approx. USD 50–300/month |
| Malware scanning | ClamAV self-hosted | Compute only | Included in cloud |
| Auth | Self-hosted (compute) or managed (per active user) | ADR-004 | approx. USD 0–300/month |
| App stores | Apple Developer Program, Google Play | Annual / one-time | approx. USD 99/year + USD 25 once |
| Penetration test | Before pilot and yearly | Fixed-scope engagement | approx. USD 8,000–20,000 each (quote needed) |
| Qatar legal counsel | Labour Law rules, PDPPL, terms, DPA, marketplace later | Retainer or fixed fee | Quote needed |
| Payment gateway (later) | Subscriptions | Per-transaction fees; Qatar-licensed provider | Not needed for pilots |
| OCR / AI (later) | Document extraction, assistant | Per page / per token; only after privacy review | Not in MVP |

WhatsApp stays cheap at this volume, so the real cost risk is BSP platform fees and marketing-category misuse. Templates are submitted as utility and checked for that category.

## Phase 0 validation plan

Phase 0 succeeds if at least three Qatar organisations, one of them a PRO agency, sign a paid-pilot letter of intent at or near the proposed price. No interviews have been held yet. The existing [Qatar PRO Desk prototype](https://claude.ai/artifact/3DQ8n7hGg5yf4gRL6aGaMs) can serve as the demo until a branded clickable prototype is ready.

**Weeks 1–2: set up**

- [ ] Build the target list: 50 companies of 20–300 staff (construction, manpower, FM, cleaning, hospitality, security) and 20 PRO agencies, from directories and personal network only. No scraping.
- [ ] Write interview guides for agencies, companies and expatriates, and get counsel to review the consent wording.
- [ ] Request demos or trials from Rukn, Synergia, Stimes, Keka, MenaITech and Bayzat. Record pricing, onboarding and PRO features.
- [ ] Send SIF specification requests to QNB, CBQ, QIB, Doha Bank and Dukhan Bank through a corporate banking contact.
- [ ] Engage counsel: Article 54 rule set, Law 15/2017, PDPPL roles, hosting opinion.

**Weeks 3–6: learn**

- [ ] Interview at least 15 companies and 8 agencies. Capture current tools, renewals per month, late renewals and fines last year, hours spent chasing documents, and willingness to pay.
- [ ] Interview at least 20 expatriates across at least 4 language communities about personal reminders, family documents and trust in employer-linked apps.
- [ ] Test the clickable prototype with 5 agency users and 5 HR users. Record task success on: find this week's expiries, open a renewal case, ask a client for a document.
- [ ] Test the price points: Starter QAR 99, Standard QAR 299, Agency QAR 499–1,499, and per-employee alternatives (Rukn charges QAR 10 per active worker).

**Weeks 7–8: decide**

- [ ] Write the synthesis: verified pains, ranked; the willingness-to-pay range; and which differentiators held up.
- [ ] Ask for paid-pilot letters of intent.
- [ ] Hold the go/no-go review with the owner.

**Go/no-go criteria**

| Signal | Go | Rethink |
| --- | --- | --- |
| Paid-pilot letters of intent | ≥ 3, including ≥ 1 agency | 0–1 |
| Agencies managing ≥ 5 client companies in spreadsheets or a general ERP | ≥ 50% of agencies interviewed | < 25% |
| Companies reporting a late renewal or fine in the last 12 months | ≥ 40% | < 15% |
| Acceptable price for the target package | Median ≥ QAR 250/month for 50–100 staff | Median < QAR 100 |
| Counsel confirms the MVP needs no special licence | Yes | Licence needed (re-plan) |

A "rethink" result on agencies but a "go" on companies points to a company-first MVP. The architecture supports either order.

## Milestone M1 proposal: platform foundation

M1 builds the tenant boundary and nothing that holds real customer data. It runs locally on Docker with synthetic data and calls no paid or external service, so it can be reverted by deleting the repository. Estimate: 4 weeks, 2 engineers.

**Objective:** prove that an org-scoped API with roles, delegation stubs, RLS and an audit log blocks every cross-tenant path we can think of, before any feature is built on it.

**In scope**

1. Monorepo (pnpm, Turborepo, TypeScript strict, ESLint, Prettier), with `apps/api`, `apps/worker` (empty job runner), `packages/types`, `packages/validation`, `packages/config`, and `docs/adr` + `docs/milestones`.
2. Docker Compose for Postgres 16 and Redis; migrations; a synthetic seed (3 companies, 1 agency, 40 employees, all fake).
3. Tables: `user`, `organisation`, `membership`, `role`, `role_permission`, `delegation` (data only), `audit_event`. RLS policies on org-owned tables.
4. Auth behind an interface. A development-only token issuer for tests; the real provider is picked in an ADR-004 spike comparing 2 options, with a written recommendation.
5. NestJS guards: membership, permission and tenant scope; a scoped repository base class; request-ID and audit middleware; redaction in the logger.
6. Endpoints: `GET /health`, `GET /me`, `GET /orgs/:id`, `GET /orgs/:id/members`, `POST /orgs/:id/members` (invite stub, no email sent).
7. `packages/calculations` with the Article 54 rule as **draft v0**, unexposed, plus its test vectors. It is marked "pending counsel review".
8. CI (GitHub Actions): typecheck, lint, unit, integration against an ephemeral Postgres, isolation suite, dependency and secret scanning.

**Out of scope:** any UI, mobile, file storage, notifications, imports, cloud deployment, real auth provider accounts, emails, WhatsApp.

**Acceptance criteria**

- [ ] Seeded user of Company A gets 404 on every Company B resource across all 5 endpoints, including by guessed UUIDs.
- [ ] Turning off the app-level filter in a test build still returns zero cross-tenant rows (RLS works).
- [ ] A member without `member.invite` gets 403; the attempt is audited.
- [ ] Audit events cannot be updated or deleted by the application role.
- [ ] Logs from the full test run contain no seeded QID-like or IBAN-like strings.
- [ ] Draft gratuity vectors pass, including: 10.87 years at QAR 12,000 basic gives QAR 91,318.36; 331 days gives no entitlement; Article 61 gives no entitlement.
- [ ] ADR-001 to ADR-005 written; ADR-004 recommendation ready for owner approval.
- [ ] The M1 milestone report is committed to `docs/milestones/M1.md` and printed in chat.

**Security risks handled in M1:** T1 (IDOR), T7 (logs), T11 (audit tampering), T12 (supply chain).

**Needs owner approval to start:** go-ahead for M1 itself, GitHub organisation and repository name, and whether M1 may start in parallel with Phase 0 interviews (recommended, because M1 makes no commitments about features).

## Risks, blockers and owner decisions

Nine decisions need the owner, and the first four gate M1 or Phase 0. Each has a recommended default so work can continue if the owner agrees.

| # | Decision | Options | Recommendation | Needed by |
| --- | --- | --- | --- | --- |
| D1 | Phase order | Personal app first (master prompt) vs B2B compliance first | B2B compliance first; personal accounts in M7 | Before M1 |
| D2 | Start M1 alongside Phase 0? | Wait for go/no-go vs parallel | Parallel: M1 commits to no features | Before M1 |
| D3 | Hosting region | GCP Doha, Azure Qatar Central, out-of-country | A Doha region, final pick after a managed-service availability check and counsel's view | Before M3 (first real data) |
| D4 | Budget and team | Size and hiring vs Saqrih's own staff | 5 people as in the backlog, or the timeline scales | Before M1 |
| D5 | Legal counsel | Firm and scope | Fixed-fee engagement for Labour Law rules + PDPPL + terms/DPA | Phase 0 week 1 |
| D6 | Bank relationships | Who requests SIF specs and test accounts | Owner via a corporate banking contact | Phase 0 week 1 |
| D7 | Product name | "Saqrih One" vs sub-brand | Trademark and domain check before any public launch | Before M6 |
| D8 | Auth provider | Self-hosted vs managed | Decided from the M1 spike | End of M1 |
| D9 | Pilot pricing | Flat tiers vs per-employee | Decide from Phase 0 data | Phase 0 week 8 |

**Blockers** (facts that cannot be assumed):

- No customer interviews or pilot commitments yet.
- No counsel review of any calculator rule, including the conflict between Keka's resignation scale and the Article 54 sources.
- No current bank SIF specification beyond CBQ's 2015 document. The new QCB format's fields are unknown here.
- The official text and effective date of MD 50/2026 have not been read.
- No confirmed licence position for running PRO services or a marketplace.

**Top risks**

| Risk | Likelihood | Impact | Response |
| --- | --- | --- | --- |
| Agencies prefer their current ERP/WhatsApp setup and won't switch | Medium | High | Import from spreadsheets in minutes; the client portal saves them calls; pilot with migration done for them |
| Incumbents add PRO case features | Medium | Medium | Move fast on agency workflows and multi-client depth; this is not a durable moat, so price on service |
| A wrong legal calculation is published | Medium | High | Counsel sign-off, versioned rules, a visible "estimate" label, test vectors in CI |
| A data breach of identity documents | Low–medium | Severe | Controls T1–T14; pentest before pilot; cyber insurance quote |
| A bank rejects generated files | Medium | Medium | Export stays off until a test file is accepted for that bank |
| A WhatsApp template is reclassified as marketing, raising cost | Medium | Low | Utility-only wording, cost caps, email fallback |
| Scope creep from the 103-section brief | High | High | Milestone gates; nothing starts without approval; this backlog is the source of truth |
| App-store rejection over payments or sensitive data | Low–medium | Medium | Web billing for B2B; no purchase prompts in the employee app; submit as Saqrih's legal entity |

## Milestone M0 report

**M0 · Phase 0 discovery and architecture planning · Status: Designed (planning only), awaiting owner approval.**

| Item | Result |
| --- | --- |
| Approved scope | Master prompt §102 items 1–20: research, MVP, architecture, data, tenancy, threat model, design system, backlog, costs, M1 proposal |
| Implementation summary | This document. No application code written |
| Files created | This doc; `docs/milestones/M0.md` (copy of this report) in the session workspace |
| Files modified | None. The earlier Qatar PRO Desk prototype is unchanged |
| Architecture decisions | Modular monolith, NestJS + Postgres RLS + BullMQ, Expo, Next.js with CSS Modules, Doha-region hosting proposed. ADRs 001–012 drafted as table rows, not yet accepted |
| Security considerations | Threat model T1–T14; isolation tests defined as CI gates |
| Privacy considerations | Owner-per-row model, share grants, delegation scopes, C1–C4 classification; controller/processor split pending counsel |
| Regulatory considerations | 9-row register; WPS export, calculators and WhatsApp flagged off until approvals |
| Tests added / executed | None in M0 (no code). Earlier prototype logic checks from this session (gratuity, IBAN, SIF) are not M0 evidence |
| Known limitations | Research used vendor marketing pages and secondary legal summaries; no demos, no interviews, no bank specs beyond CBQ 2015; international competitors not reviewed in depth; costs approximate |
| Unresolved issues | Gratuity resignation rule conflict; cross-border transfer interpretation; current SIF fields; MD 50/2026 text |
| Dependencies | Owner decisions D1–D9; counsel; bank specs; interview access |
| Working tree | No repository exists yet |
| Prohibited actions not performed | No code committed or pushed; no deployments; no paid API calls; no emails or WhatsApp messages sent; no contact with banks, government systems or competitors; no real personal data used |
| Recommended next milestone | Owner reviews D1–D4, then M1 (platform foundation) in parallel with Phase 0 weeks 1–4 |
| Directional progress | Planning about 80% complete for MVP scope; validation 0% (not started); build 0% |
