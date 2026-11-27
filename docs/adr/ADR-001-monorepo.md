# ADR-001: pnpm + Turborepo monorepo

Status: Accepted (M1)

## Context
Web, mobile, admin and API share types, validation and calculation rules. Calculations must not drift between clients.

## Decision
Use one repository: pnpm workspaces with Turborepo for task ordering and caching. The layout is:
- `apps/*`: deployables.
- `packages/*`: shared code, built to `dist/` with `tsc`.
- `database/`: SQL migrations.
- `scripts/`: operational scripts.

## Consequences
- One CI pipeline, and atomic changes across API and clients.
- Packages must stay framework-free so the mobile app can consume them.
- Versions are pinned exactly and audited in CI.
