# ADR-015: Platform administration and break-glass support access

Status: Accepted (M5).

## Context
Saqrih staff must verify organisations before sensitive features are used. Occasionally they also need to look at a customer's records to resolve a support ticket. The plan rules this out as "general impersonation". Break-glass access instead needs:
- a ticket number;
- the customer admin's approval;
- a 60-minute expiry;
- read-only access;
- an audit entry the customer can see.

Threat T8 (insider or support misuse) is the risk being controlled.

## Decision
- **Saqrih staff** are members of the single `platform` organisation, with roles `platform_admin` (verification, support) and `platform_support` (support only). Built-in roles may only be granted in the platform org.
  - Platform routes live under `/orgs/{platform}/platform/…` and `/orgs/{platform}/support-access/…`. They answer 404 in any other workspace.
  - Staff see other organisations only through `SECURITY DEFINER` functions that return registration facts (name, kind, CR number, verification state), never content.
- **Verification.** Withdrawing an agency's verification suspends every delegation to it immediately. Both the RLS checks and `DelegationGuard` require a verified agency.
- **Break-glass grants.**
  1. Staff request access with a ticket reference and a reason.
  2. Nothing is visible until the customer's `support.approve` holder approves; only company admins hold it.
  3. Approval sets a fixed 60-minute expiry.
  4. The customer can revoke at any time, and the requester can end early.
- **How a grant is used.** Exactly like a delegation: `app.delegation_id` = the grant id, `app.org_id` = the customer. So:
  - everything hidden from agencies (members, audit, imports, notifications, email, jobs, delegations, cases) is hidden from support;
  - support sees employees (basic fields) and documents (masked numbers) only;
  - RLS re-checks live that the grant is approved, unexpired, requested by this user, and that the user is still active platform staff.
- **Read-only, enforced twice.**
  - The API opens support reads as `READ ONLY` transactions.
  - Restrictive RLS policies reject every insert, update and delete in a support session on the tables a grant opens.
- **Audit.** Request, approve, deny, revoke and every support read are recorded in the customer's audit log and in the platform's.

## Consequences
- There is no impersonation and no write path for support.
- Anything needing a change goes back to the customer, or to an agency with a delegation.
- Support can't open files or reveal numbers. If a ticket ever needs that, it is a separate, explicit decision.
- **Open:** the plan wants staff on a separate admin app with its own auth realm. Until ADR-004 is decided, staff use the same dev token issuer, and MFA is enforced for `platform_admin` through `mfa_required`.
