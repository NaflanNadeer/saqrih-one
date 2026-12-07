import { sameOrigin, seeOther, str } from "@/lib/actions";
import { config } from "@/lib/server";
import { refFrom } from "@/lib/site-url";

/** The public contact form → POST /public/contact. No session; the API limits how often anyone can send. */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const f = await req.formData();
  const employees = str(f, "employees");
  const body = {
    kind: str(f, "kind") === "contact" ? "contact" : "demo",
    name: str(f, "name"),
    email: str(f, "email"),
    lang: str(f, "lang") === "ar" ? "ar" : "en",
    ...(str(f, "company") ? { company: str(f, "company") } : {}),
    ...(employees ? { employees: Number(employees) } : {}),
    ...(str(f, "message") ? { message: str(f, "message") } : {}),
    ...(refFrom(req) ? { ref: refFrom(req) } : {}),
  };
  const r = await fetch(`${config.apiUrl}/public/contact`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" }).catch(() => null);
  if (!r) return seeOther("/contact?error=provider_unavailable");
  if (r.ok) return seeOther("/contact?sent=1");
  const code = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "invalid_body";
  return seeOther(`/contact?error=${code}`);
}
