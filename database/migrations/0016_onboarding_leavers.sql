-- M9.5: Saqrih staff create customer organisations and invite the first admin; an employee who leaves loses access.

-- Invites (or re-invites, or corrects the address of) an organisation's FIRST admin. Never once somebody has joined,
-- so Saqrih staff cannot add an admin to a company that is already in use.
create function app_platform_invite_admin(p_org uuid, p_member uuid, p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_kind text;
  v_role uuid;
  v_id   uuid;
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  select kind into v_kind from organisation where id = p_org and kind <> 'platform' for update;
  if v_kind is null then return 'not_found'; end if;
  if exists (select 1 from membership where org_id = p_org and user_id is not null) then return 'already_joined'; end if;
  select id into v_role from role where org_id is null and key = case v_kind when 'agency' then 'agency_owner' else 'company_admin' end;
  delete from membership where org_id = p_org and user_id is null and invited_email <> p_email;
  select id into v_id from membership where org_id = p_org and invited_email = p_email;
  if v_id is null then
    v_id := p_member;
    insert into membership (id, org_id, invited_email, role_id, status) values (v_id, p_org, p_email, v_role, 'invited');
  end if;
  -- The same hourly key as enqueueInvite (apps/api/src/worker/queue.ts).
  insert into job (org_id, kind, payload, idempotency_key)
    values (p_org, 'member.invite', jsonb_build_object('membershipId', v_id), 'invite:' || v_id || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24'))
    on conflict (org_id, idempotency_key) do nothing;
  return case when found then 'queued' else 'recently_sent' end;
end $$;

create function app_platform_create_org(p_org uuid, p_kind text, p_name text, p_cr text, p_member uuid, p_email text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('create-org:' || p_cr, 95));
  if p_kind = 'platform' then return 'not_found'; end if;
  if exists (select 1 from organisation where cr_no = p_cr) then return 'cr_in_use'; end if;
  insert into organisation (id, kind, legal_name, cr_no) values (p_org, p_kind, p_name, p_cr);
  return app_platform_invite_admin(p_org, p_member, p_email);
end $$;

drop function app_platform_orgs(boolean);
create function app_platform_orgs(p_verified boolean)
  returns table (id uuid, kind text, legal_name text, cr_no text, verified_at timestamptz, created_at timestamptz, joined boolean)
  language sql stable security definer set search_path = public as $$
  select o.id, o.kind, o.legal_name, o.cr_no, o.verified_at, o.created_at,
         exists (select 1 from membership m where m.org_id = o.id and m.user_id is not null)
    from organisation o
   where app_current_org_is_platform() and o.kind <> 'platform'
     and (p_verified is null or (o.verified_at is not null) = p_verified)
   order by o.created_at
$$;
revoke all on function app_platform_invite_admin(uuid, uuid, text), app_platform_create_org(uuid, text, text, text, uuid, text), app_platform_orgs(boolean) from public;
grant execute on function app_platform_invite_admin(uuid, uuid, text), app_platform_create_org(uuid, text, text, text, uuid, text), app_platform_orgs(boolean) to saqrih_app;

-- However an employee becomes "left" (form, import), their self-service access ends in the same transaction.
-- Staff roles are not touched: HR can edit employees but must not be able to lock out an admin.
create function employee_left_ends_access() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id is not null then
    update membership m set status = 'suspended' from role r
     where r.id = m.role_id and r.key = 'employee_self' and m.org_id = new.org_id and m.user_id = new.user_id and m.status = 'active';
    if found then
      update auth_session set revoked_at = now() where user_id = new.user_id and org_id = new.org_id and revoked_at is null;
    end if;
  elsif new.self_invite_email is not null then
    delete from membership m using role r
     where r.id = m.role_id and r.key = 'employee_self' and m.org_id = new.org_id and m.invited_email = new.self_invite_email and m.user_id is null;
    new.self_invite_email := null;
  end if;
  return new;
end $$;
revoke all on function employee_left_ends_access() from public;
create trigger employee_left before update of status on employee
  for each row when (new.status = 'left' and old.status <> 'left') execute function employee_left_ends_access();
