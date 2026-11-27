# ADR-014: Agency delegation and renewal cases

Status: Accepted (M4). Numbered 014 because ADR-007 to ADR-012 are reserved in the plan (web, mobile, notifications, hosting, infrastructure, observability).

## Context
Threat T2 is that revoked or over-broad agency access persists. The plan requires:
- every agency query joins through an active delegation;
- the company can revoke, and revocation takes effect immediately;
- payroll is never included by default;
- the client sees its own cases;
- an agency's internal notes stay internal;
- agency and government fees stay separate.

## Decision
- **Delegation.** Only the client company grants and revokes (`delegation.manage`; company admin only, per the plan matrix).
  - The target must be a verified agency.
  - There is one active delegation per agency/client pair.
  - Every scope must be listed explicitly; none is implied, including payroll.
  - Grants and revocations are audited.
- **Agency reads of client data** go through `/orgs/{agency}/clients/{client}/…`:
  - `TenantGuard` checks the caller is an active member of the agency.
  - `PermissionGuard` checks `client.read`.
  - `DelegationGuard` loads the delegation **live** on every request: no active delegation → 404 (audited); scope missing → 403.
  - The data query then runs in a **delegated session**: `app.org_id` = client, `app.delegation_id` = delegation.
- **RLS in delegated sessions (migration 0006).** Every policy re-checks the delegation by id, its client, revocation, expiry and scopes. A missed application check therefore still returns only in-scope rows, and a revoked delegation returns nothing.

  | Scope | Tables it opens |
  | --- | --- |
  | `employee.basic` | employees, branches, departments |
  | `documents` or `renewals` | documents, reminders |
  | `documents` | attachments |

  Members, users, audit, imports, notifications, email, jobs and delegations are **never** visible in a delegated session.
- **Minimal fields.** Agencies receive basic employee fields only: no email or phone. Documents come with masked numbers. Full numbers and files are not available to agencies in M4.
- **Audit.** Every agency read of client data is recorded in the **client's** audit log.
- **Cases.**
  - `service_case.org_id` is the client company and `agency_org_id` the handling agency (NULL = in-house).
  - Visibility: the company sees all cases about itself. The agency sees its handled cases only while its `renewals` delegation is active, enforced in RLS through `app_case_visible` / `app_case_handler`.
  - Only the handler changes a case: status, checklist, assignee, quotes.
  - Status transitions are fixed in `CASE_TRANSITIONS`. Statuses are internal workflow states, never government statuses.
- **Timeline** (`case_event`) is append-only.
  - `internal` events are visible only to the organisation that wrote them.
  - A client's comments are always shared.
- **Quotes.**
  - The agency sends quotes with agency and government fees kept separate, in QAR with 2 decimals.
  - A new quote withdraws the open one.
  - The client company approves or rejects once (`case.approve`: admin, HR, finance), audited in both organisations' logs.
- **Completing a renewal** with `newExpiresOn` updates the linked document and re-plans its reminders in the same transaction. For an agency, the transaction switches to a delegated session first, so RLS re-checks the delegation.

## Consequences
- Revocation needs no cache invalidation, because nothing about access is cached.
- An agency loses sight of its handled cases for a client the moment it is revoked. The client keeps the full history.
- Each delegated statement calls a small `SECURITY DEFINER` check. Cost is negligible at MVP size; revisit with large agency portfolios.
- **Not in M4:**
  - agency access to full numbers or files;
  - per-scope write rights beyond renewals;
  - case attachments (clients attach files to the linked document instead);
  - invoices and payments;
  - a UI.
- **Gap:** the client "portal" is the company-context API (cases, comments, quote decisions). There is still no frontend.
