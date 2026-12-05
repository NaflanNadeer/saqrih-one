-- M12.4: company announcements, with "I have read this" where HR needs it. The company's own members only.

create table announcement (
  id            uuid primary key,
  org_id        uuid not null references organisation(id) on delete cascade,
  title         text not null check (length(title) between 1 and 150),
  body          text not null check (length(body) between 1 and 5000),
  needs_ack     boolean not null,
  created_by    uuid not null references app_user(id),
  created_at    timestamptz not null default now(),
  withdrawn_at  timestamptz,
  unique (id, org_id)
);
create index announcement_org on announcement (org_id, created_at desc);

-- Who confirmed reading it, and when. Never changed or deleted.
create table announcement_ack (
  announcement_id  uuid not null,
  user_id          uuid not null references app_user(id),
  org_id           uuid not null references organisation(id) on delete cascade,
  created_at       timestamptz not null default now(),
  primary key (announcement_id, user_id),
  foreign key (announcement_id, org_id) references announcement (id, org_id) on delete cascade
);

alter table announcement enable row level security;
alter table announcement_ack enable row level security;
create policy announcement_company on announcement for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
create policy announcement_ack_company on announcement_ack for all
  using (org_id = app_current_org() and app_current_delegation() is null)
  with check (org_id = app_current_org() and app_current_delegation() is null and user_id = app_current_user());

-- A self-service member reads what is published and sees only their own confirmations.
create policy announcement_self_read on announcement as restrictive for select using (not (select app_self_only()) or withdrawn_at is null);
create policy announcement_self_insert on announcement as restrictive for insert with check (not (select app_self_only()));
create policy announcement_self_update on announcement as restrictive for update using (not (select app_self_only()));
create policy announcement_ack_self on announcement_ack as restrictive for all
  using (not (select app_self_only()) or user_id = (select app_current_user())) with check (true);

grant select, insert on announcement, announcement_ack to saqrih_app;
grant update (withdrawn_at) on announcement to saqrih_app;

alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('document.expiry', 'case.update', 'renewal.submitted', 'renewal.reviewed', 'leave.requested', 'leave.decided', 'request.update', 'announcement'));
