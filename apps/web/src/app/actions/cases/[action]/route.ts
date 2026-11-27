import { formAction, str, uuidOr404 } from "@/lib/actions";
import { ApiError, api, requireWorkspace } from "@/lib/server";

/**
 * Case form actions. Each maps one form to one API call; the API decides whether the caller may do it
 * (handler-only moves, client-only decisions, scopes, delegation state).
 */
export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }): Promise<Response> {
  const { action } = await ctx.params;
  return formAction(req, async (form) => {
    const { base } = await requireWorkspace();
    const caseId = uuidOr404(str(form, "caseId"));
    const path = `${base}/cases/${caseId}`;
    switch (action) {
      case "status": {
        const newExpiresOn = str(form, "newExpiresOn");
        await api(`${path}/status`, {
          method: "POST",
          body: { version: Number(str(form, "version")), status: str(form, "status"), ...(newExpiresOn ? { newExpiresOn } : {}) },
        });
        return;
      }
      case "comment":
        await api(`${path}/comments`, { method: "POST", body: { body: str(form, "body"), visibility: str(form, "internal") === "true" ? "internal" : "shared" } });
        return;
      case "checklist":
        await api(`${path}/checklist/${uuidOr404(str(form, "itemId"))}`, { method: "POST", body: { done: str(form, "done") === "true" } });
        return;
      case "quote":
        await api(`${path}/quotes`, { method: "POST", body: { agencyFee: Number(str(form, "agencyFee")), governmentFee: Number(str(form, "governmentFee")) } });
        return;
      case "decision":
        await api(`${path}/quotes/${uuidOr404(str(form, "quoteId"))}/decision`, { method: "POST", body: { decision: str(form, "decision") } });
        return;
      default:
        throw new ApiError(404, "not_found");
    }
  });
}
