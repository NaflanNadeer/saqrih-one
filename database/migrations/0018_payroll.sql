-- M11.1: salary details, monthly payrolls and the WPS file. Amounts are whole dirhams (1 QAR = 100).
-- Bank accounts and the finished file are encrypted by the API (C4 data).

create table payroll_employer (
  org_id        uuid primary key references organisation(id) on delete cascade,
  employer_eid  text not null check (employer_eid ~ '^[0-9]{7,8}$'),
  payer_eid     text not null check (payer_eid ~ '^[0-9]{7,8}$'),
  payer_bank    text not null check (payer_bank ~ '^[A-Z]{3}$'),
  iban_enc      bytea not null,
  iban_last4    text not null,
  updated_by    uuid not null references app_user(id),
  updated_at    timestamptz not null default now()
);

create table employee_pay (
  employee_id   uuid primary key,
  org_id        uuid not null references organisation(id) on delete cascade,
  basic         int not null check (basic > 0),
  housing       int not null default 0 check (housing >= 0),
  food          int not null default 0 check (food >= 0),
  transport     int not null default 0 check (transport >= 0),
  bank          text not null check (bank ~ '^[A-Z]{3}$'),
  account_enc   bytea not null,
  account_last4 text not null,
  updated_by    uuid not null references app_user(id),
  updated_at    timestamptz not null default now(),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);
create index employee_pay_org on employee_pay (org_id);

create table payroll (
  id          uuid primary key,
  org_id      uuid not null references organisation(id) on delete cascade,
  month       text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Everyone who entered amounts. None of them may approve it.
  editors     uuid[] not null,
  created_at  timestamptz not null default now(),
  unique (org_id, month),
  unique (id, org_id)
);

create table payroll_line (
  payroll_id      uuid not null,
  employee_id     uuid not null,
  org_id          uuid not null references organisation(id) on delete cascade,
  included        boolean not null default true,
  days            int not null default 30 check (days between 0 and 999),
  basic           int not null check (basic > 0),
  housing         int not null check (housing >= 0),
  food            int not null check (food >= 0),
  transport       int not null check (transport >= 0),
  overtime        int not null default 0 check (overtime >= 0),
  overtime_hours  int not null default 0 check (overtime_hours between 0 and 99999),
  other_income    int not null default 0 check (other_income >= 0),
  deductions      int not null default 0 check (deductions >= 0),
  deduction_code  text check (deduction_code in ('01', '02', '03', '04', '99')),
  payment_type    text check (length(payment_type) <= 50),
  notes           text check (length(notes) <= 300),
  primary key (payroll_id, employee_id),
  foreign key (payroll_id, org_id) references payroll (id, org_id) on delete cascade,
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);

-- One row per approval, kept for good: the exact file that was approved. Reopening a payroll withdraws it.
create table payroll_file (
  id             uuid primary key,
  payroll_id     uuid not null,
  org_id         uuid not null references organisation(id) on delete cascade,
  file_name      text not null,
  content_enc    bytea not null,
  records        int not null,
  total          bigint not null,
  approved_by    uuid not null references app_user(id),
  approved_at    timestamptz not null default now(),
  downloaded_at  timestamptz,
  withdrawn_by   uuid references app_user(id),
  withdrawn_at   timestamptz,
  foreign key (payroll_id, org_id) references payroll (id, org_id) on delete cascade,
  unique (org_id, file_name)
);
create unique index payroll_file_current on payroll_file (payroll_id) where withdrawn_at is null;

-- Company members only: never a worker using self-service, an agency or Saqrih support.
do $$
declare t text;
begin
  foreach t in array array['payroll_employer', 'employee_pay', 'payroll', 'payroll_line', 'payroll_file'] loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy %I on %I for all using (org_id = app_current_org() and app_current_delegation() is null and not (select app_self_only()))
         with check (org_id = app_current_org() and app_current_delegation() is null and not (select app_self_only()))', t || '_company', t);
  end loop;
end $$;
grant select, insert, update on payroll_employer, employee_pay, payroll, payroll_line to saqrih_app;
grant select, insert on payroll_file to saqrih_app;
grant update (downloaded_at, withdrawn_by, withdrawn_at) on payroll_file to saqrih_app;

-- An approved payroll cannot change, whatever the application does.
create function payroll_line_locked() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from payroll_file where payroll_id = new.payroll_id and withdrawn_at is null) then
    raise exception 'payroll is approved' using errcode = '55006';
  end if;
  return new;
end $$;
create trigger payroll_line_locked before insert or update on payroll_line for each row execute function payroll_line_locked();
