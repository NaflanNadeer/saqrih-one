import { employeeBody } from "@/lib/employee-body";
import { formAction, str, uuidOr404 } from "@/lib/actions";
import { ApiError, api, apiUpload, requireWorkspace } from "@/lib/server";

type Handler = (form: FormData, base: string) => Promise<void | { to: string; error?: string }>;

const IMPORT_MAX = 5 * 1024 * 1024;
const ATTACH_MAX = 10 * 1024 * 1024;
const ATTACH_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function fileOf(form: FormData, max: number): File {
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new ApiError(400, "no_file");
  if (f.size > max) throw new ApiError(413, "payload_too_large");
  return f;
}

/** A date field: empty → null (cleared). */
const dateOrNull = (f: FormData, k: string) => (str(f, k) === "" ? null : str(f, k));

/** Number fields. An empty one is 0; anything else unreadable is refused by the API. */
const amounts = (f: FormData, keys: string[]) => Object.fromEntries(keys.map((k) => [k, Number(str(f, k))]));

/**
 * Every non-case form action, as an explicit table: one form → one API call. Not a generic proxy; an
 * unknown group/action is a 404. The API still decides whether the caller may do it.
 */
/** An optional file field: undefined when nothing was chosen. */
function optionalFile(f: FormData): File | undefined {
  const file = f.get("file");
  return file instanceof File && file.size > 0 ? fileOf(f, ATTACH_MAX) : undefined;
}
const sendFile = (path: string, file: File) => apiUpload(path, file, ATTACH_TYPES.has(file.type) ? file.type : "application/pdf");
/** A comment, a file, or both, on an employee request. */
async function requestReply(f: FormData, path: string): Promise<void> {
  const file = optionalFile(f);
  const text = str(f, "text");
  if (!file && !text) throw new ApiError(400, "invalid_body");
  if (file) await sendFile(`${path}/files`, file); // first: if it is refused, no comment says "attached"
  if (text) await api(`${path}/comments`, { method: "POST", body: { text } });
}

const leaveBody = (f: FormData) => ({ type: str(f, "type"), startsOn: str(f, "startsOn"), endsOn: str(f, "endsOn"), ...(str(f, "note") ? { note: str(f, "note") } : {}) });

/** A content item's fields (M17.4). */
const contentBody = (f: FormData, version: number) => ({
  kind: str(f, "kind"), slug: str(f, "slug"), lang: str(f, "lang"), title: str(f, "title"),
  summary: str(f, "summary"), body: String(f.get("body") ?? ""), sources: String(f.get("sources") ?? ""), version,
});

const ACTIONS: Record<string, Record<string, Handler>> = {
  self: {
    clockIn: async (_f, base) => void (await api(`${base}/self/attendance/clock-in`, { method: "POST" })),
    clockOut: async (_f, base) => void (await api(`${base}/self/attendance/clock-out`, { method: "POST" })),
    request: async (f, base) => {
      const file = optionalFile(f);
      const r = await api<{ id: string }>(`${base}/self/requests`, { method: "POST", body: { type: str(f, "type"), text: str(f, "text"), urgent: f.get("urgent") === "true" } });
      const to = `/my/requests/${r.id}`;
      try {
        if (file) await sendFile(`${base}/self/requests/${r.id}/files`, file);
      } catch (e) {
        // The request stands; its page offers the file field again.
        if (e instanceof ApiError) return { to, error: e.code };
        throw e;
      }
      return { to };
    },
    requestReply: (f, base) => requestReply(f, `${base}/self/requests/${uuidOr404(str(f, "id"))}`),
    requestWithdraw: async (f, base) => void (await api(`${base}/self/requests/${uuidOr404(str(f, "id"))}/withdraw`, { method: "POST" })),
    leave: async (f, base) => void (await api(`${base}/self/leave`, { method: "POST", body: leaveBody(f) })),
    leaveCancel: async (f, base) => void (await api(`${base}/self/leave/${uuidOr404(str(f, "id"))}/cancel`, { method: "POST" })),
    renew: async (f, base) => {
      const note = str(f, "note");
      const file = f.get("file");
      const hasFile = file instanceof File && file.size > 0;
      if (hasFile && file.size > ATTACH_MAX) throw new ApiError(413, "payload_too_large");
      const s = await api<{ id: string }>(`${base}/self/documents/${uuidOr404(str(f, "documentId"))}/renewals`, {
        method: "POST",
        body: { newExpiresOn: str(f, "newExpiresOn"), ...(note ? { note } : {}) },
      });
      // The report stands even if the file then fails; the page offers "Add a photo or PDF" again.
      if (hasFile) await apiUpload(`${base}/self/renewals/${s.id}/file`, file, ATTACH_TYPES.has(file.type) ? file.type : "application/pdf");
    },
    attach: async (f, base) => {
      const file = fileOf(f, ATTACH_MAX);
      await apiUpload(`${base}/self/renewals/${uuidOr404(str(f, "id"))}/file`, file, ATTACH_TYPES.has(file.type) ? file.type : "application/pdf");
    },
  },
  renewals: {
    accept: async (f, base) => void (await api(`${base}/renewal-submissions/${uuidOr404(str(f, "id"))}/accept`, { method: "POST" })),
    reject: async (f, base) => void (await api(`${base}/renewal-submissions/${uuidOr404(str(f, "id"))}/reject`, { method: "POST", body: { reason: str(f, "reason") } })),
  },
  notifications: {
    read: async (f, base) => void (await api(`${base}/notifications/${uuidOr404(str(f, "id"))}/read`, { method: "POST" })),
    // M8.2: unchecked boxes are absent from the form, so absent means "off".
    preferences: async (f, base) =>
      void (await api(`${base}/notifications/preferences`, {
        method: "PUT",
        body: { emailDocumentExpiry: f.get("emailDocumentExpiry") === "true", emailCaseUpdates: f.get("emailCaseUpdates") === "true", emailRenewals: f.get("emailRenewals") === "true" },
      })),
  },
  delegations: {
    grant: async (f, base) =>
      void (await api(`${base}/delegations`, { method: "POST", body: { agencyOrgId: str(f, "agencyOrgId"), scopes: f.getAll("scope").map(String) } })),
    revoke: async (f, base) => void (await api(`${base}/delegations/${uuidOr404(str(f, "id"))}/revoke`, { method: "POST" })),
  },
  support: {
    decide: async (f, base) => {
      const decision = str(f, "decision");
      if (!["approve", "deny", "revoke"].includes(decision)) throw new ApiError(400, "invalid_body");
      await api(`${base}/support-requests/${uuidOr404(str(f, "id"))}/${decision}`, { method: "POST" });
    },
    request: async (f, base) =>
      void (await api(`${base}/support-access`, { method: "POST", body: { targetOrgId: str(f, "targetOrgId"), ticketRef: str(f, "ticketRef"), reason: str(f, "reason") } })),
    end: async (f, base) => void (await api(`${base}/support-access/${uuidOr404(str(f, "id"))}/end`, { method: "POST" })),
  },
  requirements: {
    add: async (f, base) => void (await api(`${base}/document-requirements`, { method: "POST", body: { typeId: str(f, "typeId") } })),
    toggle: async (f, base) =>
      void (await api(`${base}/document-requirements/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { active: str(f, "active") === "true" } })),
  },
  employees: {
    create: async (f, base) => {
      const e = await api<{ id: string }>(`${base}/employees`, { method: "POST", body: employeeBody(f, true) });
      return { to: `/employees/${e.id}` };
    },
    update: async (f, base) =>
      void (await api(`${base}/employees/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { version: Number(str(f, "version")), ...employeeBody(f, false) } })),
    selfService: async (f, base) =>
      void (await api(`${base}/employees/${uuidOr404(str(f, "id"))}/self-service`, { method: "POST", body: { email: str(f, "email") } })),
    linkCode: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "id"))}/link-code`, { method: "POST" })),
    linkCodeCancel: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "id"))}/link-code`, { method: "DELETE" })),
  },
  documents: {
    create: async (f, base) => {
      const body: Record<string, unknown> = { typeId: str(f, "typeId") };
      if (str(f, "employeeId")) body.employeeId = str(f, "employeeId");
      for (const k of ["number", "issuedOn", "expiresOn", "issuingAuthority"]) if (str(f, k)) body[k] = str(f, k);
      const d = await api<{ id: string }>(`${base}/documents`, { method: "POST", body });
      return { to: `/documents/${d.id}` };
    },
    update: async (f, base) =>
      void (await api(`${base}/documents/${uuidOr404(str(f, "id"))}`, {
        method: "PATCH",
        body: { version: Number(str(f, "version")), issuedOn: dateOrNull(f, "issuedOn"), expiresOn: dateOrNull(f, "expiresOn"), issuingAuthority: str(f, "issuingAuthority") || null },
      })),
    archive: async (f, base) =>
      void (await api(`${base}/documents/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { version: Number(str(f, "version")), archived: true } })),
    attach: async (f, base) => {
      const file = fileOf(f, ATTACH_MAX);
      // The API decides the real type from the content; this only picks an accepted upload media type.
      const type = ATTACH_TYPES.has(file.type) ? file.type : "application/pdf";
      await apiUpload(`${base}/documents/${uuidOr404(str(f, "id"))}/attachments`, file, type);
    },
  },
  imports: {
    upload: async (f, base) => {
      const file = fileOf(f, IMPORT_MAX);
      const type = /\.xlsx$/i.test(file.name) ? XLSX : "text/csv";
      const b = await apiUpload<{ id: string }>(`${base}/employee-imports`, file, type);
      return { to: `/imports/${b.id}` };
    },
    preview: async (f, base) => {
      const columns: Record<string, number> = {};
      for (const [k, v] of f.entries()) {
        const m = /^col_([a-zA-Z]+)$/.exec(k);
        if (m && typeof v === "string" && v !== "") columns[m[1]!] = Number(v);
      }
      const dateFormat = str(f, "dateFormat");
      await api(`${base}/employee-imports/${uuidOr404(str(f, "id"))}/preview`, {
        method: "POST",
        body: { columns, onExisting: str(f, "onExisting") === "update" ? "update" : "skip", ...(dateFormat ? { dateFormat } : {}) },
      });
    },
    commit: async (f, base) => {
      if (str(f, "confirm") !== "true") throw new ApiError(400, "confirm_required");
      await api(`${base}/employee-imports/${uuidOr404(str(f, "id"))}/commit`, {
        method: "POST",
        body: { confirm: true, expected: { create: Number(str(f, "create")), update: Number(str(f, "update")) }, allowErrors: str(f, "allowErrors") === "true" },
      });
    },
    rollback: async (f, base) => void (await api(`${base}/employee-imports/${uuidOr404(str(f, "id"))}/rollback`, { method: "POST", body: { confirm: true } })),
  },
  members: {
    invite: async (f, base) => void (await api(`${base}/members`, { method: "POST", body: { email: str(f, "email"), roleKey: str(f, "roleKey") } })),
    resend: async (f, base) => void (await api(`${base}/members/${uuidOr404(str(f, "id"))}/resend`, { method: "POST" })),
    role: async (f, base) => void (await api(`${base}/members/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { roleKey: str(f, "roleKey") } })),
    suspend: async (f, base) => void (await api(`${base}/members/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { status: "suspended" } })),
    restore: async (f, base) => void (await api(`${base}/members/${uuidOr404(str(f, "id"))}`, { method: "PATCH", body: { status: "active" } })),
    cancel: async (f, base) => void (await api(`${base}/members/${uuidOr404(str(f, "id"))}`, { method: "DELETE" })),
  },
  requests: {
    reply: (f, base) => requestReply(f, `${base}/staff-requests/${uuidOr404(str(f, "id"))}`),
    letter: async (f, base) => void (await api(`${base}/staff-requests/${uuidOr404(str(f, "id"))}/letter`, { method: "POST" })),
    status: async (f, base) =>
      void (await api(`${base}/staff-requests/${uuidOr404(str(f, "id"))}/status`, {
        method: "POST",
        body: { status: str(f, "status"), ...(str(f, "dueOn") ? { dueOn: str(f, "dueOn") } : {}), ...(str(f, "text") ? { text: str(f, "text") } : {}) },
      })),
  },
  billing: {
    start: async (f, base) => void (await api(`${base}/billing/start`, { method: "POST", body: { plan: str(f, "plan"), cycle: str(f, "cycle") } })),
    change: async (f, base) => void (await api(`${base}/billing/change`, { method: "POST", body: { plan: str(f, "plan"), cycle: str(f, "cycle") } })),
    cancel: async (_f, base) => void (await api(`${base}/billing/cancel`, { method: "POST" })),
    resume: async (_f, base) => void (await api(`${base}/billing/resume`, { method: "POST" })),
    discount: async (f, base) => void (await api(`${base}/billing/discount`, { method: "POST", body: { code: str(f, "code") } })),
  },
  platformBilling: {
    feature: async (f, base) =>
      void (await api(`${base}/platform/billing/features`, {
        method: "POST",
        body: { feature: str(f, "feature"), enabled: str(f, "enabled") === "" ? null : str(f, "enabled") === "true", ...(str(f, "orgId") ? { orgId: uuidOr404(str(f, "orgId")) } : {}) },
      })),
    paid: async (f, base) => void (await api(`${base}/platform/billing/invoices/${uuidOr404(str(f, "id"))}/paid`, { method: "POST", body: { reference: str(f, "reference") } })),
    discount: async (f, base) =>
      void (await api(`${base}/platform/billing/discounts`, {
        method: "POST",
        body: { code: str(f, "code"), percent: Number(str(f, "percent")), validUntil: str(f, "validUntil"), maxUses: Number(str(f, "maxUses")) },
      })),
  },
  attendance: {
    add: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "employeeId"))}/attendance`, { method: "POST", body: attendanceBody(f) })),
    correct: async (f, base) => void (await api(`${base}/attendance/${uuidOr404(str(f, "id"))}/correct`, { method: "POST", body: attendanceBody(f) })),
    approve: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "employeeId"))}/attendance/approve`, { method: "POST", body: { month: str(f, "month") } })),
    reopen: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "employeeId"))}/attendance/reopen`, { method: "POST", body: { month: str(f, "month") } })),
  },
  announcements: {
    publish: async (f, base) => void (await api(`${base}/announcements`, { method: "POST", body: { title: str(f, "title"), body: str(f, "body"), needsAck: str(f, "needsAck") === "true" } })),
    read: async (f, base) => void (await api(`${base}/announcements/${uuidOr404(str(f, "id"))}/read`, { method: "POST" })),
    withdraw: async (f, base) => void (await api(`${base}/announcements/${uuidOr404(str(f, "id"))}/withdraw`, { method: "POST" })),
  },
  leave: {
    decide: async (f, base) =>
      void (await api(`${base}/leave/${uuidOr404(str(f, "id"))}/decide`, { method: "POST", body: { status: str(f, "status"), ...(str(f, "reason") ? { reason: str(f, "reason") } : {}) } })),
    add: async (f, base) => void (await api(`${base}/employees/${uuidOr404(str(f, "employeeId"))}/leave`, { method: "POST", body: leaveBody(f) })),
    balance: async (f, base) =>
      void (await api(`${base}/employees/${uuidOr404(str(f, "employeeId"))}/leave-balance`, {
        method: "PUT",
        body: { days: Number(str(f, "days")), asOf: str(f, "asOf"), contractDays: str(f, "contractDays") ? Number(str(f, "contractDays")) : null },
      })),
  },
  payroll: {
    employer: async (f, base) =>
      void (await api(`${base}/payroll-employer`, {
        method: "PUT",
        body: { employerEid: str(f, "employerEid"), payerEid: str(f, "payerEid"), payerBank: str(f, "payerBank"), ...(str(f, "payerIban") ? { payerIban: str(f, "payerIban") } : {}) },
      })),
    pay: async (f, base) =>
      void (await api(`${base}/employees/${uuidOr404(str(f, "id"))}/pay`, {
        method: "PUT",
        body: { ...amounts(f, ["basic", "housing", "food", "transport"]), bank: str(f, "bank"), ...(str(f, "account") ? { account: str(f, "account") } : {}) },
      })),
    create: async (f, base) => {
      const p = await api<{ id: string }>(`${base}/payrolls`, { method: "POST", body: { month: str(f, "month") } });
      return { to: `/payroll/${p.id}` };
    },
    line: async (f, base) =>
      void (await api(`${base}/payrolls/${uuidOr404(str(f, "id"))}/lines/${uuidOr404(str(f, "employeeId"))}`, {
        method: "PATCH",
        body: {
          included: f.get("included") === "true",
          ...amounts(f, ["days", "basic", "housing", "food", "transport", "overtime", "overtimeHours", "otherIncome", "deductions"]),
          deductionCode: str(f, "deductionCode") || null,
          paymentType: str(f, "paymentType") || null,
          notes: str(f, "notes") || null,
        },
      })),
    approve: async (f, base) => void (await api(`${base}/payrolls/${uuidOr404(str(f, "id"))}/approve`, { method: "POST", body: { fingerprint: str(f, "fingerprint") } })),
    salaries: async (f, base) => {
      const file = fileOf(f, IMPORT_MAX);
      const r = await apiUpload<{ errors: { row: number; code: string }[]; saved: number }>(`${base}/salaries`, file, /\.xlsx$/i.test(file.name) ? XLSX : "text/csv");
      if (r.errors.length) return { to: `/payroll?rows=${r.errors.map((e) => `${e.row}.${e.code}`).join("-")}`, error: "salary_rows" };
      return { to: `/payroll?salaries=${r.saved}` };
    },
    publish: async (f, base) => void (await api(`${base}/payrolls/${uuidOr404(str(f, "id"))}/publish`, { method: "POST" })),
    reopen: async (f, base) => void (await api(`${base}/payrolls/${uuidOr404(str(f, "id"))}/reopen`, { method: "POST" })),
  },
  // M16.1: the people of a personal space.
  content: {
    create: async (f, base) => {
      const r = await api<{ id: string }>(`${base}/platform/content`, { method: "POST", body: contentBody(f, 0) });
      return { to: `/platform/content/${r.id}` };
    },
    save: async (f, base) => void (await api(`${base}/platform/content/${uuidOr404(str(f, "id"))}`, { method: "PUT", body: contentBody(f, Number(str(f, "version"))) })),
    move: async (f, base) => void (await api(`${base}/platform/content/${uuidOr404(str(f, "id"))}/move`, { method: "POST", body: { action: str(f, "action") } })),
  },
  brand: {
    save: async (f, base) => void (await api(`${base}/brand`, { method: "PUT", body: { displayName: str(f, "displayName"), color: str(f, "color") } })),
    logo: async (f, base) => {
      const file = f.get("file");
      if (!(file instanceof File) || file.size === 0) throw new ApiError(400, "no_file");
      if (file.size > 100 * 1024) throw new ApiError(413, "payload_too_large");
      await apiUpload(`${base}/brand/logo`, file, file.type === "image/jpeg" ? "image/jpeg" : "image/png");
    },
    removeLogo: async (_f, base) => void (await api(`${base}/brand/logo`, { method: "DELETE" })),
  },
  link: {
    end: async (f) => void (await api(`/me/employer-links/${uuidOr404(str(f, "orgId"))}`, { method: "DELETE" })),
  },
  history: {
    remove: async (f) => void (await api(`/me/employment-records/${uuidOr404(str(f, "id"))}`, { method: "DELETE" })),
  },
  family: {
    add: async (f, base) =>
      void (await api(`${base}/family`, {
        method: "POST",
        body: { fullName: str(f, "fullName"), relationship: str(f, "relationship"), ...(str(f, "nationality") ? { nationality: str(f, "nationality") } : {}) },
      })),
    remove: async (f, base) => void (await api(`${base}/family/${uuidOr404(str(f, "id"))}`, { method: "DELETE" })),
  },
  platform: {
    referral: async (f, base) =>
      void (await api(`${base}/platform/referrals/${uuidOr404(str(f, "id"))}`, { method: "POST", body: { status: str(f, "status") } })),
    leadHandled: async (f, base) => void (await api(`${base}/platform/leads/${uuidOr404(str(f, "id"))}/handled`, { method: "POST" })),
    create: async (f, base) =>
      void (await api(`${base}/platform/orgs`, {
        method: "POST",
        body: { kind: str(f, "kind"), legalName: str(f, "legalName"), crNo: str(f, "crNo"), adminEmail: str(f, "adminEmail"), ...(str(f, "refCode") ? { refCode: str(f, "refCode") } : {}) },
      })),
    inviteAdmin: async (f, base) =>
      void (await api(`${base}/platform/orgs/${uuidOr404(str(f, "id"))}/invite-admin`, { method: "POST", body: { adminEmail: str(f, "adminEmail") } })),
    verify: async (f, base) =>
      void (await api(`${base}/platform/orgs/${uuidOr404(str(f, "id"))}/verify`, { method: "POST", body: { verified: str(f, "verified") === "true" } })),
  },
};

export async function POST(req: Request, ctx: { params: Promise<{ group: string; action: string }> }): Promise<Response> {
  const { group, action } = await ctx.params;
  const handler = Object.hasOwn(ACTIONS, group) && Object.hasOwn(ACTIONS[group]!, action) ? ACTIONS[group]![action] : undefined;
  if (!handler) return new Response("Not found", { status: 404 });
  return formAction(req, async (form) => {
    const { base } = await requireWorkspace();
    return handler(form, base);
  });
}

/** datetime-local inputs are Qatar time. */
function attendanceBody(f: FormData) {
  const at = (k: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(str(f, k)) ? `${str(f, k)}:00+03:00` : str(f, k));
  return { startsAt: at("startsAt"), endsAt: at("endsAt"), reason: str(f, "reason") };
}
