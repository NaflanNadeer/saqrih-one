-- M3 documents and reminders: document types, documents (encrypted numbers), attachments, reminder
-- schedule, in-app notifications, email outbox, and a Postgres job queue (ADR-005 as amended in M3).
-- All tables are org-owned and RLS-scoped. Cross-tenant work (claiming due jobs and reminders,
-- retention) goes only through the small SECURITY DEFINER functions at the end of this file.

-- ---------------------------------------------------------------------------
-- Document types. Built-in rows (org_id NULL) are reference data installed here, not by the seed.
-- Reminder offsets are days before expiry; 0 = the expiry day.
-- ---------------------------------------------------------------------------
create table document_type (
  id                uuid primary key,
  org_id            uuid references organisation(id) on delete cascade,
  code              text not null check (code ~ '^[A-Z][A-Z0-9_]{1,40}$'),
  name              text not null check (length(name) between 1 and 120),
  subject           text not null check (subject in ('employee', 'organisation')),
  has_number        boolean not null default true,
  reminder_offsets  int[] not null check (
                      cardinality(reminder_offsets) between 1 and 12
                      and 0 <= all(reminder_offsets) and 365 >= all(reminder_offsets)),
  built_in          boolean not null default false,
  check (built_in = (org_id is null))
);
create unique index document_type_builtin_code on document_type (code) where org_id is null;
create unique index document_type_org_code on document_type (org_id, code) where org_id is not null;

insert into document_type (id, org_id, code, name, subject, has_number, reminder_offsets, built_in) values
  ('0d0c0000-0000-7000-8000-000000000001', null, 'QID',                 'Qatar ID',                      'employee',     true,  '{90,60,30,15,7,1,0}', true),
  ('0d0c0000-0000-7000-8000-000000000002', null, 'PASSPORT',            'Passport',                      'employee',     true,  '{180,90,60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-000000000003', null, 'RESIDENCE_PERMIT',    'Residence permit',              'employee',     true,  '{90,60,30,15,7,1,0}', true),
  ('0d0c0000-0000-7000-8000-000000000004', null, 'WORK_PERMIT',         'Work permit',                   'employee',     true,  '{90,60,30,15,7,1,0}', true),
  ('0d0c0000-0000-7000-8000-000000000005', null, 'VISA',                'Visa',                          'employee',     true,  '{60,30,15,7,1,0}', true),
  ('0d0c0000-0000-7000-8000-000000000006', null, 'HEALTH_CARD',         'Health card',                   'employee',     true,  '{60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-000000000007', null, 'DRIVING_LICENCE',     'Driving licence',               'employee',     true,  '{60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-000000000008', null, 'EMPLOYMENT_CONTRACT', 'Employment contract',           'employee',     false, '{90,60,30,15,0}', true),
  ('0d0c0000-0000-7000-8000-000000000009', null, 'CR',                  'Commercial Registration',       'organisation', true,  '{90,60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-00000000000a', null, 'TRADE_LICENCE',       'Trade licence',                 'organisation', true,  '{90,60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-00000000000b', null, 'ESTABLISHMENT_CARD',  'Establishment card',            'organisation', true,  '{90,60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-00000000000c', null, 'CIVIL_DEFENCE',       'Civil Defence approval',        'organisation', true,  '{90,60,30,15,0}', true),
  ('0d0c0000-0000-7000-8000-00000000000d', null, 'INSURANCE_POLICY',    'Insurance policy',              'organisation', true,  '{60,30,15,7,0}', true),
  ('0d0c0000-0000-7000-8000-00000000000e', null, 'TENANCY_CONTRACT',    'Tenancy contract',              'organisation', false, '{90,60,30,0}', true);

-- ---------------------------------------------------------------------------
-- Documents. One table for employee and organisation documents. The document NUMBER is C4: stored
-- only as AES-256-GCM ciphertext (per-tenant key), plus an HMAC blind index for duplicate detection
-- and the last 4 characters for masked display. Plaintext numbers never reach the database.
-- ---------------------------------------------------------------------------
-- Composite-key target so a document can never point at another org's employee.
alter table employee add constraint employee_id_org_unique unique (id, org_id);

create table document (
  id                 uuid primary key,
  org_id             uuid not null references organisation(id) on delete cascade,
  type_id            uuid not null references document_type(id),
  employee_id        uuid,
  number_enc         bytea,
  number_index       bytea,
  number_last4       text check (number_last4 ~ '^[A-Z0-9]{1,4}$'),
  issued_on          date,
  expires_on         date,
  issuing_authority  text check (length(issuing_authority) between 1 and 120),
  source             text not null default 'employer' check (source in ('employer', 'agency', 'self')),
  archived_at        timestamptz,
  version            int not null default 1 check (version > 0),
  created_by         uuid references app_user(id),
  created_at         timestamptz not null default now(),
  updated_by         uuid references app_user(id),
  updated_at         timestamptz not null default now(),
  check (expires_on is null or issued_on is null or expires_on >= issued_on),
  check ((number_enc is null) = (number_index is null) and (number_enc is null) = (number_last4 is null)),
  foreign key (employee_id, org_id) references employee (id, org_id),
  unique (id, org_id)
);
create unique index document_number_unique on document (org_id, type_id, number_index)
  where number_index is not null and archived_at is null;
create index document_org_expires on document (org_id, expires_on) where archived_at is null;
create index document_org_employee on document (org_id, employee_id);

-- Subject consistency and type visibility. Runs as the caller, so a type from another org is invisible
-- under RLS and is rejected exactly like a missing one.
create function document_check_subject() returns trigger language plpgsql as $$
declare
  t record;
begin
  select subject, has_number, org_id into t from document_type where id = new.type_id;
  if not found or (t.org_id is not null and t.org_id <> new.org_id) then
    raise exception 'document type not available' using errcode = '23503', constraint = 'document_type_id_fkey';
  end if;
  if (t.subject = 'employee') <> (new.employee_id is not null) then
    raise exception 'document subject does not match its type' using errcode = '23514', constraint = 'document_subject_check';
  end if;
  if not t.has_number and new.number_enc is not null then
    raise exception 'this document type has no number' using errcode = '23514', constraint = 'document_number_check';
  end if;
  return new;
end $$;
create trigger document_check_subject_trg before insert or update of type_id, employee_id, number_enc on document
  for each row execute function document_check_subject();

-- ---------------------------------------------------------------------------
-- Attachments: encrypted blobs in private storage, quarantined until scanned clean.
-- ---------------------------------------------------------------------------
create table attachment (
  id            uuid primary key,
  org_id        uuid not null,
  document_id   uuid not null,
  storage_key   text not null unique check (storage_key ~ '^org/[0-9a-f-]{36}/att/[0-9a-f-]{36}$'),
  file_name     text check (length(file_name) <= 200),
  content_type  text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes    int not null check (size_bytes between 1 and 10485760),
  sha256        bytea not null,
  scan_status   text not null default 'pending' check (scan_status in ('pending', 'clean', 'infected', 'error')),
  scanner       text,
  scanned_at    timestamptz,
  uploaded_by   uuid not null references app_user(id),
  created_at    timestamptz not null default now(),
  foreign key (document_id, org_id) references document (id, org_id) on delete cascade,
  unique (id, org_id)
);
create index attachment_document on attachment (org_id, document_id);

-- ---------------------------------------------------------------------------
-- Reminder schedule. One row per (document, expiry date, offset): the unique key is the dedupe key,
-- so re-planning never duplicates a reminder, and a changed expiry date produces new keys.
-- ---------------------------------------------------------------------------
create table reminder (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null,
  document_id      uuid not null,
  expires_on       date not null,
  offset_days      int not null,
  due_on           date not null,
  due_at           timestamptz not null,
  status           text not null default 'pending'
                     check (status in ('pending', 'processing', 'sent', 'no_recipients', 'cancelled')),
  attempts         int not null default 0,
  claimed_at       timestamptz,
  sent_at          timestamptz,
  recipient_count  int,
  cancelled_at     timestamptz,
  cancel_reason    text check (cancel_reason in ('expiry_changed', 'archived', 'document_changed')),
  created_at       timestamptz not null default now(),
  foreign key (document_id, org_id) references document (id, org_id) on delete cascade,
  unique (document_id, expires_on, offset_days),
  unique (id, org_id)
);
create index reminder_due on reminder (due_at) where status in ('pending', 'processing');
create index reminder_document on reminder (org_id, document_id);

-- ---------------------------------------------------------------------------
-- Notifications (in-app) and email outbox. Neither ever contains a document number.
-- ---------------------------------------------------------------------------
create table notification (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organisation(id) on delete cascade,
  user_id      uuid not null references app_user(id) on delete cascade,
  kind         text not null check (kind in ('document.expiry')),
  reminder_id  uuid,
  document_id  uuid,
  data         jsonb not null,
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  foreign key (reminder_id, org_id) references reminder (id, org_id) on delete cascade,
  unique (reminder_id, user_id)
);
create index notification_user on notification (org_id, user_id, created_at desc);

create table email_message (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references organisation(id) on delete cascade,
  user_id              uuid not null references app_user(id) on delete cascade,
  to_address           text not null,
  template             text not null check (template in ('document_expiry')),
  locale               text not null default 'en',
  data                 jsonb not null,
  reminder_id          uuid,
  -- captured = recorded by the development provider and NOT sent; accepted = provider took it.
  -- "delivered" is only ever set from a provider delivery event (not implemented in M3).
  status               text not null default 'queued' check (status in ('queued', 'captured', 'accepted', 'failed')),
  provider             text,
  provider_message_id  text,
  attempts             int not null default 0,
  last_error           text,
  created_at           timestamptz not null default now(),
  sent_at              timestamptz,
  foreign key (reminder_id, org_id) references reminder (id, org_id) on delete cascade,
  unique (reminder_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Job queue. Postgres is the source of truth and, in M3, also the transport: workers claim rows with
-- FOR UPDATE SKIP LOCKED. A crashed worker's lock expires and the job is retried. Retries back off
-- exponentially; after max_attempts a job is 'dead' (the dead-letter state).
-- ---------------------------------------------------------------------------
create table job (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references organisation(id) on delete cascade,
  kind             text not null check (kind ~ '^[a-z]+\.[a-z_]+$'),
  payload          jsonb not null default '{}',
  idempotency_key  text not null check (length(idempotency_key) between 1 and 200),
  status           text not null default 'queued' check (status in ('queued', 'running', 'done', 'dead')),
  attempts         int not null default 0,
  max_attempts     int not null default 5 check (max_attempts between 1 and 20),
  run_after        timestamptz not null default now(),
  locked_until     timestamptz,
  last_error       text check (length(last_error) <= 200),
  created_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (org_id, idempotency_key)
);
create index job_ready on job (run_after) where status in ('queued', 'running');

-- ---------------------------------------------------------------------------
-- Reminder planning. Called in the same transaction as every document insert/update (and by the
-- seed). Runs as the caller, under RLS. Idempotent: safe to call any number of times.
-- ---------------------------------------------------------------------------
create function app_plan_reminders(p_document uuid, p_today date) returns void
  language plpgsql set search_path = public as $$
declare
  d record;
  off int;
  due date;
  planned int := 0;
begin
  select doc.id, doc.org_id, doc.expires_on, doc.archived_at, t.reminder_offsets
    into d
    from document doc join document_type t on t.id = doc.type_id
   where doc.id = p_document;
  if not found then return; end if;

  update reminder
     set status = 'cancelled', cancelled_at = now(),
         cancel_reason = case when d.archived_at is not null then 'archived' else 'expiry_changed' end
   where document_id = p_document and status = 'pending'
     and (d.archived_at is not null or d.expires_on is null or expires_on <> d.expires_on);

  if d.archived_at is not null or d.expires_on is null then return; end if;

  foreach off in array d.reminder_offsets loop
    due := d.expires_on - off;
    if due >= p_today then
      insert into reminder (org_id, document_id, expires_on, offset_days, due_on, due_at)
      values (d.org_id, d.id, d.expires_on, off, due, (due + time '08:00') at time zone 'Asia/Qatar')
      on conflict (document_id, expires_on, offset_days) do nothing;
      planned := planned + 1;
    end if;
  end loop;

  -- Already past every planned point (e.g. recorded 3 days before expiry, or already expired):
  -- one reminder today so the document is never silently unscheduled.
  if planned = 0 then
    insert into reminder (org_id, document_id, expires_on, offset_days, due_on, due_at)
    values (d.org_id, d.id, d.expires_on, d.expires_on - p_today, p_today, (p_today + time '08:00') at time zone 'Asia/Qatar')
    on conflict (document_id, expires_on, offset_days) do nothing;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Cross-tenant worker entry points (SECURITY DEFINER, fixed search_path). They return only ids, kinds
-- and payloads; all real work then runs in a tenant-scoped transaction with app.org_id set.
-- ---------------------------------------------------------------------------
create function app_claim_jobs(p_now timestamptz, p_limit int)
  returns table (id uuid, org_id uuid, kind text, payload jsonb, attempts int, max_attempts int)
  language sql security definer set search_path = public as $$
  update job j
     set status = 'running', attempts = j.attempts + 1, locked_until = p_now + interval '5 minutes'
   where j.id in (
     select x.id from job x
      where (x.status = 'queued' and x.run_after <= p_now) or (x.status = 'running' and x.locked_until < p_now)
      order by x.run_after
      limit least(p_limit, 100)
      for update skip locked)
  returning j.id, j.org_id, j.kind, j.payload, j.attempts, j.max_attempts
$$;

create function app_claim_due_reminders(p_now timestamptz, p_limit int)
  returns table (id uuid, org_id uuid)
  language sql security definer set search_path = public as $$
  update reminder r
     set status = 'processing', claimed_at = p_now, attempts = r.attempts + 1
   where r.id in (
     select x.id from reminder x
      where (x.status = 'pending' and x.due_at <= p_now)
         or (x.status = 'processing' and x.claimed_at < p_now - interval '10 minutes')
      order by x.due_at
      limit least(p_limit, 500)
      for update skip locked)
  returning r.id, r.org_id
$$;

-- Retention: raw cells of imports that were never committed are cleared after the cut-off.
create function app_purge_stale_import_cells(p_before timestamptz) returns int
  language sql security definer set search_path = public as $$
  with purged as (
    update import_row r set cells = null, parsed = null
      from import_batch b
     where b.id = r.batch_id and b.org_id = r.org_id
       and b.status in ('uploaded', 'validated') and b.created_at < p_before
       and (r.cells is not null or r.parsed is not null)
    returning 1)
  select count(*)::int from purged
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table document_type enable row level security;
alter table document      enable row level security;
alter table attachment    enable row level security;
alter table reminder      enable row level security;
alter table notification  enable row level security;
alter table email_message enable row level security;
alter table job           enable row level security;

create policy document_type_read on document_type for select using (org_id is null or org_id = app_current_org());
create policy document_org on document for all using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy attachment_org on attachment for all using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy reminder_org on reminder for all using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy email_message_org on email_message for all using (org_id = app_current_org()) with check (org_id = app_current_org());
create policy job_org on job for all using (org_id = app_current_org()) with check (org_id = app_current_org());
-- A user sees and updates only their own notifications; the worker inserts them for recipients.
create policy notification_read on notification for select using (org_id = app_current_org() and user_id = app_current_user());
create policy notification_update on notification for update
  using (org_id = app_current_org() and user_id = app_current_user())
  with check (org_id = app_current_org() and user_id = app_current_user());
create policy notification_insert on notification for insert with check (org_id = app_current_org());

-- ---------------------------------------------------------------------------
-- Grants. No DELETE anywhere: documents are archived, reminders cancelled, jobs finished.
-- ---------------------------------------------------------------------------
grant select on document_type to saqrih_app;
grant select, insert, update on document, attachment, reminder, notification, email_message, job to saqrih_app;
grant execute on function app_plan_reminders(uuid, date) to saqrih_app;
revoke execute on function app_claim_jobs(timestamptz, int), app_claim_due_reminders(timestamptz, int),
  app_purge_stale_import_cells(timestamptz) from public;
grant execute on function app_claim_jobs(timestamptz, int), app_claim_due_reminders(timestamptz, int),
  app_purge_stale_import_cells(timestamptz) to saqrih_app;
