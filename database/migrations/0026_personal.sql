-- M16.1: personal accounts. Anyone can open a free personal space, without an employer, for their own and
-- their family's documents and reminders. A personal space is an organisation of kind 'personal' with one
-- member (personal_owner); the people in it are employee rows with a relationship. Employers never see it.

alter table organisation drop constraint organisation_kind_check;
alter table organisation add constraint organisation_kind_check check (kind in ('company', 'agency', 'platform', 'personal'));

create table family_member (
  employee_id   uuid primary key,
  org_id        uuid not null,
  relationship  text not null check (relationship in ('self', 'spouse', 'child', 'parent', 'sibling', 'other')),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);
create unique index family_member_one_self on family_member (org_id) where relationship = 'self';
alter table family_member enable row level security;
create policy family_member_org on family_member for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
grant select, insert, update, delete on family_member to saqrih_app;

-- At most 20 people in a personal space.
create function personal_people_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select kind from organisation where id = new.org_id) <> 'personal' then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('people-limit:' || new.org_id, 98));
  if (select count(*) from employee where org_id = new.org_id) >= 20 then
    raise exception 'saqrih:people_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger personal_people_limit before insert on employee for each row execute function personal_people_limit();

-- Sign-up from the public page. Returns 'queued' (an email is on its way), 'exists' (the address already has an
-- account: nothing is sent, and the caller shows the same answer, so the page does not reveal who has one), or
-- 'busy' (too many sign-ups this hour, everywhere).
create function app_personal_signup(p_org uuid, p_member uuid, p_email text, p_name text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email)); v_id uuid; v_org uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('personal-signup:' || v_email, 99));
  if exists (select 1 from app_user where email = v_email) then return 'exists'; end if;
  select m.id, m.org_id into v_id, v_org from membership m join organisation o on o.id = m.org_id
   where o.kind = 'personal' and m.invited_email = v_email and m.user_id is null;
  if v_id is null then
    if (select count(*) from organisation where kind = 'personal' and created_at > now() - interval '1 hour') >= 300 then return 'busy'; end if;
    v_org := p_org; v_id := p_member;
    insert into organisation (id, kind, legal_name) values (v_org, 'personal', left(coalesce(nullif(trim(p_name), ''), split_part(v_email, '@', 1)), 200));
    insert into membership (id, org_id, invited_email, role_id, status)
      values (v_id, v_org, v_email, (select id from role where org_id is null and key = 'personal_owner'), 'invited');
  end if;
  insert into job (org_id, kind, payload, idempotency_key)
    values (v_org, 'member.invite', jsonb_build_object('membershipId', v_id), 'invite:' || v_id || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24'))
    on conflict (org_id, idempotency_key) do nothing;
  return 'queued';
end $$;

-- A signed-in person (an employee, an HR manager) opens their own personal space. One each.
create function app_personal_open(p_org uuid, p_member uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user(); v_org uuid;
begin
  if v_user is null then raise exception 'not allowed' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('personal-open:' || v_user, 99));
  select m.org_id into v_org from membership m join organisation o on o.id = m.org_id where o.kind = 'personal' and m.user_id = v_user;
  if v_org is not null then return v_org; end if;
  insert into organisation (id, kind, legal_name) select p_org, 'personal', display_name from app_user where id = v_user;
  insert into membership (id, org_id, user_id, role_id, status)
    values (p_member, p_org, v_user, (select id from role where org_id is null and key = 'personal_owner'), 'active');
  return p_org;
end $$;

-- Sign-ups nobody finished: removed after 14 days (the worker's daily run).
create function app_personal_cleanup() returns int
language sql security definer set search_path = public as $$
  with gone as (
    delete from organisation o where o.kind = 'personal' and o.created_at < now() - interval '14 days'
       and not exists (select 1 from membership m where m.org_id = o.id and m.user_id is not null)
    returning 1)
  select count(*)::int from gone
$$;

revoke all on function app_personal_signup(uuid, uuid, text, text), app_personal_open(uuid, uuid), app_personal_cleanup(), personal_people_limit() from public;
grant execute on function app_personal_signup(uuid, uuid, text, text), app_personal_open(uuid, uuid) to saqrih_app;
grant execute on function app_personal_cleanup() to saqrih_worker;

-- Saqrih staff never list or manage personal spaces: they hold individuals' and children's records.
create or replace function app_platform_orgs(p_verified boolean)
  returns table (id uuid, kind text, legal_name text, cr_no text, verified_at timestamptz, created_at timestamptz, joined boolean)
  language sql stable security definer set search_path = public as $$
  select o.id, o.kind, o.legal_name, o.cr_no, o.verified_at, o.created_at,
         exists (select 1 from membership m where m.org_id = o.id and m.user_id is not null)
    from organisation o
   where app_current_org_is_platform() and o.kind not in ('platform', 'personal')
     and (p_verified is null or (o.verified_at is not null) = p_verified)
   order by o.created_at
$$;
-- Not even an unclaimed sign-up's invitation can be redirected.
create or replace function app_platform_invite_admin(p_org uuid, p_member uuid, p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_kind text;
  v_role uuid;
  v_id   uuid;
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  select kind into v_kind from organisation where id = p_org and kind not in ('platform', 'personal') for update;
  if v_kind is null then return 'not_found'; end if;
  if exists (select 1 from membership where org_id = p_org and user_id is not null) then return 'already_joined'; end if;
  select id into v_role from role where org_id is null and key = case v_kind when 'agency' then 'agency_owner' else 'company_admin' end;
  delete from membership where org_id = p_org and user_id is null and invited_email <> p_email;
  select id into v_id from membership where org_id = p_org and invited_email = p_email;
  if v_id is null then
    v_id := p_member;
    insert into membership (id, org_id, invited_email, role_id, status) values (v_id, p_org, p_email, v_role, 'invited');
  end if;
  insert into job (org_id, kind, payload, idempotency_key)
    values (p_org, 'member.invite', jsonb_build_object('membershipId', v_id), 'invite:' || v_id || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24'))
    on conflict (org_id, idempotency_key) do nothing;
  return case when found then 'queued' else 'recently_sent' end;
end $$;
