-- M17.1: the public website's contact and demo-request form. Messages land here for Saqrih staff.

create table site_lead (
  id          uuid primary key,
  kind        text not null check (kind in ('demo', 'contact')),
  name        text not null check (length(name) between 1 and 120),
  email       text not null check (email = lower(email) and length(email) between 3 and 254),
  company     text check (length(company) <= 200),
  employees   int check (employees between 1 and 100000),
  message     text check (length(message) <= 2000),
  lang        text not null default 'en' check (lang in ('en', 'ar')),
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid references app_user(id) on delete set null
);
create index site_lead_open on site_lead (created_at desc) where handled_at is null;
alter table site_lead enable row level security; -- reached only through the functions below

-- From the public form. 'busy' when the site gets more than 200 an hour, or one address sends more than 5 a day.
create function app_site_lead(p_id uuid, p_kind text, p_name text, p_email text, p_company text, p_employees int, p_message text, p_lang text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email));
begin
  perform pg_advisory_xact_lock(hashtextextended('site-lead', 97));
  if (select count(*) from site_lead where created_at > now() - interval '1 hour') >= 200
     or (select count(*) from site_lead where email = v_email and created_at > now() - interval '1 day') >= 5 then
    return 'busy';
  end if;
  insert into site_lead (id, kind, name, email, company, employees, message, lang)
    values (p_id, p_kind, trim(p_name), v_email, nullif(trim(p_company), ''), p_employees, nullif(trim(p_message), ''), p_lang);
  return 'ok';
end $$;

create function app_platform_leads(p_open boolean)
  returns table (id uuid, kind text, name text, email text, company text, employees int, message text, lang text, created_at timestamptz, handled_at timestamptz)
language sql stable security definer set search_path = public as $$
  select l.id, l.kind, l.name, l.email, l.company, l.employees, l.message, l.lang, l.created_at, l.handled_at
    from site_lead l
   where app_current_org_is_platform() and (not p_open or l.handled_at is null)
   order by l.created_at desc limit 200
$$;

create function app_platform_lead_handled(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  update site_lead set handled_at = now(), handled_by = app_current_user() where id = p_id and handled_at is null;
  return found;
end $$;

revoke all on function app_site_lead(uuid, text, text, text, text, int, text, text), app_platform_leads(boolean), app_platform_lead_handled(uuid) from public;
grant execute on function app_site_lead(uuid, text, text, text, text, int, text, text), app_platform_leads(boolean), app_platform_lead_handled(uuid) to saqrih_app;
