-- M16.3: employer linking. A verified company gives an employee a one-time code; the person, signed in to
-- their own account, sees who is asking and what is shared, and accepts. That makes them the company's
-- self-service member for that employee record, nothing more: their personal space stays private. Either
-- side can end the link; the account stays, and the company keeps its records.

create table employer_link_code (
  id           uuid primary key,
  org_id       uuid not null,
  employee_id  uuid not null,
  code_hash    bytea not null unique,     -- sha256 of the normalised code: the lookup
  code_enc     bytea not null,            -- the code itself, encrypted, so HR can read it out again
  expires_at   timestamptz not null,
  created_by   uuid references app_user(id) on delete set null,
  created_at   timestamptz not null default now(),
  foreign key (employee_id, org_id) references employee (id, org_id) on delete cascade
);
create unique index employer_link_code_one on employer_link_code (employee_id);
alter table employer_link_code enable row level security;
create policy employer_link_code_org on employer_link_code for all
  using (org_id = app_current_org() and app_current_delegation() is null) with check (org_id = app_current_org() and app_current_delegation() is null);
grant select, insert, delete on employer_link_code to saqrih_app;

-- Failed code entries, per person: at most 10 an hour, so codes cannot be guessed. Read only by the functions.
create table employer_link_attempt (user_id uuid not null, at timestamptz not null default now());
create index employer_link_attempt_user on employer_link_attempt (user_id, at);
alter table employer_link_attempt enable row level security;

-- The code's company and employee record, for the consent screen. Nothing is changed. A wrong code counts
-- against the hourly limit; a company that Saqrih has not verified cannot use codes (impersonation).
create function app_employer_link_find(p_hash bytea)
  returns table (org_id uuid, legal_name text, employee_id uuid, employee_name text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user();
begin
  if v_user is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if (select count(*) from employer_link_attempt a where a.user_id = v_user and a.at > now() - interval '1 hour') >= 10 then
    raise exception 'saqrih:too_many_attempts' using errcode = 'P0001';
  end if;
  return query
    select o.id, o.legal_name, e.id, e.full_name, k.expires_at
      from employer_link_code k join organisation o on o.id = k.org_id join employee e on e.id = k.employee_id and e.org_id = k.org_id
     where k.code_hash = p_hash and k.expires_at > now() and o.kind = 'company' and o.verified_at is not null and e.status <> 'left';
  if not found then insert into employer_link_attempt (user_id) values (v_user); end if;
end $$;

-- Accepts the code: the signed-in person becomes the self-service member for that employee record.
create function app_employer_link_accept(p_hash bytea, p_member uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user(); v_org uuid; v_emp uuid;
begin
  select f.org_id, f.employee_id into v_org, v_emp from app_employer_link_find(p_hash) f;
  if v_org is null then return null; end if;
  perform 1 from employee where id = v_emp for update;
  if (select user_id from employee where id = v_emp) is not null then raise exception 'saqrih:already_linked' using errcode = 'P0001'; end if;
  if exists (select 1 from membership where org_id = v_org and user_id = v_user) then raise exception 'saqrih:already_member' using errcode = 'P0001'; end if;
  -- An email invitation for this record, not yet used, is replaced by this link.
  delete from membership m using employee e, role r
   where e.id = v_emp and r.id = m.role_id and r.key = 'employee_self' and m.org_id = v_org and m.user_id is null and m.invited_email = e.self_invite_email;
  insert into membership (id, org_id, user_id, role_id, status)
    values (p_member, v_org, v_user, (select id from role where org_id is null and key = 'employee_self'), 'active');
  update employee set user_id = v_user, self_invite_email = null where id = v_emp;
  delete from employer_link_code where employee_id = v_emp;
  return v_org;
end $$;

-- The person ends a link themselves. The company keeps its employee record; their account and personal space stay.
create function app_employer_link_end(p_org uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user();
begin
  if v_user is null then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from membership m using role r where r.id = m.role_id and r.key = 'employee_self' and m.org_id = p_org and m.user_id = v_user;
  if not found then return false; end if;
  update employee set user_id = null where org_id = p_org and user_id = v_user;
  update auth_session set revoked_at = now() where user_id = v_user and org_id = p_org and revoked_at is null;
  return true;
end $$;

revoke all on function app_employer_link_find(bytea), app_employer_link_accept(bytea, uuid), app_employer_link_end(uuid) from public;
grant execute on function app_employer_link_find(bytea), app_employer_link_accept(bytea, uuid), app_employer_link_end(uuid) to saqrih_app;
