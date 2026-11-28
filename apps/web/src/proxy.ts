import { type NextRequest, NextResponse } from "next/server";

/**
 * Per-request Content-Security-Policy with a script nonce (ADR-007 follow-up). Next reads the policy
 * from the request headers and puts the nonce on every script it renders, so no script runs unless
 * this response issued it. 'strict-dynamic' lets those trusted scripts load the app's own chunks.
 * Styles (M6.2): the app has no inline style attributes, so the production build allows only its own
 * stylesheets and nonce-carrying <style> elements. `next dev` injects inline styles for its overlay and
 * hot reload, so development keeps 'unsafe-inline' for styles (and 'unsafe-eval' for scripts).
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
