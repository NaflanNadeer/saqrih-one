import { employeeBody } from "@/lib/employee-body";
import { formAction, str, uuidOr404 } from "@/lib/actions";
import { ApiError, api, apiUpload, requireWorkspace } from "@/lib/server";

type Handler = (form: FormData, base: string) => Promise<void | { to: string }>;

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

/**
 * Every non-case form action, as an explicit table: one form → one API call. Not a generic proxy; an
 * unknown group/action is a 404. The API still decides whether the caller may do it.
 */
const ACTIONS: Record<string, Record<string, Handler>> = {
  notifications: {
    read: async (f, base) => void (await api(`${base}/notifications/${uuidOr404(str(f, "id"))}/read`, { method: "POST" })),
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
  },
  platform: {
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
