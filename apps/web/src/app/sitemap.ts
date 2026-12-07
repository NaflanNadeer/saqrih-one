import type { MetadataRoute } from "next";
import { siteUrl as site } from "@/lib/site-url";

const PAGES = ["/", "/product", "/pricing", "/tools", "/tools/wps-check", "/security", "/help", "/guides", "/updates", "/contact", "/signup", "/terms", "/privacy"];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((p) => ({ url: `${site}${p === "/" ? "" : p}`, changeFrequency: "monthly", priority: p === "/" ? 1 : 0.6 }));
}
