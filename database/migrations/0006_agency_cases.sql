-- M4 agency and cases: delegation enforcement, renewal cases (checklist, timeline, quotes).
--
-- Agency access to a client company's data happens in a DELEGATED session:
--   app.org_id = the client company, app.user_id = the agency user, app.delegation_id = the delegation.
-- Every policy below re-checks that delegation LIVE (not revoked, not expired, scope granted), so a
-- revocation takes effect on the very next statement, and a missed application-level check still
-- returns nothing outside the granted scopes. Tables that are never shared with an agency (members,
-- audit, imports, notifications, email, jobs, delegations) are invisible in a delegated session.

-- ---------------------------------------------------------------------------
-- Session helpers
-- ---------------------------------------------------------------------------
create function app_current_delegation() returns uuid
  language sql stable as $$ select nullif(current_setting('app.delegation_id', true), '')::uuid $$;

-- True outside a delegated session. Inside one: the delegation must be for the current client org,
-- active, and grant at least one of p_scopes.
create function app_delegation_scope_ok(p_scopes text[]) returns boolean
  language sql stable security definer set search_path = public as $$
  select app_current_delegation() is null
      or exists (select 1 from delegation d
                  where d.id = app_current_delegation() and d.client_org_id = app_current_org()
                    and d.revoked_at is null and (d.expires_at is null or d.expires_at > now())
                    and d.scopes && p_scopes)
$$;

-- An active delegation from p_client to p_agency granting p_scope (used by case visibility).
create function app_delegation_active(p_agency uuid, p_client uuid, p_scope text) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from delegation d
                  where d.agency_org_id = p_agency and d.client_org_id = p_client
                    and d.revoked_at is null and (d.expires_at is null or d.expires_at > now())
                    and p_scope = any(d.scopes))
$$;

-- Names of the counterpart organisations of the current org's delegations (organisation RLS hides
-- other orgs, but a company must see which agency it delegated to, and an agency its clients).
create function app_delegation_parties() returns table (delegation_id uuid, agency_name text, client_name text)
  language sql stable security definer set search_path = public as $$
  select d.id, a.legal_name, c.legal_name
    from delegation d join organisation a on a.id = d.agency_org_id join organisation c on c.id = d.client_org_id
   where app_current_delegation() is null
     and (d.agency_org_id = app_current_org() or d.client_org_id = app_current_org())
$$;

-- Lets a company check that an id it was given is a verified agency, without seeing other orgs.
create function app_is_verified_agency(p_org uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from organisation where id = p_org and kind = 'agency' and verified_at is not null)
$$;

grant execute on function app_current_delegation(), app_delegation_scope_ok(text[]), app_delegation_active(uuid, uuid, text),
  app_delegation_parties(), app_is_verified_agency(uuid) to saqrih_app;

-- ---------------------------------------------------------------------------
-- Delegation: the client company grants and revokes. One active delegation per agency/client pair.
-- ---------------------------------------------------------------------------
alter table delegation add column revoked_by uuid references app_user(id);
create unique index delegation_one_active on delegation (agency_org_id, client_org_id) where revoked_at is null;

alter policy delegation_read on delegation
  using (app_current_delegation() is null and (agency_org_id = app_current_org() or client_org_id = app_current_org()));
create policy delegation_grant on delegation for insert
  with check (app_current_delegation() is null and client_org_id = app_current_org());
create policy delegation_revoke on delegation for update
  using (app_current_delegation() is null and client_org_id = app_current_org())
  with check (app_current_delegation() is null and client_org_id = app_current_org());
grant insert, update on delegation to saqrih_app;

-- ---------------------------------------------------------------------------
-- Existing policies, now delegation-aware
-- ---------------------------------------------------------------------------
-- Scoped data.
alter policy employee_org on employee
  using (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'));
alter policy branch_org on branch
  using (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'));
alter policy department_org on department
  using (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{employee.basic}'));
alter policy document_org on document
  using (org_id = app_current_org() and app_delegation_scope_ok('{documents,renewals}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{documents,renewals}'));
alter policy reminder_org on reminder
  using (org_id = app_current_org() and app_delegation_scope_ok('{documents,renewals}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{documents,renewals}'));
alter policy attachment_org on attachment
  using (org_id = app_current_org() and app_delegation_scope_ok('{documents}'))
  with check (org_id = app_current_org() and app_delegation_scope_ok('{documents}'));

-- Never shared with an agency.
alter policy membership_read on membership
  using ((org_id = app_current_org() and app_current_delegation() is null) or user_id = app_current_user());
alter policy membership_insert on membership with check (org_id = app_current_org() and app_current_delegation() is null);
alter policy app_user_read on app_user
  using (id = app_current_user() or (app_current_delegation() is null and id in (select app_org_user_ids())));
alter policy audit_read on audit_event using (org_id = app_current_org() and app_current_delegation() is null);
alter policy import_batch_org on import_batch
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);
alter policy import_row_org on import_row
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);
alter policy email_message_org on email_message
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);
alter policy job_org on job
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);
alter policy notification_read on notification
  using (org_id = app_current_org() and user_id = app_current_user() and app_current_delegation() is null);
alter policy notification_update on notification
  using (org_id = app_current_org() and user_id = app_current_user() and app_current_delegation() is null)
  with check (org_id = app_current_org() and user_id = app_current_user() and app_current_delegation() is null);
alter policy notification_insert on notification with check (org_id = app_current_org() and app_current_delegation() is null);

-- ---------------------------------------------------------------------------
-- Renewal cases. org_id is the client company the case is about; agency_org_id is the agency handling
-- it (NULL = handled in-house by the company). The "handler" is coalesce(agency_org_id, org_id).
-- ---------------------------------------------------------------------------
create table service_case (
  id                uuid primary key,
  org_id            uuid not null references organisation(id) on delete cascade,
  agency_org_id     uuid references organisation(id),
  ref_no            text not null check (ref_no ~ '^CASE-[0-9]{4}-[0-9]{4,}$'),
  title             text not null check (length(title) between 1 and 200),
  service_type      text not null check (service_type in ('qid_renewal', 'passport_renewal', 'residence_permit_renewal', 'work_permit',
                      'visa', 'health_card_renewal', 'cr_renewal', 'trade_licence_renewal', 'establishment_card_renewal', 'other')),
  document_id       uuid,
  employee_id       uuid,
  status            text not null default 'new'
                      check (status in ('new', 'awaiting_documents', 'in_progress', 'submitted', 'completed', 'cancelled')),
  assignee_user_id  uuid references app_user(id),
  due_on            date,
  version           int not null default 1 check (version > 0),
  created_by        uuid not null references app_user(id),
  created_at        timestamptz not null default now(),
  updated_by        uuid references app_user(id),
  updated_at        timestamptz not null default now(),
  closed_at         timestamptz,
  check (agency_org_id is null or agency_org_id <> org_id),
  check ((status in ('completed', 'cancelled')) = (closed_at is not null)),
  foreign key (document_id, org_id) references document (id, org_id),
  foreign key (employee_id, org_id) references employee (id, org_id),
  unique (id, org_id)
);
create unique index service_case_ref on service_case (coalesce(agency_org_id, org_id), ref_no);
create index service_case_org_status on service_case (org_id, status);
create index service_case_agency_status on service_case (agency_org_id, status) where agency_org_id is not null;

-- Per-handler yearly counter for reference numbers (CASE-2026-0001).
create table case_counter (
  org_id  uuid not null references organisation(id) on delete cascade,
  year    int not null check (year between 2000 and 2999),
  last    int not null check (last > 0),
  primary key (org_id, year)
);

-- Visible to the client company (all cases about it), and to the handling agency while — and only
-- while — its delegation with the renewals scope is active. Never in a delegated session.
create function app_case_visible(p_org uuid, p_agency uuid) returns boolean
  language sql stable set search_path = public as $$
  select app_current_delegation() is null and (
           p_org = app_current_org()
        or (p_agency = app_current_org() and app_delegation_active(p_agency, p_org, 'renewals')))
$$;
-- Only the handler may change a case: the agency (while delegated) or, for in-house cases, the company.
create function app_case_handler(p_org uuid, p_agency uuid) returns boolean
  language sql stable set search_path = public as $$
  select app_current_delegation() is null and (
           (p_agency is null and p_org = app_current_org())
        or (p_agency = app_current_org() and app_delegation_active(p_agency, p_org, 'renewals')))
$$;
grant execute on function app_case_visible(uuid, uuid), app_case_handler(uuid, uuid) to saqrih_app;

-- Checklist items, owned by the case.
create table case_checklist_item (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null,
  case_id    uuid not null,
  label      text not null check (length(label) between 1 and 200),
  position   int not null check (position >= 0),
  done_at    timestamptz,
  done_by    uuid references app_user(id),
  foreign key (case_id, org_id) references service_case (id, org_id) on delete cascade
);
create index case_checklist_case on case_checklist_item (case_id, position);

-- Append-only timeline. 'internal' events are visible only to the organisation that wrote them, so an
-- agency's internal notes never reach the client and the reverse.
create table case_event (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null,
  case_id        uuid not null,
  actor_user_id  uuid references app_user(id),
  actor_org_id   uuid not null references organisation(id),
  kind           text not null check (kind in ('created', 'status', 'comment', 'assigned', 'checklist', 'updated',
                   'quote_sent', 'quote_approved', 'quote_rejected', 'quote_withdrawn', 'document_renewed')),
  visibility     text not null check (visibility in ('internal', 'shared')),
  payload        jsonb not null default '{}',
  created_at     timestamptz not null default now(),
  foreign key (case_id, org_id) references service_case (id, org_id) on delete cascade
);
create index case_event_case on case_event (case_id, created_at);

-- Quotes from the handling agency; the client company approves or rejects. Agency and government fees
-- are kept separate (plan: "fees (agency / government kept separate)").
create table case_quote (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null,
  case_id         uuid not null,
  agency_org_id   uuid not null references organisation(id),
  agency_fee      numeric(12, 2) not null check (agency_fee >= 0),
  government_fee  numeric(12, 2) not null check (government_fee >= 0),
  currency        text not null default 'QAR' check (currency = 'QAR'),
  note            text check (length(note) <= 1000),
  status          text not null default 'sent' check (status in ('sent', 'approved', 'rejected', 'withdrawn')),
  sent_by         uuid not null references app_user(id),
  sent_at         timestamptz not null default now(),
  decided_by      uuid references app_user(id),
  decided_at      timestamptz,
  foreign key (case_id, org_id) references service_case (id, org_id) on delete cascade
);
create unique index case_quote_one_open on case_quote (case_id) where status = 'sent';

-- ---------------------------------------------------------------------------
-- RLS for case tables
-- ---------------------------------------------------------------------------
alter table service_case        enable row level security;
alter table case_counter        enable row level security;
alter table case_checklist_item enable row level security;
alter table case_event          enable row level security;
alter table case_quote          enable row level security;

create policy service_case_read on service_case for select using (app_case_visible(org_id, agency_org_id));
create policy service_case_insert on service_case for insert with check (app_case_handler(org_id, agency_org_id));
create policy service_case_update on service_case for update
  using (app_case_handler(org_id, agency_org_id)) with check (app_case_handler(org_id, agency_org_id));

create policy case_counter_org on case_counter for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);

create policy case_checklist_read on case_checklist_item for select
  using (exists (select 1 from service_case c where c.id = case_id and c.org_id = case_checklist_item.org_id));
create policy case_checklist_write on case_checklist_item for insert
  with check (exists (select 1 from service_case c where c.id = case_id and c.org_id = case_checklist_item.org_id
                        and app_case_handler(c.org_id, c.agency_org_id)));
create policy case_checklist_update on case_checklist_item for update
  using (exists (select 1 from service_case c where c.id = case_id and c.org_id = case_checklist_item.org_id
                   and app_case_handler(c.org_id, c.agency_org_id)));

create policy case_event_read on case_event for select
  using ((visibility = 'shared' or actor_org_id = app_current_org())
         and exists (select 1 from service_case c where c.id = case_id and c.org_id = case_event.org_id));
create policy case_event_insert on case_event for insert
  with check (actor_org_id = app_current_org()
              and exists (select 1 from service_case c where c.id = case_id and c.org_id = case_event.org_id));

create policy case_quote_read on case_quote for select
  using (exists (select 1 from service_case c where c.id = case_id and c.org_id = case_quote.org_id));
-- Agency sends (and withdraws); the client company decides.
create policy case_quote_insert on case_quote for insert
  with check (agency_org_id = app_current_org()
              and exists (select 1 from service_case c where c.id = case_id and c.org_id = case_quote.org_id
                            and c.agency_org_id = case_quote.agency_org_id and app_case_handler(c.org_id, c.agency_org_id)));
create policy case_quote_update on case_quote for update
  using (exists (select 1 from service_case c where c.id = case_id and c.org_id = case_quote.org_id)
         and (agency_org_id = app_current_org() or org_id = app_current_org()));

grant select, insert, update on service_case, case_counter, case_checklist_item, case_quote to saqrih_app;
grant select, insert on case_event to saqrih_app;
