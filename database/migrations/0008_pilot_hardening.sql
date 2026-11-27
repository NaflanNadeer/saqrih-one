-- M5 pilot hardening: required-document rules (missing-documents report), case-event notifications,
-- Saqrih platform administration (organisation verification) and break-glass support access.

-- ---------------------------------------------------------------------------
-- Required documents. Nothing is required by default (plan: "do not represent every document as
-- legally mandatory"); each company states what it requires.
-- ---------------------------------------------------------------------------
create table document_requirement (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organisation(id) on delete cascade,
  type_id     uuid not null references document_type(id),
  active      boolean not null default true,
  created_by  uuid not null references app_user(id),
  created_at  timestamptz not null default now(),
  updated_by  uuid references app_user(id),
  updated_at  timestamptz not null default now(),
  unique (org_id, type_id)
);
alter table document_requirement enable row level security;
create policy document_requirement_org on document_requirement for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null
              and exists (select 1 from document_type t where t.id = type_id));
grant select, insert, update on document_requirement to saqrih_app;

-- ---------------------------------------------------------------------------
-- Case-event notifications (in-app and email), deduplicated per (event, user).
-- ---------------------------------------------------------------------------
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check check (kind in ('document.expiry', 'case.update'));
alter table notification add column case_event_id uuid references case_event(id) on delete cascade;
alter table notification add constraint notification_case_event_user unique (case_event_id, user_id);

alter table email_message drop constraint email_message_template_check;
alter table email_message add constraint email_message_template_check check (template in ('document_expiry', 'case_update'));
alter table email_message add column case_event_id uuid references case_event(id) on delete cascade;
alter table email_message add constraint email_message_case_event_user unique (case_event_id, user_id);

-- ---------------------------------------------------------------------------
-- Platform administration. Saqrih staff are members of the single 'platform' organisation. They see
-- other organisations only through these functions, which return registration facts, never content.
-- ---------------------------------------------------------------------------
create function app_current_org_is_platform() returns boolean
  language sql stable security definer set search_path = public as $$
  select app_current_delegation() is null
     and exists (select 1 from organisation where id = app_current_org() and kind = 'platform')
$$;

create function app_platform_orgs(p_verified boolean)
  returns table (id uuid, kind text, legal_name text, cr_no text, verified_at timestamptz, created_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select o.id, o.kind, o.legal_name, o.cr_no, o.verified_at, o.created_at
    from organisation o
   where app_current_org_is_platform() and o.kind <> 'platform'
     and (p_verified is null or (o.verified_at is not null) = p_verified)
   order by o.created_at
$$;

create function app_platform_set_verified(p_org uuid, p_verified boolean) returns boolean
  language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then
    raise exception 'platform organisation required' using errcode = '42501';
  end if;
  update organisation set verified_at = case when p_verified then coalesce(verified_at, now()) else null end
   where id = p_org and kind <> 'platform';
  return found;
end $$;

-- Withdrawing an agency's verification suspends every delegation to it at once: the delegation
-- checks now require the agency to be verified.
create or replace function app_delegation_active(p_agency uuid, p_client uuid, p_scope text) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from delegation d join organisation a on a.id = d.agency_org_id and a.verified_at is not null
                  where d.agency_org_id = p_agency and d.client_org_id = p_client
                    and d.revoked_at is null and (d.expires_at is null or d.expires_at > now())
                    and p_scope = any(d.scopes))
$$;

-- ---------------------------------------------------------------------------
-- Break-glass support access (plan: ticket number, the customer admin's approval, 60-minute expiry,
-- read-only, customer-visible audit, no general impersonation).
-- An approved grant is used exactly like a delegation: app.org_id = the customer, app.delegation_id =
-- the grant id. So every table hidden from agencies is hidden from support too, and RLS re-checks the
-- grant (approved, not expired or revoked, requested by this user, who is still platform staff) live.
-- The API also runs support reads in READ ONLY transactions.
-- ---------------------------------------------------------------------------
create table support_access (
  id             uuid primary key,
  target_org_id  uuid not null references organisation(id) on delete cascade,
  requested_by   uuid not null references app_user(id),
  ticket_ref     text not null check (ticket_ref ~ '^[A-Za-z0-9-]{3,40}$'),
  reason         text not null check (length(reason) between 10 and 500),
  status         text not null default 'requested' check (status in ('requested', 'approved', 'denied', 'revoked')),
  requested_at   timestamptz not null default now(),
  decided_by     uuid references app_user(id),
  decided_at     timestamptz,
  expires_at     timestamptz,
  revoked_by     uuid references app_user(id),
  revoked_at     timestamptz,
  check (status <> 'approved' or expires_at is not null)
);
create index support_access_target on support_access (target_org_id, requested_at desc);

alter table support_access enable row level security;
create policy support_access_read on support_access for select
  using ((target_org_id = app_current_org() and app_current_delegation() is null) or app_current_org_is_platform());
create policy support_access_request on support_access for insert
  with check (app_current_org_is_platform() and requested_by = app_current_user() and status = 'requested'
              and target_org_id <> app_current_org());
-- The customer approves, denies or revokes; the requester may end their own grant early.
create policy support_access_decide on support_access for update
  using ((target_org_id = app_current_org() and app_current_delegation() is null)
         or (app_current_org_is_platform() and requested_by = app_current_user()))
  with check ((target_org_id = app_current_org() and app_current_delegation() is null)
              or (app_current_org_is_platform() and requested_by = app_current_user()));
grant select, insert, update on support_access to saqrih_app;

create or replace function app_delegation_scope_ok(p_scopes text[]) returns boolean
  language sql stable security definer set search_path = public as $$
  select app_current_delegation() is null
      or exists (select 1 from delegation d join organisation a on a.id = d.agency_org_id and a.verified_at is not null
                  where d.id = app_current_delegation() and d.client_org_id = app_current_org()
                    and d.revoked_at is null and (d.expires_at is null or d.expires_at > now())
                    and d.scopes && p_scopes)
      or (p_scopes && '{employee.basic,documents}'::text[]
          and exists (select 1 from support_access sa
                       where sa.id = app_current_delegation() and sa.target_org_id = app_current_org()
                         and sa.status = 'approved' and sa.expires_at > now() and sa.requested_by = app_current_user()
                         and exists (select 1 from membership m join organisation p on p.id = m.org_id and p.kind = 'platform'
                                      where m.user_id = sa.requested_by and m.status = 'active')))
$$;

-- The platform organisation's id, so a customer's decision can also be recorded in Saqrih's audit log.
create function app_platform_org_id() returns uuid
  language sql stable security definer set search_path = public as $$
  select id from organisation where kind = 'platform' order by created_at limit 1
$$;

grant execute on function app_current_org_is_platform(), app_platform_orgs(boolean), app_platform_set_verified(uuid, boolean),
  app_platform_org_id() to saqrih_app;

-- Support grants are read-only in the database itself, not only because the API opens READ ONLY
-- transactions: RESTRICTIVE policies reject every write in a support session on the tables a grant opens.
create function app_is_support_session() returns boolean
  language sql stable security definer set search_path = public as $$
  select app_current_delegation() is not null
     and exists (select 1 from support_access where id = app_current_delegation())
$$;
grant execute on function app_is_support_session() to saqrih_app;

do $$
declare
  t text;
begin
  foreach t in array array['employee', 'branch', 'department', 'document', 'reminder', 'attachment'] loop
    execute format('create policy %I on %I as restrictive for insert with check (not app_is_support_session())', t || '_no_support_insert', t);
    execute format('create policy %I on %I as restrictive for update using (not app_is_support_session())', t || '_no_support_update', t);
    execute format('create policy %I on %I as restrictive for delete using (not app_is_support_session())', t || '_no_support_delete', t);
  end loop;
end $$;
