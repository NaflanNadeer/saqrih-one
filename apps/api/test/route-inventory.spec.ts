import { readFileSync } from "node:fs";
import type { INestApplication } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { PERMISSIONS } from "@saqrih/types";
import { DelegationGuard, REQUIRED_SCOPE } from "../src/auth/delegation.guard";
import { PermissionGuard, TenantGuard } from "../src/auth/guards";
import { listRoutes } from "../src/openapi/generate";
import { OPENAPI_FILE, renderOpenApi } from "../src/openapi/write";
import { ALL_CONTROLLERS } from "../src/routes";
import { startApp } from "./helpers";

// ADR-002 consequence, enforced: every route is either explicitly public (and on the allowlist), or
// explicitly auth-only, or sits behind TenantGuard → PermissionGuard with a known permission key.
// The payment webhook has no user: it is authenticated by its HMAC signature instead, and is off without a secret (M15.1).
// Personal sign-up (M16.1) has no user yet: it only queues an emailed invitation, the same answer whoever asks.
// The scheduled worker run has no user either: it needs CRON_SECRET and the worker role, and is off without them.
const PUBLIC_ALLOWLIST = ["GET /health", "GET /openapi.json", "POST /dev/token", "POST /auth/session", "POST /billing/webhook", "POST /internal/worker/run", "POST /signup/personal", "GET /public/plans", "POST /public/contact", "GET /public/content", "GET /public/content/:kind/:slug"];
// /files/:token: the signed link is checked against the caller, then membership and permission live.
const AUTH_ONLY_ALLOWLIST = ["GET /me", "POST /me/personal", "POST /me/employer-links/preview", "POST /me/employer-links", "DELETE /me/employer-links/:orgId", "GET /me/employment-records", "DELETE /me/employment-records/:id", "GET /files/:token", "PUT /auth/session", "DELETE /auth/session"];

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
beforeAll(async () => {
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

const routes = listRoutes(ALL_CONTROLLERS);
const key = (m: string, p: string) => `${m} ${p}`;

describe("route inventory", () => {
  test("the metadata scan sees exactly the routes Express actually serves", () => {
    const express = app.getHttpAdapter().getInstance() as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } };
    const mounted = express.router.stack
      .filter((l) => l.route)
      .flatMap((l) => Object.keys(l.route!.methods).map((m) => key(m.toUpperCase(), l.route!.path)))
      .sort();
    expect(mounted).toEqual(routes.map((r) => key(r.method, r.path)).sort());
  });

  test.each(routes.map((r) => [key(r.method, r.path), r] as const))("%s is guarded and documented", (_k, r) => {
    expect(r.doc).toBeDefined();
    const id = key(r.method, r.path);
    if (r.isPublic) {
      expect(PUBLIC_ALLOWLIST).toContain(id);
      return;
    }
    if (r.authOnly) {
      expect(AUTH_ONLY_ALLOWLIST).toContain(id);
      return;
    }
    // Everything else must be a tenant route with both guards, in order, and a real permission key.
    expect(r.path.startsWith("/orgs/:orgId")).toBe(true);
    const guards = Reflect.getMetadata(GUARDS_METADATA, r.controller) as unknown[];
    expect(PERMISSIONS as readonly string[]).toContain(r.permission);
    // Agency routes about a client must also pass the live delegation check with a declared scope.
    if (r.path.includes("/clients/:clientId")) {
      expect(guards).toEqual([TenantGuard, PermissionGuard, DelegationGuard]);
      const handler = (r.controller.prototype as Record<string, unknown>)[r.handler] as object;
      expect((Reflect.getMetadata(REQUIRED_SCOPE, handler) as string[] | undefined)?.length).toBeGreaterThan(0);
    } else {
      expect(guards).toEqual([TenantGuard, PermissionGuard]);
    }
  });

  test("allowlists contain no stale entries", () => {
    const all = new Set(routes.map((r) => key(r.method, r.path)));
    for (const k of [...PUBLIC_ALLOWLIST, ...AUTH_ONLY_ALLOWLIST]) expect(all.has(k)).toBe(true);
  });

  test("docs/api/openapi.json matches the code (run: pnpm --filter @saqrih/api openapi)", () => {
    expect(readFileSync(OPENAPI_FILE, "utf8")).toBe(renderOpenApi());
  });

  test("GET /openapi.json serves the same document and documents every route", async () => {
    const r = await http.get("/openapi.json");
    expect(r.status).toBe(200);
    expect(r.body).toEqual(JSON.parse(renderOpenApi()));
    const documented = Object.entries(r.body.paths as Record<string, Record<string, unknown>>).flatMap(([p, ops]) =>
      Object.keys(ops).map((m) => key(m.toUpperCase(), p.replace(/\{(\w+)\}/g, ":$1"))),
    );
    expect(documented.sort()).toEqual(routes.map((r) => key(r.method, r.path)).sort());
  });
});
