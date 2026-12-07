-- M17.3: agency white-label. An agency's name, colour and logo, shown to its clients on the cases it handles,
-- in its own workspace and in case emails. Saqrih One stays named as the technology provider.

create table agency_brand (
  org_id        uuid primary key references organisation(id) on delete cascade,
  display_name  text not null check (length(display_name) between 1 and 120),
  color         text not null check (color ~ '^#[0-9a-f]{6}$'),
  logo          bytea check (octet_length(logo) <= 102400),
  logo_type     text check (logo_type in ('image/png', 'image/jpeg')),
  updated_at    timestamptz not null default now(),
  check ((logo is null) = (logo_type is null))
);
alter table agency_brand enable row level security;
create policy agency_brand_own on agency_brand for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
grant select, insert, update, delete on agency_brand to saqrih_app;

-- An agency's brand, for the agency itself and for companies that have (or had) a delegation to it.
create function app_agency_brand(p_agency uuid) returns table (display_name text, color text, has_logo boolean, logo bytea, logo_type text)
language sql stable security definer set search_path = public as $$
  select b.display_name, b.color, b.logo is not null, b.logo, b.logo_type
    from agency_brand b
   where b.org_id = p_agency
     and (p_agency = app_current_org()
          or exists (select 1 from delegation d where d.agency_org_id = p_agency and d.client_org_id = app_current_org()))
$$;
revoke all on function app_agency_brand(uuid) from public;
grant execute on function app_agency_brand(uuid) to saqrih_app, saqrih_worker;
