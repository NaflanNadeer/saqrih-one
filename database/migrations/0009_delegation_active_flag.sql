-- M5 review fix: delegation lists reported active = true for an agency whose verification had been
-- withdrawn, although every access check already treats such a delegation as suspended (0008).
-- The parties helper now also returns whether the agency is verified, so lists can say so.

drop function app_delegation_parties();
create function app_delegation_parties()
  returns table (delegation_id uuid, agency_name text, client_name text, agency_verified boolean)
  language sql stable security definer set search_path = public as $$
  select d.id, a.legal_name, c.legal_name, a.verified_at is not null
    from delegation d join organisation a on a.id = d.agency_org_id join organisation c on c.id = d.client_org_id
   where app_current_delegation() is null
     and (d.agency_org_id = app_current_org() or d.client_org_id = app_current_org())
$$;
grant execute on function app_delegation_parties() to saqrih_app;
