-- M9.4: an admin can suspend, restore and change the role of other members. Never their own membership, never who
-- it belongs to (column grants), and a pending invitation is cancelled (0014) rather than changed.
create policy membership_manage on membership for update
  using (org_id = app_current_org() and app_current_delegation() is null and user_id <> app_current_user()
         and status in ('active', 'suspended') and not (select app_self_only()))
  with check (org_id = app_current_org() and status in ('active', 'suspended'));
grant update (role_id, status, mfa_required) on membership to saqrih_app;

-- Signs a suspended member out of this organisation. Their sessions in other organisations are not touched.
create function app_end_member_sessions(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update auth_session s set revoked_at = now()
   where s.user_id = p_user and s.org_id = app_current_org() and s.revoked_at is null
     and exists (select 1 from membership m where m.user_id = p_user and m.org_id = app_current_org() and m.status = 'suspended')
$$;
revoke all on function app_end_member_sessions(uuid) from public;
grant execute on function app_end_member_sessions(uuid) to saqrih_app;
