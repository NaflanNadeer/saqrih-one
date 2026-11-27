# ADR-002: NestJS modular monolith with REST

Status: Accepted (M1)

## Context
The platform needs structured modules, request-level guards for authorisation, and a documented REST contract. Team size does not justify microservices.

## Decision
- NestJS 11 on Express, run as one API process. The worker shares the codebase and runs as a separate process.
- Authorisation runs as three guards, in this order:
  1. `AuthGuard`, global: a valid token.
  2. `TenantGuard`: the path org equals the token's selected workspace, and the user holds an active membership there.
  3. `PermissionGuard`: the role grants the permission key.
- Cross-tenant and unknown ids return 404, so they cannot be told apart.
- **OpenAPI (amended in M2).** The OpenAPI 3.1 document is generated from route metadata plus the same zod schemas that validate requests at runtime (`z.toJSONSchema`), not from @nestjs/swagger DTOs. One schema per contract means the document cannot drift from validation, and no extra dependency is needed. Each route carries `@ApiDoc(...)`; the document is served at `GET /openapi.json` and committed as `docs/api/openapi.json` (regenerate with `pnpm --filter @saqrih/api openapi`).

## Consequences
- Every route must be one of: `@Public()` and on the public allowlist; `@AuthOnly()` and on the auth-only allowlist; or under `/orgs/:orgId` behind exactly `TenantGuard → PermissionGuard` with a known `@RequirePermission` key. Since M2 the route-inventory test (`apps/api/test/route-inventory.spec.ts`) enforces this against the routes Express actually mounts, and fails if any route lacks `@ApiDoc` or if the committed OpenAPI file is out of date.
- Error bodies are `{ error: "<snake_case_code>", requestId, ...safe fields }`. Nest's default `{ message, error, statusCode }` shape is never passed through, because `message` can quote request content.
