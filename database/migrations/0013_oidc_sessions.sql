-- M9.1: sign-in through any OpenID Connect provider (ADR-019), and revocable server-side sessions.
-- The app role has NO access to these tables; it can only call the functions below.

create table user_identity (
  issuer      text not null,
  subject     text not null check (length(subject) between 1 and 255),
  user_id     uuid not null references app_user(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (issuer, subject),
  -- One account per person at a provider: a recycled email address cannot take over an existing user.
  unique (issuer, user_id)
);

create table auth_session (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique, -- SHA-256; the token itself is never stored
  nonce_hash  text not null unique, -- an ID token can start one session only
  user_id     uuid not null references app_user(id) on delete cascade,
  org_id      uuid references organisation(id) on delete set null,
  mfa         boolean not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz
);
create index auth_session_user on auth_session (user_id);
alter table user_identity enable row level security;
alter table auth_session enable row level security;

-- Called only after the API has verified the provider's ID token. Links the identity, accepts invitations
-- sent to the verified email, and starts a session. Returns no user when the person was never invited.
create function app_sign_in(p_issuer text, p_subject text, p_email text, p_email_verified boolean, p_name text,
                            p_token_hash text, p_nonce_hash text, p_mfa boolean, p_ttl_seconds int)
returns table (o_user_id uuid, o_org_id uuid)
language plpgsql security definer set search_path = public as $$
declare
  v_email text := case when p_email_verified then lower(trim(p_email)) end;
  v_user  uuid;
  v_org   uuid;
  inv     record;
begin
  select i.user_id into v_user from user_identity i where i.issuer = p_issuer and i.subject = p_subject;
  if v_user is null then
    if v_email is null then return; end if;
    select u.id into v_user from app_user u where u.email = v_email;
    if v_user is not null then
      if exists (select 1 from user_identity i where i.issuer = p_issuer and i.user_id = v_user) then return; end if;
    else
      if not exists (select 1 from membership m where m.invited_email = v_email and m.user_id is null and m.status = 'invited') then return; end if;
      v_user := gen_random_uuid();
      insert into app_user (id, email, display_name)
        values (v_user, v_email, left(coalesce(nullif(trim(p_name), ''), split_part(v_email, '@', 1)), 120));
    end if;
    insert into user_identity (issuer, subject, user_id) values (p_issuer, p_subject, v_user);
  end if;

  for inv in
    select m.id, m.org_id, r.key from membership m join role r on r.id = m.role_id
     where m.invited_email = v_email and m.user_id is null and m.status = 'invited'
       and not exists (select 1 from membership x where x.org_id = m.org_id and x.user_id = v_user)
     for update of m
  loop
    update membership set user_id = v_user, status = 'active',
           mfa_required = mfa_required or inv.key in ('company_admin', 'agency_owner', 'platform_admin')
     where id = inv.id;
    if inv.key = 'employee_self' then
      update employee set user_id = v_user, self_invite_email = null
       where org_id = inv.org_id and self_invite_email = v_email and user_id is null;
    end if;
  end loop;

  select m.org_id into v_org from membership m where m.user_id = v_user and m.status = 'active' order by m.created_at, m.id limit 1;
  delete from auth_session s where s.user_id = v_user and s.expires_at < now();
  insert into auth_session (token_hash, nonce_hash, user_id, org_id, mfa, expires_at)
    values (p_token_hash, p_nonce_hash, v_user, v_org, p_mfa, now() + make_interval(secs => p_ttl_seconds));
  return query select v_user, v_org;
end $$;

create function app_session_get(p_token_hash text) returns table (o_user_id uuid, o_org_id uuid, o_mfa boolean)
language sql stable security definer set search_path = public as $$
  select user_id, org_id, mfa from auth_session where token_hash = p_token_hash and revoked_at is null and expires_at > now()
$$;

-- Only to a workspace where the session's user is an active member.
create function app_session_switch(p_token_hash text, p_org uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update auth_session s set org_id = p_org
   where s.token_hash = p_token_hash and s.revoked_at is null and s.expires_at > now()
     and exists (select 1 from membership m where m.user_id = s.user_id and m.org_id = p_org and m.status = 'active');
  return found;
end $$;

create function app_session_revoke(p_token_hash text) returns void
language sql security definer set search_path = public as $$
  update auth_session set revoked_at = now() where token_hash = p_token_hash and revoked_at is null
$$;

revoke all on function app_sign_in(text, text, text, boolean, text, text, text, boolean, int), app_session_get(text),
  app_session_switch(text, uuid), app_session_revoke(text) from public;
grant execute on function app_sign_in(text, text, text, boolean, text, text, text, boolean, int), app_session_get(text),
  app_session_switch(text, uuid), app_session_revoke(text) to saqrih_app;

-- Fix for 0012: FORCE made pg_dump (run as the table owner) fail, so no backup could be taken. Like every
-- other table, the app role is still under RLS because it is not the owner.
alter table notification_preference no force row level security;
