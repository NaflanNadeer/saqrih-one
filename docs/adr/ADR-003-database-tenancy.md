# ADR-003: PostgreSQL with row-level security as defence in depth

Status: Accepted (M1)

## Context
Cross-tenant exposure of identity documents is the top risk (threat T1). Application filters alone fail silently when someone forgets one.

## Decision

### Roles
| Role | Purpose |
| --- | --- |
| `saqrih_owner` | Owns the schema and runs migrations. Never used at runtime. |
| `saqrih_app` | Used at runtime. NOBYPASSRLS, owns no tables, minimal grants. Has no UPDATE/DELETE/TRUNCATE on `audit_event`. |

### Request scope
- Each unit of work is one transaction.
- `app.user_id` and `app.org_id` are set with `set_config(..., true)`. Policies read them through `app_current_org()` and `app_current_user()`.
- Every org-owned table has RLS enabled, and its policies scope by org.
- Cross-table checks that would recurse use small SECURITY DEFINER helpers with a fixed `search_path`.

### Migrations
- Plain SQL files under `database/migrations`, applied in order by `scripts/migrate.mjs`, each in its own transaction and recorded in `schema_migrations`.
- An ORM (Prisma or Drizzle) is deferred. The query surface in M1 is small, and raw SQL keeps the RLS behaviour obvious.

### Identifiers
UUIDv7 generated in the application.

### Audit log
- Append-only.
- Hash-chained by a BEFORE INSERT trigger, serialised with an advisory lock.
- `audit_verify_chain()` detects tampering.

## Consequences
- Tests prove RLS works on its own by querying with no WHERE clause.
- The advisory lock serialises audit inserts. That is acceptable at MVP volume; revisit above roughly 200 audit writes per second.
- RLS is not a substitute for application checks. Both are required.
