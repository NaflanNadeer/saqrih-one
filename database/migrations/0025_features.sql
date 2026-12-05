-- M15.2: features by plan, per-organisation overrides, global switches (emergency off, maintenance), and agency plans.

-- Which plan includes which feature. Features not listed anywhere are part of every plan (records, documents, reminders, import, reports).
create table plan_feature (
  plan     text not null references plan_price(plan),
  feature  text not null check (feature in ('self_service', 'cases', 'leave', 'requests', 'announcements', 'attendance', 'payroll')),
  primary key (plan, feature)
);
insert into plan_feature values
  ('standard', 'self_service'), ('standard', 'cases'), ('standard', 'leave'), ('standard', 'requests'), ('standard', 'announcements'),
  ('professional', 'self_service'), ('professional', 'cases'), ('professional', 'leave'), ('professional', 'requests'), ('professional', 'announcements'),
  ('professional', 'attendance'), ('professional', 'payroll');

-- Agency plans: the limit is the number of client companies.
alter table plan_price add column kind text not null default 'company' check (kind in ('company', 'agency'));
alter table plan_price drop constraint plan_price_plan_check;
alter table plan_price add constraint plan_price_plan_check check (plan in ('starter', 'standard', 'professional', 'agency_small', 'agency_growth', 'agency_large'));
insert into plan_price (plan, employees, monthly, annual, kind) values
  ('agency_small', 10, 49900, 499000, 'agency'), ('agency_growth', 30, 99900, 999000, 'agency'), ('agency_large', 100, 149900, 1499000, 'agency');
insert into plan_feature values ('agency_small', 'cases'), ('agency_growth', 'cases'), ('agency_large', 'cases');

-- Saqrih staff: a feature on or off for one organisation (beta access, or a single customer), and for everyone.
create table org_feature (
  org_id      uuid not null references organisation(id) on delete cascade,
  feature     text not null,
  enabled     boolean not null,
  updated_by  uuid not null references app_user(id),
  updated_at  timestamptz not null default now(),
  primary key (org_id, feature)
);
-- 'maintenance' on: customers are refused (503) while Saqrih staff keep working. Any other key on false: off for everyone.
create table feature_switch (
  feature     text primary key check (feature in ('maintenance', 'self_service', 'cases', 'leave', 'requests', 'announcements', 'attendance', 'payroll')),
  enabled     boolean not null,
  updated_by  uuid not null references app_user(id),
  updated_at  timestamptz not null default now()
);
alter table plan_feature enable row level security;
alter table org_feature enable row level security;
alter table feature_switch enable row level security;
create policy plan_feature_read on plan_feature for select using (true);
grant select on plan_feature to saqrih_app;

-- The features an organisation has now. No subscription (a pilot) means every feature; a lapsed plan keeps only the basics.
create function app_org_features(p_org uuid) returns text[]
language sql stable security definer set search_path = public as $$
  with base as (
    select f.feature from (values ('self_service'), ('cases'), ('leave'), ('requests'), ('announcements'), ('attendance'), ('payroll')) f(feature)
     where not exists (select 1 from subscription where org_id = p_org)
    union
    select pf.feature from subscription s join plan_feature pf on pf.plan = s.plan
     where s.org_id = p_org and s.status in ('trialing', 'active', 'past_due')
  ), chosen as (
    select feature from base where feature not in (select feature from org_feature where org_id = p_org and not enabled)
    union
    select feature from org_feature where org_id = p_org and enabled
  )
  select coalesce(array_agg(feature order by feature), '{}') from chosen
   where feature not in (select feature from feature_switch where not enabled and feature <> 'maintenance')
$$;
create function app_maintenance() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from feature_switch where feature = 'maintenance'), false)
$$;

create function app_platform_features() returns table (scope text, org_id uuid, legal_name text, feature text, enabled boolean, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select 'global', null::uuid, null::text, feature, enabled, updated_at from feature_switch where app_current_org_is_platform()
  union all
  select 'org', f.org_id, o.legal_name, f.feature, f.enabled, f.updated_at from org_feature f join organisation o on o.id = f.org_id where app_current_org_is_platform()
  order by 1, 3, 4
$$;
-- p_enabled null removes the override (back to the plan).
create function app_platform_set_feature(p_org uuid, p_feature text, p_enabled boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  if p_org is null then
    if p_enabled is null then delete from feature_switch where feature = p_feature;
    else insert into feature_switch (feature, enabled, updated_by) values (p_feature, p_enabled, app_current_user())
      on conflict (feature) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now(); end if;
  else
    if not exists (select 1 from organisation where id = p_org and kind <> 'platform') then return false; end if;
    if p_enabled is null then delete from org_feature where org_id = p_org and feature = p_feature;
    else insert into org_feature (org_id, feature, enabled, updated_by) values (p_org, p_feature, p_enabled, app_current_user())
      on conflict (org_id, feature) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now(); end if;
  end if;
  return true;
end $$;

-- Agencies may start agency plans; companies company plans.
create or replace function app_billing_start(p_plan text, p_cycle text, p_today date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid := app_current_org(); v_end date;
begin
  if v_org is null or app_current_delegation() is not null or app_self_only()
     or not exists (select 1 from organisation o join plan_price p on p.kind = o.kind and p.plan = p_plan where o.id = v_org) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_end := (p_today + case when p_cycle = 'annual' then interval '1 year' else interval '1 month' end)::date - 1;
  insert into subscription (org_id, plan, cycle, status, period_start, period_end) values (v_org, p_plan, p_cycle, 'active', p_today, v_end)
    on conflict (org_id) do update set plan = p_plan, cycle = p_cycle, status = 'active', period_start = p_today, period_end = v_end,
      cancel_at_period_end = false, next_plan = null, next_cycle = null, updated_at = now()
    where subscription.status in ('trialing', 'cancelled', 'expired');
  if not found then raise exception 'saqrih:already_subscribed' using errcode = 'P0001'; end if;
  return app_issue_invoice(v_org);
end $$;

-- An agency's client limit, counted when a company grants it access. An agency without a subscription (a pilot) has none.
create function delegation_plan_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare s subscription; v_limit int;
begin
  select * into s from subscription where org_id = new.agency_org_id;
  if s.org_id is null then return new; end if;
  if s.status in ('cancelled', 'expired') then raise exception 'saqrih:agency_plan_inactive' using errcode = 'P0001'; end if;
  select employees into v_limit from plan_price where plan = s.plan;
  perform pg_advisory_xact_lock(hashtextextended('client-limit:' || new.agency_org_id, 97));
  if (select count(*) from delegation where agency_org_id = new.agency_org_id and revoked_at is null and (expires_at is null or expires_at > now()) and id <> new.id) >= v_limit then
    raise exception 'saqrih:agency_client_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger delegation_plan_limit before insert on delegation for each row execute function delegation_plan_limit();

revoke all on function app_org_features(uuid), app_maintenance(), app_platform_features(), app_platform_set_feature(uuid, text, boolean) from public;
grant execute on function app_org_features(uuid), app_maintenance(), app_platform_features(), app_platform_set_feature(uuid, text, boolean) to saqrih_app;
