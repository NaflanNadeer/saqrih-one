# ADR-018: Employee self-service

Status: Accepted (M8).

## Context
The plan's next phase is employee self-service: a worker sees their own documents and expiry dates, gets reminders, and tells HR when they have renewed something. Workers are the most numerous and least trusted users. A mistake that showed one worker another's record would be a serious privacy breach, so isolation must not rest on the API alone.

## Decision
- **A built-in role, `employee_self` (company workspaces only),** with three permissions:
  - `org.read`: the organisation's name and the worker's own notifications;
  - `self.read`;
  - `self.renewal.submit`.

  It holds none of the company permissions. The general member invite can't hand it out, because it holds permissions no admin has (`role_exceeds_inviter`). HR grants it per employee instead: `POST /orgs/:orgId/employees/:id/self-service {email}`, which needs `employee.write`.
- **The link:** `employee.user_id`, at most one per organisation. Until the identity provider exists (ADR-004), a grant records an invited membership and `employee.self_invite_email`. Linking happens at sign-in. The local demo seeds two linked workers.
- **Isolation in the database (migration 0010).** `app_self_only()` is true when the caller's active membership in the current org has the `employee_self` role. RESTRICTIVE policies then:
  - limit `employee` to their own row, read-only;
  - limit `document` to their own employee's documents, read-only;
  - hide entirely: `attachment`, `import_batch`, `import_row`, `branch`, `department`, `service_case`, `case_event`, `case_quote`, `case_checklist_item`, `document_requirement`.

  RESTRICTIVE policies combine with AND, so they narrow the existing per-organisation policies and never widen them.
- **Renewal reports, not edits.** A worker never changes a document. They file a `renewal_submission` (new expiry date and an optional note):
  - at most one pending report per document;
  - the new date must be after both the current expiry and today.

  HR (`document.write`) accepts or rejects it.
  - **Accept:** the document's expiry is updated, its version goes up, and reminders are re-planned in the same transaction.
  - **Reject:** needs a reason, which the worker sees.
  - **Who sees what:** a worker sees only their own reports (RESTRICTIVE policy on `submitted_by`); support sessions see none.
- **Notifications:** `renewal.submitted` goes to members with `document.write`; `renewal.reviewed` goes to the worker. Both are in-app only (no email yet).
- **Reminders:** the reminder worker now also notifies the employee the document belongs to, if they have an active self-service link.
- **What a worker sees:**
  - their name, staff number, job title and status;
  - each document's type and expiry status;
  - their reports.

  **No document numbers, no files** (attachments are denied at the database).
- **Web:**
  - Self-service members get a reduced menu (My documents, Notifications, Free tools), and their home page is `/my`.
  - HR gets `/renewals` and a self-service section on each employee's page.

## Consequences
- **Two layers protect isolation.** A bug in a self-service query still returns only the caller's data, and the tests check both layers separately: database queries run as the worker, and the API.
- **`app_self_only()` is evaluated in every policy check** on the affected tables. It's a small indexed lookup (membership by org and user). Under load it can be cached per transaction if needed.
- **Real activation waits on ADR-004.** In the demo, workers sign in with the persona picker like everyone else.
- **Later:**
  - uploading a photo of the renewed document (needs attachment handling for submissions and scanning);
  - email or WhatsApp notifications to workers;
  - a mobile-first layout review with real workers.

## Amendment (M8.1): a photo or PDF with the renewal report
- **Migration 0011:** `attachment.renewal_submission_id` links a file to a report, one file per report.
  - A worker uploads it to their own **pending** report: `POST /orgs/:orgId/self/renewals/:id/file` (raw body, PDF/JPEG/PNG, 10 MB).
  - It goes through the same pipeline as every attachment: type taken from the content, encrypted at rest, quarantined until the malware scan is clean.
- **The database policy opens exactly one thing.** `attachment_not_self` (no attachments at all) is replaced by `attachment_self_only`. A self-service member still sees no company attachments, only the files on their own reports, and may add one only to a report that is still pending.
- **HR's side:**
  - HR sees the file's scan state on `/renewals` and opens it through the usual user-bound download link (`document.file.read`).
  - **Accepting is refused while the file is still being scanned (`file_pending`) or failed the scan (`file_not_clean`).** HR can still reject.
- **The document only gains the file on acceptance.** Its attachment list shows a report's file only once the report is accepted. A rejected report's file stays out of the document.
- **Workers can't download files at all** (no `document.file.read`). They see only whether their file was received, is being checked, or failed.

## M8.2 amendment: renewal emails and email preferences (2026-12-03)
- **Renewal reports are emailed.** "Submitted" goes to HR reviewers; "accepted / not accepted" goes to the worker. The request only writes the in-app notification and enqueues a `notification.email` job. The worker, acting as the recipient, writes the email. So a worker's session never writes to the company email outbox.
- **No free text in email.** The email carries the document type, employee name, staff number and outcome only. It never includes the worker's note, HR's reason or a document number (T9). The reader opens the app for details.
- **Per-person preferences** (`notification_preference`, own row only, migration 0012): email on/off for document expiry, case updates and renewal reports. No row means every email is on. In-app notifications cannot be turned off. All three email paths (reminders, case updates, renewals) check the preference.
- **The outbox is hidden from workers.** The RESTRICTIVE policy `email_message_self_only` lets a self-service member see only their own email rows.
- **Out of scope:** Arabic email text (emails are English), digest or quiet hours, WhatsApp or SMS.
