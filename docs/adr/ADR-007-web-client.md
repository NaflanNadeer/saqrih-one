# ADR-007: Web client

Status: Accepted (M6).

## Context
The Phase 0 plan specifies the web stack: Next.js (App Router), CSS Modules, an in-house component library, and no Tailwind. The master prompt adds requirements:
- low-bandwidth, affordable Android devices (§51);
- WCAG 2.2 AA;
- right-to-left layouts for Arabic and Urdu;
- no unchecked machine translation for important information (§50);
- tokens and identity documents must never leak to the browser.

## Decision
- **Next.js 16 and React 19, pinned exactly**, in `apps/web`.
- **Server Components render every page on the server** by calling the API with the session's bearer token.
  - The token sits in an `httpOnly; SameSite=Lax` cookie (`Secure` outside local development). Browser JavaScript never sees it.
  - CSV downloads are proxied by the web server for the same reason.
- **Every change is a plain HTML `<form method="post">` to a route handler.** The handler calls the API and redirects back (303) with `?flash=` or `?error=<api code>`.
  - The app works without JavaScript and can be tested over plain HTTP.
  - Form actions sit in an explicit table (one form → one API call), never a generic proxy.
- **CSRF and redirects.**
  - The `SameSite=Lax` cookie is not sent on cross-site POSTs.
  - Every handler also requires an `Origin` header naming this host.
  - Redirect targets must be same-site relative paths, so there are no open redirects.
- **Headers on every response:**
  - a strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `form-action 'self'`, `object-src 'none'`);
  - `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, a locked-down `Permissions-Policy`, `no-store`;
  - no `X-Powered-By`.
- **Authorisation stays in the API.** The UI hides links the role can't use, and shows a "permission denied" state when the API says 403 or a not-found page on 404. It never decides access itself.
- **Design.**
  - The plan's measured tokens: forest text, lime only as a fill on dark ground, darkened sage for secondary text.
  - Status is shown as icon, word and days ("⛔ Expired · 30 days ago"), never colour alone.
  - Dates appear as the localised month name plus the ISO date.
  - 48 px touch targets, visible focus, logical CSS properties (RTL-safe), tables that stack into cards on narrow screens, reduced-motion support.
- **i18n.**
  - English is the reference.
  - The Arabic catalogue is marked as a **draft not reviewed by a translator**, and a banner says so whenever Arabic is selected.
  - `<html lang dir>` follows the choice. Legal or calculation text never comes from the catalogue.
- **Sign-in.**
  - Until ADR-004, there is a development persona picker, enabled only when `WEB_DEV_AUTH=true` and NODE_ENV is not production. Startup fails if dev auth is enabled in production. It accepts only personas listed in `DEV_PERSONAS_FILE`.
  - Workspace switching re-issues the dev token. With the real identity provider, the workspace becomes a claim chosen at the provider.

## Consequences
- Pages need a server round trip for every change. That's acceptable for an operations tool, and it means a small JavaScript download.
- The CSP still needs `'unsafe-inline'` for Next's inline bootstrap scripts. Per-request nonces are the follow-up.
- **No `packages/ui` yet.** The components live in `apps/web/src/components`. The mobile app (Expo) will need its own components anyway; extract what is shared then.
- **Browser-level accessibility testing (axe, screen readers) is not automated yet.** The HTTP tests check structure: labels, the status word, `lang` and `dir`.
