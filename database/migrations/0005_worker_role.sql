-- M3 review fix: the cross-tenant worker entry points (claiming due jobs and reminders, import
-- retention) were executable by saqrih_app, the role the API runs as. They now belong to a separate
-- login role, saqrih_worker, which inherits the app role's table privileges (and so stays under every
-- RLS policy) and additionally holds EXECUTE on these three functions. The API can no longer call them.
--
-- Roles are cluster objects and need CREATEROLE: scripts/migrate.mjs --reset creates saqrih_worker
-- locally; in other environments ops must create it (LOGIN NOBYPASSRLS, member of saqrih_app) first.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'saqrih_worker') then
    raise exception 'role saqrih_worker must exist before migration 0005 (see ADR-005)';
  end if;
  if not pg_has_role('saqrih_worker', 'saqrih_app', 'member') then
    raise exception 'saqrih_worker must be a member of saqrih_app (see ADR-005)';
  end if;
  if (select rolbypassrls or rolsuper from pg_roles where rolname = 'saqrih_worker') then
    raise exception 'saqrih_worker must not bypass row-level security';
  end if;
end $$;

revoke execute on function app_claim_jobs(timestamptz, int), app_claim_due_reminders(timestamptz, int),
  app_purge_stale_import_cells(timestamptz) from saqrih_app;
grant execute on function app_claim_jobs(timestamptz, int), app_claim_due_reminders(timestamptz, int),
  app_purge_stale_import_cells(timestamptz) to saqrih_worker;
