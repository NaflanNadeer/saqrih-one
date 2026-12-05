-- M12.1: leave requests and annual leave balances. The type of leave can reveal health information, so only HR and
-- the worker see it (never agencies, Saqrih support or notifications).

create table leave_request (
  id           uuid primary key,
  org_id       uuid not null references organisation(id) on delete cascade,
  employee_id  uuid not null,
  type         text not null check (type in ('annual', 'sick', 'maternity', 'hajj', 'unpaid', 'other')),
  starts_on    date not null,
  ends_on      date not null,
  -- Calendar days: the law states annual leave in weeks (Art. 79).
  days         int not null generated always as (ends_on - starts_on + 1) stored,
  note         text check (length(note) <= 500),
  status       text not null check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  reason       text check (length(reason) <= 500),
  created_by   uuid not null references app_user(id),
  created_at   timestamptz not null default now(),
  decided_by   uuid references app_user(id),
  decided_at   timestamptz,
  check (ends_on >= starts_on and ends_on < starts_on + 366),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);
create index leave_request_employee on leave_request (org_id, employee_id, starts_on);

-- The balance HR enters once; everything after `opening_on` is calculated.
create table leave_account (
  employee_id   uuid primary key,
  org_id        uuid not null references organisation(id) on delete cascade,
  opening_days  numeric(6, 2) not null check (opening_days between -366 and 366),
  opening_on    date not null,
  contract_days int check (contract_days between 1 and 60),
  updated_by    uuid not null references app_user(id),
  updated_at    timestamptz not null default now(),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);

alter table leave_request enable row level security;
alter table leave_account enable row level security;
create policy leave_request_company on leave_request for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
create policy leave_account_company on leave_account for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
-- A self-service member: their own only. They can ask and withdraw, never approve, and never change a balance.
create policy leave_request_self on leave_request as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only())
    or (status in ('pending', 'cancelled') and decided_by is null and employee_id in (select e.id from employee e where e.user_id = (select app_current_user()))));
create policy leave_account_self on leave_account as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only()));
grant select, insert on leave_request, leave_account to saqrih_app;
grant update (status, reason, decided_by, decided_at) on leave_request to saqrih_app;
grant update on leave_account to saqrih_app;

alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('document.expiry', 'case.update', 'renewal.submitted', 'renewal.reviewed', 'leave.requested', 'leave.decided'));
