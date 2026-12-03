-- M8.2: email for renewal reports, and per-person email preferences.
-- In-app notifications are always on; a person may turn OFF email per category. No row = every email on.

create table notification_preference (
  org_id                 uuid not null references organisation(id) on delete cascade,
  user_id                uuid not null references app_user(id) on delete cascade,
  email_document_expiry  boolean not null default true,
  email_case_updates     boolean not null default true,
  email_renewals         boolean not null default true,
  updated_at             timestamptz not null default now(),
  primary key (org_id, user_id)
);
alter table notification_preference enable row level security;
alter table notification_preference force row level security;
-- Own row only, never in a delegated (agency) session. The worker acts as the recipient (app.user_id) to read it.
create policy notification_preference_own on notification_preference for all
  using (org_id = app_current_org() and user_id = app_current_user() and app_current_delegation() is null)
  with check (org_id = app_current_org() and user_id = app_current_user() and app_current_delegation() is null);
grant select, insert, update on notification_preference to saqrih_app;

-- Renewal-report emails are made by the worker from the in-app notification (one email per notification).
alter table email_message drop constraint email_message_template_check;
alter table email_message add constraint email_message_template_check
  check (template in ('document_expiry', 'case_update', 'renewal_update'));
alter table email_message add column notification_id uuid references notification(id) on delete cascade;
alter table email_message add constraint email_message_notification unique (notification_id);

-- A self-service member never sees the company's email outbox: at most their own messages.
create policy email_message_self_only on email_message as restrictive for all
  using (not (select app_self_only()) or user_id = (select app_current_user()))
  with check (not (select app_self_only()) or user_id = (select app_current_user()));
