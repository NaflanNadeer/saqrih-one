-- M1 foundation: identity, organisations, memberships, roles, delegation, audit log.
-- Applied as the owner role. The API connects only as saqrih_app (no BYPASSRLS, not table owner),
-- so every policy below applies to it.

-- ---------------------------------------------------------------------------
-- Session context helpers. Values are set per transaction with set_config(..., true).
-- ---------------------------------------------------------------------------
create function app_current_org() returns uuid
  language sql stable as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create function app_current_user() returns uuid
  language sql stable as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table app_user (
  id            uuid primary key,
  email         text not null unique check (email = lower(email)),
  display_name  text not null check (length(display_name) between 1 and 120),
  created_at    timestamptz not null default now()
);

create table organisation (
  id           uuid primary key,
  kind         text not null check (kind in ('company', 'agency', 'platform')),
  legal_name   text not null check (length(legal_name) between 1 and 200),
  cr_no        text,
  verified_at  timestamptz,
  created_at   timestamptz not null default now()
);

-- Built-in roles have org_id NULL and are visible to every org. Custom roles belong to one org.
create table role (
  id        uuid primary key,
  org_id    uuid references organisation(id) on delete cascade,
  key       text not null check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name      text not null,
  built_in  boolean not null default false,
  check (built_in = (org_id is null))
);
create unique index role_builtin_key on role (key) where org_id is null;
create unique index role_org_key on role (org_id, key) where org_id is not null;

create table role_permission (
  role_id     uuid not null references role(id) on delete cascade,
  permission  text not null check (permission ~ '^[a-z]+\.[a-z.]+$'),
  primary key (role_id, permission)
);

create table membership (
  id             uuid primary key,
  org_id         uuid not null references organisation(id) on delete cascade,
  user_id        uuid references app_user(id) on delete cascade,
  invited_email  text check (invited_email = lower(invited_email)),
  role_id        uuid not null references role(id),
  status         text not null check (status in ('active', 'invited', 'suspended')),
  mfa_required   boolean not null default false,
  created_at     timestamptz not null default now(),
  check (user_id is not null or (status = 'invited' and invited_email is not null))
);
create unique index membership_org_user on membership (org_id, user_id) where user_id is not null;
create unique index membership_org_invite on membership (org_id, invited_email) where invited_email is not null;
create index membership_user on membership (user_id);

-- Agency access to a client company. Data only in M1; enforcement arrives with agency features (M4).
create table delegation (
  id             uuid primary key,
  agency_org_id  uuid not null references organisation(id) on delete cascade,
  client_org_id  uuid not null references organisation(id) on delete cascade,
  scopes         text[] not null check (scopes <@ array['renewals','employee.basic','documents','payroll']::text[]),
  granted_by     uuid references app_user(id),
  granted_at     timestamptz not null default now(),
  expires_at     timestamptz,
  revoked_at     timestamptz,
  check (agency_org_id <> client_org_id)
);
create index delegation_agency on delegation (agency_org_id) where revoked_at is null;
create index delegation_client on delegation (client_org_id) where revoked_at is null;

-- Append-only, hash-chained audit log. Holds references, never document contents.
create table audit_event (
  seq            bigint generated always as identity primary key,
  id             uuid not null unique,
  at             timestamptz not null default now(),
  actor_user_id  uuid,
  org_id         uuid,
  action         text not null check (action ~ '^[a-z]+\.[a-z_.]+$'),
  resource_type  text,
  resource_id    text,
  outcome        text not null check (outcome in ('allowed', 'denied', 'error')),
  request_id     text,
  prev_hash      bytea,
  hash           bytea not null
);
create index audit_event_org_at on audit_event (org_id, at desc);

-- ---------------------------------------------------------------------------
-- Audit hash chain. SECURITY DEFINER so the chain spans all orgs even though the
-- app role can only see its own org's rows. Serialised with an advisory lock.
-- ---------------------------------------------------------------------------
create function audit_event_chain() returns trigger
  language plpgsql security definer set search_path = public as $$
declare
  last_hash bytea;
begin
  perform pg_advisory_xact_lock(7240001);
  select hash into last_hash from audit_event order by seq desc limit 1;
  new.prev_hash := last_hash;
  new.hash := sha256(
    coalesce(last_hash, '\x'::bytea) ||
    convert_to(concat_ws('|', new.id, new.at, new.actor_user_id, new.org_id, new.action,
                         new.resource_type, new.resource_id, new.outcome, new.request_id), 'UTF8'));
  return new;
end $$;

create trigger audit_event_chain_trg before insert on audit_event
  for each row execute function audit_event_chain();

-- Recomputes the chain; returns the first broken seq or NULL when intact. Owner/ops use only.
create function audit_verify_chain() returns bigint
  language plpgsql security definer set search_path = public as $$
declare
  r record;
  prev bytea := null;
  expect bytea;
begin
  for r in select * from audit_event order by seq loop
    expect := sha256(coalesce(prev, '\x'::bytea) ||
      convert_to(concat_ws('|', r.id, r.at, r.actor_user_id, r.org_id, r.action,
                           r.resource_type, r.resource_id, r.outcome, r.request_id), 'UTF8'));
    if r.hash <> expect or r.prev_hash is distinct from prev then
      return r.seq;
    end if;
    prev := r.hash;
  end loop;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Helper for /me: org ids where the current user has an active membership.
-- SECURITY DEFINER avoids recursive RLS between organisation and membership.
-- ---------------------------------------------------------------------------
create function app_user_org_ids() returns setof uuid
  language sql stable security definer set search_path = public as $$
  select org_id from membership where user_id = app_current_user() and status = 'active'
$$;

create function app_org_user_ids() returns setof uuid
  language sql stable security definer set search_path = public as $$
  select user_id from membership where org_id = app_current_org() and user_id is not null
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table app_user        enable row level security;
alter table organisation    enable row level security;
alter table role            enable row level security;
alter table role_permission enable row level security;
alter table membership      enable row level security;
alter table delegation      enable row level security;
alter table audit_event     enable row level security;

create policy app_user_read on app_user for select
  using (id = app_current_user() or id in (select app_org_user_ids()));

create policy organisation_read on organisation for select
  using (id = app_current_org() or id in (select app_user_org_ids()));

create policy role_read on role for select
  using (org_id is null or org_id = app_current_org());

create policy role_permission_read on role_permission for select
  using (exists (select 1 from role r where r.id = role_id));

create policy membership_read on membership for select
  using (org_id = app_current_org() or user_id = app_current_user());
create policy membership_insert on membership for insert
  with check (org_id = app_current_org());

create policy delegation_read on delegation for select
  using (agency_org_id = app_current_org() or client_org_id = app_current_org());

create policy audit_read on audit_event for select
  using (org_id = app_current_org());
create policy audit_insert on audit_event for insert
  with check (org_id is null or org_id = app_current_org());

-- ---------------------------------------------------------------------------
-- Grants for the runtime role. No UPDATE/DELETE on audit_event, ever.
-- ---------------------------------------------------------------------------
grant usage on schema public to saqrih_app;
grant select on app_user, organisation, role, role_permission, delegation to saqrih_app;
grant select, insert on membership to saqrih_app;
grant select, insert on audit_event to saqrih_app;
grant execute on function app_current_org(), app_current_user(), app_user_org_ids(), app_org_user_ids() to saqrih_app;
revoke execute on function audit_verify_chain() from public;
