import { formAction, str } from "@/lib/actions";
import { ApiError, config } from "@/lib/server";

/** The public sign-up form. Nobody is signed in yet, so this calls the API without a session. */
export async function POST(req: Request): Promise<Response> {
  return formAction(req, async (form) => {
    const res = await fetch(`${config.apiUrl}/signup/personal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: str(form, "name"), email: str(form, "email") }),
      cache: "no-store",
    }).catch(() => {
      throw new ApiError(503, "provider_unavailable");
    });
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "error");
    return "sent";
  });
}
