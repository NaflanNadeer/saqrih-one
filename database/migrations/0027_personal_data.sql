-- M16.2: a personal space's owner can take a copy of everything in it, and delete it for good.

-- Deletes the current personal space and everything in it (people, documents, reminders, notifications,
-- jobs), in one transaction. Returns the storage keys of its files: the API removes those from storage
-- after the commit. Audit events have no link to the organisation and stay: they hold who did what and
-- when, not the records themselves. The person's sign-in account goes too when nothing else uses it.
create function app_personal_delete(p_org uuid) returns table (storage_key text)
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user();
begin
  if v_user is null or p_org is distinct from app_current_org() then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from organisation where id = p_org and kind = 'personal' for update;
  if not found or not exists (
    select 1 from membership m join role r on r.id = m.role_id
     where m.org_id = p_org and m.user_id = v_user and m.status = 'active' and r.key = 'personal_owner') then
    raise exception 'saqrih:not_personal' using errcode = 'P0001';
  end if;
  return query select a.storage_key from attachment a where a.org_id = p_org;
  delete from organisation where id = p_org;
  if not exists (select 1 from membership where user_id = v_user) then
    begin
      delete from app_user where id = v_user;
    exception when foreign_key_violation then null; -- still named on records elsewhere: the account stays
    end;
  end if;
end $$;
revoke all on function app_personal_delete(uuid) from public;
grant execute on function app_personal_delete(uuid) to saqrih_app;
