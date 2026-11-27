import { formAction, str, uuidOr404 } from "@/lib/actions";
import { ApiError, api, requireWorkspace } from "@/lib/server";

type Handler = (form: FormData, base: string) => Promise<void>;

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
    await handler(form, base);
  });
}
