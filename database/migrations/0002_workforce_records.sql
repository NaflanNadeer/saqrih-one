-- M2 workforce records: branches, departments, employees, and spreadsheet import batches.
-- Every table is org-owned and RLS-scoped exactly like M1. Composite foreign keys (id, org_id) make it
-- impossible, at the database level, for an employee to reference another org's branch or department,
-- or for an import row to belong to another org's batch.

-- ---------------------------------------------------------------------------
-- Org structure
-- ---------------------------------------------------------------------------
create table branch (
  id          uuid primary key,
  org_id      uuid not null references organisation(id) on delete cascade,
  name        text not null check (length(name) between 1 and 120),
  created_at  timestamptz not null default now(),
  unique (id, org_id)
);
create unique index branch_org_name on branch (org_id, lower(name));

create table department (
  id          uuid primary key,
  org_id      uuid not null references organisation(id) on delete cascade,
  name        text not null check (length(name) between 1 and 120),
  created_at  timestamptz not null default now(),
  unique (id, org_id)
);
create unique index department_org_name on department (org_id, lower(name));

-- ---------------------------------------------------------------------------
-- Import batches (created before employee so employee can reference them)
-- ---------------------------------------------------------------------------
create table import_batch (
  id              uuid primary key,
  org_id          uuid not null references organisation(id) on delete cascade,
  kind            text not null check (kind in ('employees')),
  status          text not null check (status in ('uploaded', 'validated', 'committed', 'rolled_back')),
  file_format     text not null check (file_format in ('csv', 'xlsx')),
  file_name       text check (length(file_name) <= 200),
  file_sha256     bytea not null,
  date1904        boolean not null default false,
  header_row      int not null,
  headers         text[] not null,
  row_count       int not null check (row_count >= 0),
  options         jsonb,
  summary         jsonb,
  created_by      uuid not null references app_user(id),
  created_at      timestamptz not null default now(),
  validated_at    timestamptz,
  committed_by    uuid references app_user(id),
  committed_at    timestamptz,
  rolled_back_by  uuid references app_user(id),
  rolled_back_at  timestamptz,
  unique (id, org_id)
);
create index import_batch_org_created on import_batch (org_id, created_at desc);

-- One row per data line of the sheet. `cells` holds the raw uploaded values only until the batch is
-- committed or rolled back, then it is cleared (data minimisation); outcome columns are kept as history.
create table import_row (
  org_id          uuid not null,
  batch_id        uuid not null,
  row_no          int not null check (row_no > 0),   -- line number in the file, as the user sees it
  cells           text[],
  parsed          jsonb,    -- validated values from the latest preview; what commit writes. Cleared with cells.
  action          text check (action in ('create', 'update', 'skip', 'error')),
  errors          jsonb,
  employee_id     uuid,
  target_version  int,      -- version of the existing employee seen at preview (updates)
  result_version  int,      -- version written by the commit, used to detect later edits before rollback
  previous        jsonb,    -- pre-update values, used only to roll an update back
  primary key (batch_id, row_no),
  foreign key (batch_id, org_id) references import_batch (id, org_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Employees: the employer's record of a worker. Independent of app_user (a worker may never sign in).
-- Identity-document numbers are NOT stored here; they arrive in M3 as encrypted document records.
-- ---------------------------------------------------------------------------
create table employee (
  id               uuid primary key,
  org_id           uuid not null references organisation(id) on delete cascade,
  staff_no         text not null check (staff_no ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$'),
  full_name        text not null check (length(full_name) between 1 and 200),
  nationality      text check (nationality ~ '^[A-Z]{2}$'),
  job_title        text check (length(job_title) between 1 and 120),
  branch_id        uuid,
  department_id    uuid,
  joined_on        date,
  left_on          date,
  status           text not null default 'active' check (status in ('active', 'inactive', 'left')),
  work_email       text check (work_email = lower(work_email) and length(work_email) <= 254),
  phone            text check (phone ~ '^\+?[0-9]{6,15}$'),
  version          int not null default 1 check (version > 0),
  import_batch_id  uuid,
  created_by       uuid references app_user(id),
  created_at       timestamptz not null default now(),
  updated_by       uuid references app_user(id),
  updated_at       timestamptz not null default now(),
  check (left_on is null or joined_on is null or left_on >= joined_on),
  foreign key (branch_id, org_id) references branch (id, org_id),
  foreign key (department_id, org_id) references department (id, org_id),
  foreign key (import_batch_id, org_id) references import_batch (id, org_id)
);
create unique index employee_org_staff_no on employee (org_id, lower(staff_no));
create index employee_org_name on employee (org_id, lower(full_name));
create index employee_org_branch on employee (org_id, branch_id);
create index employee_org_department on employee (org_id, department_id);

-- ---------------------------------------------------------------------------
-- Row-level security: everything is visible and writable only inside the current org.
-- ---------------------------------------------------------------------------
alter table branch       enable row level security;
alter table department   enable row level security;
alter table import_batch enable row level security;
alter table import_row   enable row level security;
alter table employee     enable row level security;

create policy branch_org on branch for all
  using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy department_org on department for all
  using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy import_batch_org on import_batch for all
  using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy import_row_org on import_row for all
  using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy employee_org on employee for all
  using (org_id = app_current_org()) with check (org_id = app_current_org());

-- ---------------------------------------------------------------------------
-- Grants. Branches and departments are never deleted by the app in M2 (employees reference them).
-- Employee DELETE exists only so an import rollback can remove the rows that import created.
-- ---------------------------------------------------------------------------
grant select, insert on branch, department to saqrih_app;
grant select, insert, update on import_batch to saqrih_app;
grant select, insert, update on import_row to saqrih_app;
grant select, insert, update, delete on employee to saqrih_app;
