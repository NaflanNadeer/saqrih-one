-- M8 employee self-service: a worker signs in to see their own employee record and documents, and reports
-- a renewal for HR to accept or reject. Defence in depth (ADR-018): the API checks the self.* permissions,
-- and these RESTRICTIVE policies make the database itself refuse anything else to a self-service member,
-- whatever the query.

-- The employee record a user may see as themselves (one per organisation).
alter table employee add column user_id uuid references app_user(id) on delete set null;
create unique index employee_self_user on employee (org_id, user_id) where user_id is not null;
-- HR invites the employee by email; the link to a user is made when that invitation is accepted at sign-in
-- (with the identity provider, ADR-004). Until then the employee shows "invited".
alter table employee add column self_invite_email text check (self_invite_email = lower(self_invite_email) and length(self_invite_email) between 3 and 254);
create unique index employee_self_invite on employee (org_id, self_invite_email) where self_invite_email is not null;

-- True when the current user's active membership in the current org has the employee_self role. SECURITY
-- DEFINER so the check does not depend on what the member may read; it only answers yes/no for the caller.
create function app_self_only() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from membership m join role r on r.id = m.role_id
     where m.org_id = app_current_org() and m.user_id = app_current_user() and m.status = 'active' and r.key = 'employee_self'
  )
$$;
revoke all on function app_self_only() from public;
grant execute on function app_self_only() to saqrih_app;

-- Performance: every call below is wrapped as (select f()), which Postgres evaluates ONCE per statement (an
-- InitPlan) instead of once per row. For everyone except a self-service member the RESTRICTIVE check is then a
-- constant true and costs nothing; without this, 10,000-row reminder runs slowed from minutes to hours.

-- Their own employee row only, read-only.
create policy employee_self_only on employee as restrictive for all
  using (not (select app_self_only()) or user_id = (select app_current_user()))
  with check (not (select app_self_only()));

-- Documents of their own employee row only, read-only (renewals go through renewal_submission).
create policy document_self_only on document as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only()));

-- Nothing else that is company data: files, imports, structure, cases, required-document rules.
create policy attachment_not_self on attachment as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy import_batch_not_self on import_batch as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy import_row_not_self on import_row as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy branch_not_self on branch as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy department_not_self on department as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy service_case_not_self on service_case as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy case_event_not_self on case_event as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy case_quote_not_self on case_quote as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy case_checklist_not_self on case_checklist_item as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy document_requirement_not_self on document_requirement as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));

-- A worker's report that a document was renewed, for HR to accept (which updates the document) or reject.
create table renewal_submission (
  id              uuid primary key,
  org_id          uuid not null references organisation(id) on delete cascade,
  document_id     uuid not null,
  employee_id     uuid not null,
  submitted_by    uuid not null references app_user(id),
  new_expires_on  date not null,
  note            text check (length(note) between 1 and 500),
  status          text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  reviewed_by     uuid references app_user(id),
  reviewed_at     timestamptz,
  reason          text check (length(reason) between 1 and 500),
  created_at      timestamptz not null default now(),
  foreign key (document_id, org_id) references document (id, org_id) on delete cascade,
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade,
  check ((status = 'pending') = (reviewed_at is null)),
  check (status <> 'rejected' or reason is not null),
  unique (id, org_id)
);
-- At most one open report per document.
create unique index renewal_submission_one_pending on renewal_submission (document_id) where status = 'pending';
create index renewal_submission_org_status on renewal_submission (org_id, status, created_at desc);

alter table renewal_submission enable row level security;
create policy renewal_submission_org on renewal_submission for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null);
-- A self-service member sees only their own reports and may only create pending ones as themselves.
create policy renewal_submission_self on renewal_submission as restrictive for all
  using (not (select app_self_only()) or submitted_by = (select app_current_user()))
  with check (not (select app_self_only()) or (submitted_by = (select app_current_user()) and status = 'pending'));
grant select, insert, update on renewal_submission to saqrih_app;

-- In-app notifications for the new events.
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('document.expiry', 'case.update', 'renewal.submitted', 'renewal.reviewed'));
alter table notification add column renewal_submission_id uuid;
alter table notification add constraint notification_renewal_fk
  foreign key (renewal_submission_id, org_id) references renewal_submission (id, org_id) on delete cascade;
alter table notification add constraint notification_renewal_user unique (renewal_submission_id, user_id, kind);
