import type { MetadataRoute } from "next";

const site = (process.env.WEB_PUBLIC_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000")).replace(/\/$/, "");

/** Public pages are indexed; everything behind sign-in is not. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: ["/"], disallow: ["/home", "/actions", "/auth", "/files", "/api", "/my", "/platform"] }, sitemap: `${site}/sitemap.xml` };
}
