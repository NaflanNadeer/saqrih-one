// Server-only helpers: configuration, the session cookie and the API client. Never import from a
// client component; the bearer token must never reach browser JavaScript.
import { readFileSync } from "node:fs";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

export const SESSION_COOKIE = "saqrih_session";
export const LANG_COOKIE = "saqrih_lang";

const production = process.env.NODE_ENV === "production";
/**
 * Local demo (ADR-016): the production build on this machine with synthetic data and the persona
 * sign-in. Only the exact value "local" turns it on; it changes nothing else about the build.
 */
const demo = process.env.WEB_DEMO === "local";

export const config = {
  /**
   * The API's base URL. On Vercel it is the service binding (vercel.json), injected at runtime only, so it is read
   * on every call rather than once at build time. No trailing slash: callers append paths starting with "/".
   */
  get apiUrl() {
    return (process.env.API_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
  },
  demo,
  /** Development sign-in (persona picker). Refused in a production build unless this is the local demo. */
  devAuth: process.env.WEB_DEV_AUTH === "true" && (!production || demo),
  devPersonasFile: process.env.DEV_PERSONAS_FILE ?? "",
  /**
   * Free tools whose rules are drafts not yet checked against the official text (M7, M7.1) are OFF unless this is exactly
   * "preview", and even then every result carries a "draft, not legal advice" notice. Released rules
   * (general, or counsel-approved) need no flag.
   */
  draftToolsPreview: process.env.FREE_TOOLS_DRAFTS === "preview",
  // The demo is served over plain http on loopback, where a Secure cookie would not be kept by every browser.
  secureCookies: (production && !demo) || process.env.WEB_SECURE_COOKIES === "true",
};
if (production && process.env.WEB_DEV_AUTH === "true" && !demo) {
  throw new Error("WEB_DEV_AUTH must not be enabled in production (only in the local demo, WEB_DEMO=local)");
}
if (demo && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(process.env.API_URL ?? "http://127.0.0.1:3000")) {
  throw new Error("WEB_DEMO=local needs an API on this machine (API_URL on 127.0.0.1 or localhost)");
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

/**
 * Persona sign-in is offered only to a request addressed to this machine by a loopback name. The
 * servers bind to 127.0.0.1, and checking Host as well defeats DNS rebinding: a page on another site
 * that re-points its own name at 127.0.0.1 still sends its own name as Host.
 */
export function devSignInAllowed(host: string | null): boolean {
  return config.devAuth && host !== null && LOOPBACK_HOST.test(host);
}

/** A failed API call. `code` is the API's stable error code, safe to show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** 401: the session is over, or this role needs multi-factor sign-in. */
async function signInAgain(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  redirect(body.error === "mfa_required" ? "/sign-in?error=mfa_required" : "/sign-in?expired=1");
}

export async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/**
 * Calls the API with the session's bearer token, server-side. 401 → sign-in page (session over).
 * Other failures throw ApiError; pages turn 403 into a permission-denied state and 404 into not-found.
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await sessionToken();
  if (!token) redirect("/sign-in");
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  if (res.status === 401) await signInAgain(res);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? "error");
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Fetches a raw API response (CSV downloads). Same auth rules as api(). */
export async function apiRaw(path: string): Promise<Response> {
  const token = await sessionToken();
  if (!token) redirect("/sign-in");
  const res = await fetch(`${config.apiUrl}${path}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (res.status === 401) await signInAgain(res);
  return res;
}

/** Sends a file's bytes to the API as a raw body (uploads). The file never passes through browser JavaScript. */
export async function apiUpload<T>(path: string, file: File, contentType: string): Promise<T> {
  const token = await sessionToken();
  if (!token) redirect("/sign-in");
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType, "X-File-Name": encodeURIComponent(file.name).slice(0, 600) },
    body: Buffer.from(await file.arrayBuffer()),
    cache: "no-store",
  });
  if (res.status === 401) await signInAgain(res);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new ApiError(res.status, body.code ?? body.error ?? "error");
  }
  return (await res.json()) as T;
}

/** For pages: 404 → Next's not-found page; 403 → { denied: true } so the page can say so. */
export async function load<T>(fn: () => Promise<T>): Promise<{ data: T; denied?: false } | { data?: undefined; denied: true }> {
  try {
    return { data: await fn() };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    if (e instanceof ApiError && e.status === 403) return { denied: true };
    throw e;
  }
}

export interface Workspace {
  orgId: string;
  kind: "company" | "agency" | "platform" | "personal";
  name: string;
  role: string;
  /** What the organisation's plan includes (M15.2). */
  features?: string[];
}
export interface Me {
  user: { id: string; displayName: string } | null;
  activeOrgId: string | null;
  workspaces: Workspace[];
}

/** The signed-in user and active workspace, once per request. */
export const getMe = cache(async (): Promise<Me & { active: Workspace | undefined }> => {
  const me = await api<Me>("/me");
  return { ...me, active: me.workspaces.find((w) => w.orgId === me.activeOrgId) };
});

/** The active workspace or a redirect to sign-in when there is none. */
export async function requireWorkspace(): Promise<{ me: Me; ws: Workspace; base: string }> {
  const me = await getMe();
  if (!me.active) redirect("/sign-in?workspace=1");
  return { me, ws: me.active, base: `/orgs/${me.active.orgId}` };
}

export interface Persona {
  userId: string;
  orgId: string;
  orgName: string;
  orgKind: string;
  role: string;
  name: string;
}

/** Development personas (synthetic seed users), read from DEV_PERSONAS_FILE. Empty unless dev auth is on. */
export function devPersonas(): Persona[] {
  if (!config.devAuth || !config.devPersonasFile) return [];
  try {
    // The personas file is an operator-chosen path read at runtime (dev and local demo only); it must not
    // make the bundler trace the whole project into the server output.
    return JSON.parse(readFileSync(/*turbopackIgnore: true*/ config.devPersonasFile, "utf8")) as Persona[];
  } catch {
    return [];
  }
}

/** Issues a development token through the API's dev endpoint (exists only when the API has dev auth on). */
export async function devToken(userId: string, orgId: string): Promise<string> {
  const res = await fetch(`${config.apiUrl}/dev/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, orgId, mfa: true }),
    cache: "no-store",
  });
  if (!res.ok) throw new ApiError(res.status, "sign_in_failed");
  return ((await res.json()) as { token: string }).token;
}
