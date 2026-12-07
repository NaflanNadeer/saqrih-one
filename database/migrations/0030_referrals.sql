-- M17.2: referrals. Every company, agency and personal space has a code to share (as /r/CODE). New personal
-- sign-ups and website messages carry the code; Saqrih staff enter it when they create a company. A company or
-- agency that refers another earns a reward once the new customer pays its first invoice; staff give it.
-- Nothing reads anyone's contacts, and Saqrih sends no invitations on anyone's behalf.

alter table organisation add column referral_code text unique check (referral_code ~ '^[A-Z0-9]{8}$');
alter table organisation add column referred_by uuid references organisation(id) on delete set null;
alter table organisation add constraint organisation_not_self_referred check (referred_by is distinct from id);
alter table site_lead add column ref_code text check (ref_code ~ '^[A-Z0-9]{8}$');

create table referral_reward (
  org_id       uuid primary key references organisation(id) on delete cascade,  -- the new customer
  referrer_id  uuid not null references organisation(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'eligible', 'rewarded', 'rejected')),
  created_at   timestamptz not null default now(),
  eligible_at  timestamptz,
  decided_at   timestamptz,
  decided_by   uuid references app_user(id) on delete set null
);
create index referral_reward_referrer on referral_reward (referrer_id);
alter table referral_reward enable row level security; -- through the functions below

-- The current organisation's code, made the first time it is asked for.
create function app_referral_code() returns text
language plpgsql security definer set search_path = public as $$
declare v_org uuid := app_current_org(); v_code text;
begin
  if v_org is null or (select kind from organisation where id = v_org) not in ('company', 'agency', 'personal') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select referral_code into v_code from organisation where id = v_org;
  while v_code is null loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    begin
      update organisation set referral_code = v_code where id = v_org and referral_code is null;
    exception when unique_violation then v_code := null;
    end;
  end loop;
  return v_code;
end $$;

-- Links a new organisation to whoever referred it. Once only; never to itself, nor to an organisation that
-- the new one's own members already belong to (that would be referring yourself).
create function referral_attach(p_org uuid, p_code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_ref uuid; v_kind text; v_ref_kind text;
begin
  select id, kind into v_ref, v_ref_kind from organisation where referral_code = upper(p_code);
  if v_ref is null or v_ref = p_org then return false; end if;
  -- Anyone in the new organisation, joined or invited, who is also in the referring one.
  if exists (select 1 from membership a
               join membership b on b.org_id = v_ref
               left join app_user ub on ub.id = b.user_id
              where a.org_id = p_org
                and (a.user_id = b.user_id or a.invited_email = ub.email or a.invited_email = b.invited_email)) then
    return false;
  end if;
  update organisation set referred_by = v_ref where id = p_org and referred_by is null returning kind into v_kind;
  if not found then return false; end if;
  -- Rewards: for companies and agencies that bring in a paying company or agency.
  if v_kind in ('company', 'agency') and v_ref_kind in ('company', 'agency') then
    insert into referral_reward (org_id, referrer_id) values (p_org, v_ref) on conflict do nothing;
  end if;
  return true;
end $$;

-- A personal sign-up that came through a referral link.
create function app_personal_signup_referral(p_email text, p_code text) returns boolean
language sql security definer set search_path = public as $$
  select coalesce((select referral_attach(m.org_id, p_code) from membership m join organisation o on o.id = m.org_id
                    where o.kind = 'personal' and m.invited_email = lower(trim(p_email)) and m.user_id is null limit 1), false)
$$;

-- Saqrih staff, when creating a customer from a referred enquiry.
create function app_platform_set_referrer(p_org uuid, p_code text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  if (select kind from organisation where id = p_org) not in ('company', 'agency') then return false; end if;
  return referral_attach(p_org, p_code);
end $$;

-- A reward becomes due when the referred customer pays its first invoice.
create function referral_reward_on_paid() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update referral_reward set status = 'eligible', eligible_at = now() where org_id = new.org_id and status = 'pending';
  return new;
end $$;
create trigger referral_reward_on_paid after update of status on invoice
  for each row when (new.status = 'paid' and old.status <> 'paid') execute function referral_reward_on_paid();

-- What the current organisation has referred. Companies' names for companies they brought in; personal
-- sign-ups only as a number.
create function app_referral_summary()
  returns table (personal_signups int, customers int, items jsonb)
language sql stable security definer set search_path = public as $$
  select
    (select count(*)::int from organisation o where o.referred_by = app_current_org() and o.kind = 'personal'),
    (select count(*)::int from organisation o where o.referred_by = app_current_org() and o.kind in ('company', 'agency')),
    coalesce((select jsonb_agg(jsonb_build_object('name', o.legal_name, 'since', o.created_at::date, 'status', coalesce(r.status, 'none')) order by o.created_at desc)
                from organisation o left join referral_reward r on r.org_id = o.id
               where o.referred_by = app_current_org() and o.kind in ('company', 'agency')), '[]'::jsonb)
$$;

create function app_platform_referrals()
  returns table (org_id uuid, org_name text, referrer_id uuid, referrer_name text, status text, created_at timestamptz, eligible_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.org_id, o.legal_name, r.referrer_id, f.legal_name, r.status, r.created_at, r.eligible_at
    from referral_reward r join organisation o on o.id = r.org_id join organisation f on f.id = r.referrer_id
   where app_current_org_is_platform()
   order by (r.status = 'eligible') desc, r.created_at desc limit 300
$$;

create function app_platform_referral_decide(p_org uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  if p_status not in ('rewarded', 'rejected') then raise exception 'bad status' using errcode = '22023'; end if;
  update referral_reward set status = p_status, decided_at = now(), decided_by = app_current_user()
   where org_id = p_org and status in ('pending', 'eligible') and (p_status = 'rejected' or status = 'eligible');
  return found;
end $$;

revoke all on function app_referral_code(), referral_attach(uuid, text), app_personal_signup_referral(text, text), app_platform_set_referrer(uuid, text),
  referral_reward_on_paid(), app_referral_summary(), app_platform_referrals(), app_platform_referral_decide(uuid, text) from public;
grant execute on function app_referral_code(), app_personal_signup_referral(text, text), app_platform_set_referrer(uuid, text),
  app_referral_summary(), app_platform_referrals(), app_platform_referral_decide(uuid, text) to saqrih_app;

-- Website messages keep the referral code they arrived with.
create or replace function app_site_lead_ref(p_id uuid, p_code text) returns void
language sql security definer set search_path = public as $$
  update site_lead set ref_code = upper(p_code) where id = p_id and ref_code is null and upper(p_code) ~ '^[A-Z0-9]{8}$'
$$;
revoke all on function app_site_lead_ref(uuid, text) from public;
grant execute on function app_site_lead_ref(uuid, text) to saqrih_app;

drop function app_platform_leads(boolean);
create function app_platform_leads(p_open boolean)
  returns table (id uuid, kind text, name text, email text, company text, employees int, message text, lang text, created_at timestamptz, handled_at timestamptz, ref_code text)
language sql stable security definer set search_path = public as $$
  select l.id, l.kind, l.name, l.email, l.company, l.employees, l.message, l.lang, l.created_at, l.handled_at, l.ref_code
    from site_lead l
   where app_current_org_is_platform() and (not p_open or l.handled_at is null)
   order by l.created_at desc limit 200
$$;
revoke all on function app_platform_leads(boolean) from public;
grant execute on function app_platform_leads(boolean) to saqrih_app;
