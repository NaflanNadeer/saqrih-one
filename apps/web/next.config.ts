import { resolve } from "node:path";
import type { NextConfig } from "next";

// Security headers on every response. The Content-Security-Policy (with a per-request script nonce)
// is set by src/proxy.ts, because the nonce must differ on every request.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // same-origin, not no-referrer: with no-referrer, browsers send `Origin: null` on form POSTs, which the
  // CSRF Origin check (lib/actions.ts) must refuse, so every form would fail. Other sites still get no referrer.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const monorepoRoot = resolve(process.cwd(), "..", "..");

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  outputFileTracingRoot: monorepoRoot,
  turbopack: { root: monorepoRoot },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Pages carry personal data: never cached. Next's hashed /_next/static files keep their own
      // immutable caching, which matters on slow connections (master prompt §51).
      { source: "/((?!_next/static|_next/image|favicon.ico).*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default config;
