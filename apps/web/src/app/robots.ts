import type { MetadataRoute } from "next";
import { siteUrl as site } from "@/lib/site-url";


/** Public pages are indexed; everything behind sign-in is not. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: ["/"], disallow: ["/home", "/actions", "/auth", "/files", "/api", "/my", "/platform"] }, sitemap: `${site}/sitemap.xml` };
}
