-- M12.2: workers ask HR for letters, certificates and help. HR and that worker only: never agencies or Saqrih support.

create table staff_request (
  id           uuid primary key,
  org_id       uuid not null references organisation(id) on delete cascade,
  employee_id  uuid not null,
  type         text not null check (type in ('salary_certificate', 'employment_certificate', 'experience_letter', 'contract_copy', 'renewal_help',
                                             'document_correction', 'reimbursement', 'payroll_query', 'other')),
  urgent       boolean not null default false,
  status       text not null default 'open' check (status in ('open', 'in_progress', 'done', 'declined', 'withdrawn')),
  assigned_to  uuid references app_user(id),
  due_on       date,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade,
  unique (id, org_id)
);
create index staff_request_org on staff_request (org_id, status, created_at);

-- The timeline. Rows are never changed or deleted.
create table staff_request_event (
  id          uuid primary key,
  org_id      uuid not null references organisation(id) on delete cascade,
  request_id  uuid not null,
  actor_id    uuid not null references app_user(id),
  status      text check (status in ('open', 'in_progress', 'done', 'declined', 'withdrawn')),
  body        text check (length(body) between 1 and 2000),
  created_at  timestamptz not null default now(),
  check (status is not null or body is not null),
  foreign key (request_id, org_id) references staff_request (id, org_id) on delete cascade
);
create index staff_request_event_request on staff_request_event (request_id, created_at);

-- A file belongs to a document or to a request.
alter table attachment alter column document_id drop not null;
alter table attachment add column staff_request_id uuid;
alter table attachment add constraint attachment_request_fk foreign key (staff_request_id, org_id) references staff_request (id, org_id) on delete cascade;
alter table attachment add constraint attachment_one_subject check ((document_id is null) <> (staff_request_id is null));
create index attachment_request on attachment (staff_request_id) where staff_request_id is not null;

alter table staff_request enable row level security;
alter table staff_request_event enable row level security;
create policy staff_request_company on staff_request for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
create policy staff_request_event_company on staff_request_event for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null and actor_id = app_current_user());
create policy attachment_request_company on attachment as restrictive for all
  using (staff_request_id is null or app_current_delegation() is null) with check (staff_request_id is null or app_current_delegation() is null);

-- A self-service member: their own requests. They can open and withdraw, never handle or close.
create policy staff_request_self on staff_request as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only())
    or (status in ('open', 'withdrawn') and employee_id in (select e.id from employee e where e.user_id = (select app_current_user()))));
create policy staff_request_event_self on staff_request_event as restrictive for all
  using (not (select app_self_only()) or request_id in (select r.id from staff_request r))
  with check (not (select app_self_only()) or (request_id in (select r.id from staff_request r) and coalesce(status, 'open') in ('open', 'withdrawn')));
drop policy attachment_self_only on attachment;
create policy attachment_self_only on attachment as restrictive for all
  using (not (select app_self_only())
         or renewal_submission_id in (select rs.id from renewal_submission rs where rs.submitted_by = (select app_current_user()))
         or staff_request_id in (select r.id from staff_request r))
  with check (not (select app_self_only())
         or renewal_submission_id in (select rs.id from renewal_submission rs where rs.submitted_by = (select app_current_user()) and rs.status = 'pending')
         or staff_request_id in (select r.id from staff_request r where r.status in ('open', 'in_progress')));

grant select, insert on staff_request, staff_request_event to saqrih_app;
grant update (status, assigned_to, due_on, updated_at) on staff_request to saqrih_app;

alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('document.expiry', 'case.update', 'renewal.submitted', 'renewal.reviewed', 'leave.requested', 'leave.decided', 'request.update'));
