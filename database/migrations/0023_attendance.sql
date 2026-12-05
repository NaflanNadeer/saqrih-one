-- M12.5: attendance. Workers clock in and out; HR corrects with a reason and approves each month's overtime.
-- Time only: no location and no biometrics are collected.

create table attendance_entry (
  id           uuid primary key,
  org_id       uuid not null references organisation(id) on delete cascade,
  employee_id  uuid not null,
  starts_at    timestamptz not null,
  ends_at      timestamptz,
  source       text not null check (source in ('clock', 'hr')),
  created_by   uuid not null references app_user(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (ends_at is null or (ends_at >= starts_at and ends_at - starts_at <= interval '24 hours')),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade,
  unique (id, org_id)
);
create index attendance_entry_org on attendance_entry (org_id, starts_at);
create index attendance_entry_employee on attendance_entry (employee_id, starts_at);
-- At most one open entry (clocked in, not yet out) per person.
create unique index attendance_entry_open on attendance_entry (employee_id) where ends_at is null;

-- Every correction HR makes, with the reason. Never changed or deleted.
create table attendance_change (
  id          uuid primary key,
  org_id      uuid not null references organisation(id) on delete cascade,
  entry_id    uuid not null,
  changed_by  uuid not null references app_user(id),
  old_starts  timestamptz,
  old_ends    timestamptz,
  new_starts  timestamptz not null,
  new_ends    timestamptz not null,
  reason      text not null check (length(reason) between 1 and 300),
  created_at  timestamptz not null default now(),
  foreign key (entry_id, org_id) references attendance_entry (id, org_id) on delete cascade
);
create index attendance_change_entry on attendance_change (entry_id);

-- An approved month: its entries are locked, and its overtime goes to payroll. Reopening deletes the row (audited).
create table attendance_month (
  employee_id       uuid not null,
  org_id            uuid not null references organisation(id) on delete cascade,
  month             text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  worked_minutes    int not null check (worked_minutes >= 0),
  overtime_minutes  int not null check (overtime_minutes >= 0),
  approved_by       uuid not null references app_user(id),
  approved_at       timestamptz not null default now(),
  primary key (employee_id, month),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);

alter table attendance_entry enable row level security;
alter table attendance_change enable row level security;
alter table attendance_month enable row level security;
create policy attendance_entry_company on attendance_entry for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
create policy attendance_change_company on attendance_change for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null and changed_by = app_current_user());
create policy attendance_month_company on attendance_month for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null and approved_by = app_current_user());

-- A self-service member: their own entries; they only clock in and out. No corrections, no approvals.
create policy attendance_entry_self on attendance_entry as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only())
    or (source = 'clock' and created_by = (select app_current_user()) and employee_id in (select e.id from employee e where e.user_id = (select app_current_user()))));
create policy attendance_entry_self_update on attendance_entry as restrictive for update
  using (not (select app_self_only()) or ends_at is null) with check (true);
create policy attendance_change_self on attendance_change as restrictive for all using (not (select app_self_only())) with check (not (select app_self_only()));
create policy attendance_month_self on attendance_month as restrictive for all
  using (not (select app_self_only()) or employee_id in (select e.id from employee e where e.user_id = (select app_current_user())))
  with check (not (select app_self_only()));

grant select, insert on attendance_entry, attendance_change, attendance_month to saqrih_app;
grant update (starts_at, ends_at, updated_at) on attendance_entry to saqrih_app;
grant delete on attendance_month to saqrih_app;
