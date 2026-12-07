// Form-post handling for route handlers. Every change in the app is a plain HTML form POST to a route
// handler, which calls the API server-side and redirects back (303). Works without JavaScript.
import { ApiError, SESSION_COOKIE, config } from "./server";

/** Only same-site relative paths may be redirect targets (no open redirect). */
export function safeBack(value: FormDataEntryValue | null, fallback = "/home"): string {
  const v = typeof value === "string" ? value : "";
  return /^\/(?!\/)[A-Za-z0-9/_\-?=&.%]*$/.test(v) ? v : fallback;
}

function withParam(path: string, key: string, value: string): string {
  const [p, q = ""] = path.split("?");
  const params = new URLSearchParams(q);
  params.delete("flash");
  params.delete("error");
  params.set(key, value);
  return `${p}?${params.toString()}`;
}

export function seeOther(location: string, setCookies: string[] = []): Response {
  const headers = new Headers({ Location: location });
  for (const c of setCookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

/**
 * CSRF defence in depth: the session cookie is SameSite=Lax (not sent on cross-site POSTs), and every
 * form handler also requires an Origin header naming this host.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Runs a form action: origin check → handler → redirect back with ?flash= or ?error=. A handler may
 * return { to } to land on another same-site page (e.g. the record it just created).
 */
export async function formAction(req: Request, handler: (form: FormData) => Promise<string | { to: string; error?: string } | void>): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const back = safeBack(form.get("back"));
  try {
    const result = await handler(form);
    if (result && typeof result === "object") return seeOther(withParam(safeBack(result.to, back), result.error ? "error" : "flash", result.error ?? "saved"));
    return seeOther(withParam(back, "flash", result ?? "saved"));
  } catch (e) {
    if (e instanceof ApiError) return seeOther(withParam(back, "error", e.code));
    throw e;
  }
}

/** The session cookie: httpOnly (no script access), SameSite=Lax, Secure outside local development. */
export function sessionCookie(token: string | null, maxAgeSeconds = 900): string {
  const parts = [
    `${SESSION_COOKIE}=${token ?? ""}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${token ? maxAgeSeconds : 0}`,
  ];
  if (config.secureCookies) parts.push("Secure");
  return parts.join("; ");
}

export const str = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === "string" ? v.trim() : "";
};

/** Path segment ids must look like UUIDs before they are put into an API path. */
export function uuidOr404(v: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new ApiError(404, "not_found");
  return v;
}

/** M17.6: the slug of the newest product update the person dismissed. */
export const UPDATE_SEEN_COOKIE = "saqrih_update_seen";
