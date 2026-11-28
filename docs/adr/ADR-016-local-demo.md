# ADR-016: Local demo mode

Status: Accepted (M6.2). It is the owner's interim answer to D3 (hosting): "for now let it be hosted locally, let this be a demo".

## Context
- The owner wants a working demo before choosing hosting (D3) or an identity provider (ADR-004).
- Until ADR-004 there is only the development persona sign-in.
  - In M6 that worked only under `next dev`, because a production build refuses `WEB_DEV_AUTH`.
  - `next dev` is a poor demo: every page compiles slowly on first visit, there's a dev overlay, and the CSP is looser (`'unsafe-eval'`, inline styles).
- The demo should be the real production build, started with one command, using synthetic data only.

## Decision
- **`pnpm demo` (`scripts/demo.mjs`)** does the following:
  1. builds (cached when nothing changed);
  2. creates its own database, `saqrih_demo`, on first run, seeded with the synthetic data plus one empty "new signup" company (`--demo`);
  3. starts the API, the worker and `next start`, all on `127.0.0.1`;
  4. prints the URL.
  - `--reset` starts again from fresh data; `--no-build` skips the build.
  - It never touches `saqrih_dev` or the test databases. It refuses to start if port 3000 or 3001 is busy or Postgres is unreachable.
  - Logs go to `.data/demo-logs/`.
- **Demo mode in the web app: `WEB_DEMO=local`.** Only this exact value enables it. It lets a production build accept `WEB_DEV_AUTH=true`.
  - Without it, a production build with `WEB_DEV_AUTH=true` still refuses to serve. A test checks this.
  - It refuses to start unless `API_URL` points at this machine.
  - The session cookie is not marked `Secure`, because the demo is plain http on loopback.
  - Every page shows a "Demo on this computer: synthetic data only" banner. The sign-in page shows a suggested tour.
- **Persona sign-in requires a loopback Host** (`localhost`, `127.0.0.1` or `[::1]`), in the web app and in the API's `POST /dev/token`, in every mode, not just the demo. The servers already bind to 127.0.0.1. Checking `Host` also stops DNS rebinding: a site that re-points its own name at 127.0.0.1 still sends its own name as `Host`, so its pages can't mint tokens.
- **Providers stay in development mode.**
  - The API runs with `NODE_ENV=development`.
  - Attachments use local encrypted storage (`.data/demo-storage`).
  - The scanner is the EICAR test scanner.
  - Email is captured, never sent.
  - No production integration is enabled.

## Consequences
- **Not a deployment.** There is no TLS, no real identity, no backups of the demo database, and no monitoring. Anyone who can use this computer's loopback can sign in as any persona. That's acceptable for synthetic data on the owner's machine and nothing else. The banner says not to enter real personal information.
- **The demo is the production build**, so it exercises the strict CSP (no inline scripts or styles), caching and error pages that a staging deploy would.
- **When D3 and ADR-004 are decided, this mode stays for local demos only.** A hosted environment must run without `WEB_DEMO`, `WEB_DEV_AUTH` or `DEV_AUTH_ENABLED`; the config refuses dev auth when `NODE_ENV=production`.
