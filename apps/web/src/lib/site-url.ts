/** This site's public origin, for links people share (sitemap, referral links). Fixed by configuration. */
export const siteUrl = (process.env.WEB_PUBLIC_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000")).replace(/\/$/, "");

export const REF_COOKIE = "saqrih_ref";
/** The referral code a visitor arrived with (M17.2), from the cookie header. */
export function refFrom(req: Request): string | undefined {
  const m = /(?:^|;\s*)saqrih_ref=([A-Z0-9]{8})(?:;|$)/.exec(req.headers.get("cookie") ?? "");
  return m?.[1];
}
