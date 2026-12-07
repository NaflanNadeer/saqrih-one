import { createHash } from "node:crypto";
import { MFA_ROLES, REMINDER_RECIPIENT_PERMISSION } from "@saqrih/types";
import type { PoolClient } from "pg";
import type { Logger } from "pino";
import { AuditService } from "../audit/audit.service";
import type { DbService } from "../db/db.service";
import type { FieldCrypto } from "../platform/crypto";
import type { AccountProvider } from "../platform/accounts";
import { type BlobStore, type EmailProvider, EmailRejected, type MalwareScanner, type ScanVerdict } from "../platform/providers";
import { type ClaimedJob, claimJobs, completeJob, daysBetween, enqueue, failJob, qatarToday, renewJob } from "./queue";

/**
 * The background worker (ADR-005). Everything here is driven by `runOnce(deps, now)`, which tests call
 * directly with a chosen clock; the process in main.ts just calls it in a loop.
 *
 * Every unit of work after the cross-tenant claim runs in a tenant-scoped transaction with the job's
 * org id, under the same RLS as the API (plan: "background jobs keep the org of the job that created them").
 */
export interface WorkerDeps {
  db: DbService;
  crypto: FieldCrypto;
  store: BlobStore;
  scanner: MalwareScanner;
  email: EmailProvider;
  /** Keycloak only. Absent with any other provider (Auth0...): the invitation is then a plain email with a link. */
  accounts?: AccountProvider;
  /** The web app's address, for that link. Absent too (development): invitations are not emailed. */
  webUrl?: string;
  log: Logger;
}

export type JobHandler = (deps: WorkerDeps, job: ClaimedJob, now: Date) => Promise<void>;

/** A failure whose code is safe to store and log (never a value from the data). */
export class JobError extends Error {
  constructor(readonly code: string, /** Retrying cannot help. */ readonly permanent = false) {
    super(code);
  }
}

const SYSTEM = { userId: "" };

// ---------------------------------------------------------------------------
// Job handlers
// ---------------------------------------------------------------------------
const scanAttachment: JobHandler = async (deps, job, now) => {
  const attachmentId = String(job.payload.attachmentId ?? "");
  const org = { ...SYSTEM, orgId: job.org_id };
  const att = await deps.db.run(org, async (c) =>
    (
      await c.query<{ id: string; storage_key: string; sha256: Buffer; scan_status: string }>(
        "select id, storage_key, sha256, scan_status from attachment where org_id = $1 and id = $2",
        [job.org_id, attachmentId],
      )
    ).rows[0],
  );
  if (!att || att.scan_status !== "pending") return; // already handled: idempotent
  let verdict: ScanVerdict;
  try {
    const data = deps.crypto.decrypt(job.org_id, "attachment", await deps.store.get(att.storage_key), att.storage_key);
    if (!createHash("sha256").update(data).digest().equals(att.sha256)) throw new JobError("integrity_mismatch");
    verdict = await deps.scanner.scan(data);
  } catch (e) {
    // Not scanned means not available. After the last attempt the file is marked as failed, so people know to upload it again.
    if (job.attempts >= job.max_attempts) {
      await deps.db.run(org, (c) => c.query("update attachment set scan_status = 'error', scanner = $3, scanned_at = $4 where org_id = $1 and id = $2 and scan_status = 'pending'", [job.org_id, att.id, deps.scanner.name, now]));
    }
    throw e instanceof JobError ? e : new JobError("scan_unavailable");
  }
  await deps.db.run(org, (c) =>
    c.query("update attachment set scan_status = $3, scanner = $4, scanned_at = $5 where org_id = $1 and id = $2 and scan_status = 'pending'", [
      job.org_id,
      att.id,
      verdict,
      deps.scanner.name,
      now,
    ]),
  );
  // Infected files are never served; the encrypted blob is removed as well.
  if (verdict === "infected") await deps.store.delete(att.storage_key);
  await new AuditService(deps.db).record({
    actorUserId: null, orgId: job.org_id, action: "attachment.scan", resourceType: "attachment",
    resourceId: att.id, outcome: verdict === "clean" ? "allowed" : "denied",
  });
};

function emailContent(template: string, d: Record<string, string | number | null>): { subject: string; text: string } {
  let subject: string;
  let text: string;
  if (template === "case_update") {
    // No comment text or amounts in email: the reader opens the case in the app.
    // M17.3: to an agency's client, in the agency's name, with Saqrih One named as the technology provider.
    const agency = d.agencyName ? String(d.agencyName) : null;
    subject = agency ? `Update on ${d.refNo} from ${agency}` : `Update on ${d.refNo}`;
    text = `There is an update (${String(d.event).replace(/_/g, " ")}) on case ${d.refNo}: ${d.title}.\n\nOpen Saqrih One to see the case.`;
    if (agency) text += `\n\n${agency} manages this case using Saqrih One, a technology provider. Neither is a government service.`;
  } else if (template === "renewal_update") {
    // No free text (note, rejection reason) in email: the reader opens the app.
    const doc = String(d.documentType ?? "document");
    if (d.kind === "renewal.reviewed") {
      subject = `Your ${doc} renewal report was ${d.status}`;
      text = `Your renewal report for your ${doc} was ${d.status}.

Open Saqrih One to see the details.`;
    } else {
      const who = d.employeeName ? ` by ${d.employeeName}${d.staffNo ? ` (${d.staffNo})` : ""}` : "";
      subject = `Renewal report to review: ${doc}`;
      text = `A renewal report for a ${doc} was submitted${who}.

Open Saqrih One to review it.`;
    }
  } else {
    const who = d.employeeName ? ` for ${d.employeeName}${d.staffNo ? ` (${d.staffNo})` : ""}` : "";
    const when = Number(d.daysLeft) < 0 ? `expired on ${d.expiresOn}` : Number(d.daysLeft) === 0 ? `expires today (${d.expiresOn})` : `expires on ${d.expiresOn} (in ${d.daysLeft} days)`;
    subject = `${d.typeName} ${Number(d.daysLeft) < 0 ? "expired" : "expiring"}`;
    text = `The ${d.typeName}${who} ${when}.\n\nOpen Saqrih One to see the record.`;
  }
  return { subject, text };
}

const sendEmail: JobHandler = async (deps, job, now) => {
  const emailId = String(job.payload.emailId ?? "");
  // The row stays locked while sending: a second worker waits, then sees it was sent.
  const failed = await deps.db.run({ ...SYSTEM, orgId: job.org_id }, async (c): Promise<JobError | undefined> => {
    const m = (
      await c.query<{ id: string; to_address: string; template: string; data: Record<string, string | number | null>; status: string }>(
        "select id, to_address, template, data, status from email_message where org_id = $1 and id = $2 for update",
        [job.org_id, emailId],
      )
    ).rows[0];
    if (!m || m.status === "captured" || m.status === "accepted") return; // idempotent
    try {
      // Never a document number in an email (threat T9); the reader follows the app link for details.
      const r = await deps.email.send({ id: m.id, to: m.to_address, ...emailContent(m.template, m.data) });
      await c.query("update email_message set status = $3, provider = $4, provider_message_id = $5, sent_at = $6, attempts = attempts + 1, last_error = null where org_id = $1 and id = $2", [
        job.org_id, m.id, r.status, deps.email.name, r.id, now,
      ]);
    } catch (e) {
      const err = emailError(e);
      await c.query("update email_message set status = 'failed', attempts = attempts + 1, last_error = $3 where org_id = $1 and id = $2", [job.org_id, m.id, err.code]);
      return err;
    }
  });
  if (failed) throw failed;
};

const emailError = (e: unknown) => (e instanceof EmailRejected ? new JobError("provider_rejected", true) : new JobError("provider_error"));

/**
 * Notifies the other party of a shared case event. Runs AS the target organisation, so RLS decides what
 * it may see: an agency whose delegation has ended sees nothing and is not notified, and an internal
 * event of the other side is invisible and never notifies.
 */
const notifyCase: JobHandler = async (deps, job) => {
  const caseId = String(job.payload.caseId ?? "");
  const eventId = String(job.payload.eventId ?? "");
  const target = String(job.payload.targetOrgId ?? "");
  await deps.db.run({ ...SYSTEM, orgId: target }, async (c) => {
    const cs = (
      await c.query<{ id: string; ref_no: string; title: string; status: string; org_id: string; agency_org_id: string | null }>(
        "select id, ref_no, title, status, org_id, agency_org_id from service_case where id = $1",
        [caseId],
      )
    ).rows[0];
    if (!cs) return; // no longer visible to the target (e.g. delegation ended): nothing to send
    const parties = [cs.org_id, cs.agency_org_id];
    if (job.org_id === target || !parties.includes(job.org_id) || !parties.includes(target)) throw new JobError("invalid_target");
    const ev = (await c.query<{ id: string; kind: string }>("select id, kind from case_event where id = $1 and case_id = $2", [eventId, caseId])).rows[0];
    if (!ev) return; // not shared with the target
    const permission = ev.kind === "quote_sent" ? "case.approve" : "case.write";
    const recipients = (
      await c.query<{ id: string; email: string }>(
        `select distinct u.id, u.email from membership m join app_user u on u.id = m.user_id
           join role_permission rp on rp.role_id = m.role_id and rp.permission = $2
          where m.org_id = $1 and m.status = 'active'`,
        [target, permission],
      )
    ).rows;
    // M17.3: the client hears from its agency, under the agency's own name when it has set one.
    const agencyName = cs.agency_org_id && target === cs.org_id
      ? ((await c.query<{ display_name: string }>("select display_name from app_agency_brand($1)", [cs.agency_org_id])).rows[0]?.display_name ?? null)
      : null;
    const data = { caseId, refNo: cs.ref_no, title: cs.title, status: cs.status, event: ev.kind, ...(agencyName ? { agencyName } : {}) };
    for (const u of recipients) {
      await c.query("select set_config('app.user_id', $1, true)", [u.id]);
      await c.query(
        `insert into notification (org_id, user_id, kind, case_event_id, data) values ($1, $2, 'case.update', $3, $4)
         on conflict (case_event_id, user_id) do nothing`,
        [target, u.id, eventId, JSON.stringify(data)],
      );
      if (!(await emailWanted(c, target, u.id, "email_case_updates"))) continue;
      const e = await c.query<{ id: string }>(
        `insert into email_message (org_id, user_id, to_address, template, data, case_event_id) values ($1, $2, $3, 'case_update', $4, $5)
         on conflict (case_event_id, user_id) do nothing returning id`,
        [target, u.id, u.email, JSON.stringify(data), eventId],
      );
      const emailId = e.rows[0]?.id;
      if (emailId) await enqueue(c, target, "email.send", { emailId }, `email:${emailId}`);
    }
  });
};

/**
 * M8.2: the email for an in-app renewal notification (report submitted → HR, report decided → the worker).
 * Made here rather than in the request so the worker's own session never writes to the outbox. Acts as the
 * recipient, so RLS shows exactly their notification and their preferences.
 */
const emailNotification: JobHandler = async (deps, job) => {
  const notificationId = String(job.payload.notificationId ?? "");
  const userId = String(job.payload.userId ?? "");
  await deps.db.run({ userId, orgId: job.org_id }, async (c) => {
    const n = (
      await c.query<{ id: string; kind: string; data: Record<string, unknown>; email: string }>(
        `select n.id, n.kind, n.data, u.email from notification n join app_user u on u.id = n.user_id
          where n.org_id = $1 and n.id = $2 and n.user_id = $3`,
        [job.org_id, notificationId, userId],
      )
    ).rows[0];
    if (!n || !n.kind.startsWith("renewal.")) return; // gone, or not an emailed kind
    if (!(await emailWanted(c, job.org_id, userId, "email_renewals"))) return;
    // Only what the template uses: never the worker's note or HR's reason.
    const data = { kind: n.kind, documentType: n.data.documentType ?? null, employeeName: n.data.employeeName ?? null, staffNo: n.data.staffNo ?? null, status: n.data.status ?? null };
    const e = await c.query<{ id: string }>(
      `insert into email_message (org_id, user_id, to_address, template, data, notification_id) values ($1, $2, $3, 'renewal_update', $4, $5)
       on conflict (notification_id) do nothing returning id`,
      [job.org_id, userId, n.email, JSON.stringify(data), n.id],
    );
    const emailId = e.rows[0]?.id;
    if (emailId) await enqueue(c, job.org_id, "email.send", { emailId }, `email:${emailId}`);
  });
};

/** M9.3: an invitation → a sign-in account with an emailed set-up link, or a plain email if they already have one. */
/** M17.4: tells Saqrih staff that a website message arrived. Who and which company only: the text stays in the app. */
const notifyLead: JobHandler = async (deps, job) => {
  const l = await deps.db.run({ ...SYSTEM, orgId: job.org_id }, async (c) =>
    (await c.query<{ kind: string; name: string; company: string | null; employees: number | null; recipients: string[] }>(
      "select * from app_worker_lead($1)", [String(job.payload.leadId ?? "")])).rows[0]);
  if (!l) return; // already followed up
  const what = l.kind === "demo" ? "demo request" : "question";
  const from = l.company ? `${l.name}, ${l.company}${l.employees ? ` (${l.employees} employees)` : ""}` : l.name;
  for (const [i, to] of l.recipients.entries()) {
    await deps.email
      .send({ id: `${job.id}-${i}`, to, subject: `New website ${what}: ${from}`, text: `A new ${what} came in from the website: ${from}.\n\nRead it and reply from Website messages in Saqrih One${deps.webUrl ? ` (${deps.webUrl}/platform/leads)` : ""}.` })
      .catch((e: unknown) => {
        throw emailError(e);
      });
  }
};

const inviteMember: JobHandler = async (deps, job) => {
  if (!deps.accounts && !deps.webUrl) return;
  const m = await deps.db.run({ ...SYSTEM, orgId: job.org_id }, async (c) =>
    (
      await c.query<{ invited_email: string; role_key: string; org_name: string }>(
        `select m.invited_email, r.key as role_key, o.legal_name as org_name
           from membership m join role r on r.id = m.role_id join organisation o on o.id = m.org_id
          where m.org_id = $1 and m.id = $2 and m.user_id is null and m.status = 'invited'`,
        [job.org_id, String(job.payload.membershipId ?? "")],
      )
    ).rows[0],
  );
  if (!m) return; // cancelled, or already accepted
  if (!deps.accounts) {
    // The provider makes the account itself when they first sign in with this (verified) address.
    await deps.email
      .send({
        id: job.id,
        to: m.invited_email,
        subject: m.role_key === "personal_owner" ? "Your Saqrih One account" : "You have been invited to Saqrih One",
        text: `${m.role_key === "personal_owner" ? "Your free personal space on Saqrih One is ready." : `${m.org_name} has invited you to its workspace on Saqrih One.`}\n\nSign in at ${deps.webUrl}/sign-in with this email address (${m.invited_email}). The invitation is only for this address.`,
      })
      .catch((e: unknown) => {
        throw emailError(e);
      });
    return;
  }
  const needsMfa = MFA_ROLES.includes(m.role_key);
  const result = await deps.accounts.invite(m.invited_email, needsMfa).catch(() => {
    throw new JobError("account_provider_error");
  });
  if (result === "has_account") {
    await deps.email
      .send({ id: job.id, to: m.invited_email, subject: "You have been invited to Saqrih One", text: `${m.org_name} has invited you to its workspace on Saqrih One.\n\nSign in with your usual Saqrih One account to join.` })
      .catch((e: unknown) => {
        throw emailError(e);
      });
  }
};

export type EmailCategory = "email_document_expiry" | "email_case_updates" | "email_renewals";

/** No preference row means every email is on. Must run with app.user_id = userId (own-row RLS). */
export async function emailWanted(c: PoolClient, orgId: string, userId: string, category: EmailCategory): Promise<boolean> {
  const r = await c.query<{ on: boolean }>(`select ${category} as on from notification_preference where org_id = $1 and user_id = $2`, [orgId, userId]);
  return r.rows[0]?.on ?? true;
}

export const DEFAULT_HANDLERS: Record<string, JobHandler> = {
  "attachment.scan": scanAttachment,
  "email.send": sendEmail,
  "case.notify": notifyCase,
  "notification.email": emailNotification,
  "member.invite": inviteMember,
  "lead.notify": notifyLead,
};

// ---------------------------------------------------------------------------
// Reminder dispatch: due reminder → in-app notification + queued email for every member who may act
// on documents. Dedupe keys (reminder, user) make a retried or concurrent dispatch a no-op.
// ---------------------------------------------------------------------------
export async function dispatchReminders(deps: WorkerDeps, now: Date, limit = 200): Promise<{ sent: number; cancelled: number }> {
  const claimed = await deps.db.run({ ...SYSTEM, orgId: null }, async (c) =>
    (await c.query<{ id: string; org_id: string }>("select * from app_claim_due_reminders($1, $2)", [now, limit])).rows,
  );
  const today = qatarToday(now);
  let sent = 0;
  let cancelled = 0;
  for (const r of claimed) {
    const outcome = await deps.db.run({ ...SYSTEM, orgId: r.org_id }, async (c) => {
      const row = (
        await c.query<{ expires_on: string; doc_expires: string | null; archived_at: Date | null; document_id: string; type_code: string; type_name: string; full_name: string | null; staff_no: string | null }>(
          `select r.expires_on, d.expires_on as doc_expires, d.archived_at, d.id as document_id, t.code as type_code, t.name as type_name,
                  e.full_name, e.staff_no
             from reminder r
             join document d on d.id = r.document_id and d.org_id = r.org_id
             join document_type t on t.id = d.type_id
             left join employee e on e.id = d.employee_id and e.org_id = d.org_id
            where r.org_id = $1 and r.id = $2 and r.status = 'processing'
            for update of r`,
          [r.org_id, r.id],
        )
      ).rows[0];
      if (!row) return "gone";
      // The document changed after planning (normally re-planning already cancelled this row).
      if (row.archived_at || row.doc_expires !== row.expires_on) {
        await c.query("update reminder set status = 'cancelled', cancelled_at = $3, cancel_reason = 'document_changed' where org_id = $1 and id = $2", [r.org_id, r.id, now]);
        return "cancelled";
      }
      const recipients = (
        await c.query<{ id: string; email: string }>(
          // HR (members who may change documents) and, since M8, the employee the document belongs to when
          // they use self-service (an active membership linked to their employee record).
          `select u.id, u.email
             from membership m
             join app_user u on u.id = m.user_id
             join role_permission rp on rp.role_id = m.role_id and rp.permission = $2
            where m.org_id = $1 and m.status = 'active'
           union
           select u.id, u.email
             from document d
             join employee e on e.id = d.employee_id and e.org_id = d.org_id
             join app_user u on u.id = e.user_id
             join membership m on m.user_id = u.id and m.org_id = d.org_id and m.status = 'active'
            where d.org_id = $1 and d.id = $3`,
          [r.org_id, REMINDER_RECIPIENT_PERMISSION, row.document_id],
        )
      ).rows;
      const data = {
        documentId: row.document_id,
        typeCode: row.type_code,
        typeName: row.type_name,
        employeeName: row.full_name,
        staffNo: row.staff_no,
        expiresOn: row.expires_on,
        daysLeft: daysBetween(today, row.expires_on),
      };
      for (const u of recipients) {
        // INSERT … ON CONFLICT is also checked against the SELECT policy, which limits notifications to
        // their own user. Acting as the recipient for their row keeps that policy intact for the worker.
        await c.query("select set_config('app.user_id', $1, true)", [u.id]);
        await c.query(
          `insert into notification (org_id, user_id, kind, reminder_id, document_id, data) values ($1, $2, 'document.expiry', $3, $4, $5)
           on conflict (reminder_id, user_id) do nothing`,
          [r.org_id, u.id, r.id, row.document_id, JSON.stringify(data)],
        );
        if (!(await emailWanted(c, r.org_id, u.id, "email_document_expiry"))) continue;
        const e = await c.query<{ id: string }>(
          `insert into email_message (org_id, user_id, to_address, template, data, reminder_id) values ($1, $2, $3, 'document_expiry', $4, $5)
           on conflict (reminder_id, user_id) do nothing returning id`,
          [r.org_id, u.id, u.email, JSON.stringify(data), r.id],
        );
        const emailId = e.rows[0]?.id;
        if (emailId) await enqueue(c, r.org_id, "email.send", { emailId }, `email:${emailId}`);
      }
      await c.query("update reminder set status = $3, sent_at = $4, recipient_count = $5 where org_id = $1 and id = $2", [
        r.org_id, r.id, recipients.length ? "sent" : "no_recipients", now, recipients.length,
      ]);
      return "sent";
    });
    if (outcome === "sent") sent += 1;
    if (outcome === "cancelled") cancelled += 1;
  }
  return { sent, cancelled };
}

// ---------------------------------------------------------------------------
// Jobs and retention
// ---------------------------------------------------------------------------
export async function runJobs(deps: WorkerDeps, now: Date, handlers: Record<string, JobHandler> = DEFAULT_HANDLERS, limit = 50) {
  const jobs = await claimJobs(deps.db, now, limit);
  const result = { done: 0, retry: 0, dead: 0 };
  const started = Date.now();
  for (const job of jobs) {
    const handler = handlers[job.kind];
    if (!(await renewJob(deps.db, job, new Date(now.getTime() + Date.now() - started)))) continue;
    try {
      if (!handler) throw new JobError("unknown_kind");
      await handler(deps, job, now);
      await completeJob(deps.db, job, now);
      result.done += 1;
    } catch (e) {
      const code = e instanceof JobError ? e.code : "unhandled_error";
      const r = await failJob(deps.db, job, now, code, e instanceof JobError && e.permanent);
      result[r] += 1;
      // Ids and codes only: never payload values.
      deps.log.warn({ jobId: job.id, kind: job.kind, attempts: job.attempts, outcome: r, code }, "job failed");
    }
  }
  return result;
}

export const IMPORT_RETENTION_DAYS = 7;

export async function purgeStaleImports(deps: WorkerDeps, now: Date): Promise<number> {
  const before = new Date(now.getTime() - IMPORT_RETENTION_DAYS * 86_400_000);
  return deps.db.run({ ...SYSTEM, orgId: null }, async (c) => (await c.query<{ n: number }>("select app_purge_stale_import_cells($1) as n", [before])).rows[0]?.n ?? 0);
}

/** One pass: due reminders first (they create email jobs), then jobs, then retention. */
export async function runOnce(deps: WorkerDeps, now: Date = new Date(), handlers?: Record<string, JobHandler>) {
  const reminders = await dispatchReminders(deps, now);
  const jobs = await runJobs(deps, now, handlers);
  const purgedImportRows = await purgeStaleImports(deps, now);
  // Subscriptions: renew, lapse after the grace period, and remind a week ahead (M15.1). Idempotent.
  const billing = await deps.db.run({ ...SYSTEM, orgId: null }, async (c) => (await c.query<{ n: number }>("select app_billing_tick($1) as n", [qatarToday(now)])).rows[0]?.n ?? 0);
  // Personal sign-ups nobody finished, after 14 days (M16.1).
  await deps.db.run({ ...SYSTEM, orgId: null }, (c) => c.query("select app_personal_cleanup()"));
  return { reminders, jobs, purgedImportRows, billing };
}
