-- M4 review fix: when an agency's delegation ends (revoked, expired, or renewals scope removed), its
-- open cases for that client were orphaned: the agency can no longer touch them and the client was not
-- their handler, so nobody could ever close them.
--
-- The client company may now update an agency's case once that agency no longer holds an active
-- renewals delegation. The API limits this to one action, cancelling, and revocation cancels the
-- agency's open cases (and withdraws open quotes) in the same transaction.

create function app_case_orphaned(p_org uuid, p_agency uuid) returns boolean
  language sql stable set search_path = public as $$
  select app_current_delegation() is null and p_agency is not null and p_org = app_current_org()
     and not app_delegation_active(p_agency, p_org, 'renewals')
$$;
grant execute on function app_case_orphaned(uuid, uuid) to saqrih_app;

alter policy service_case_update on service_case
  using (app_case_handler(org_id, agency_org_id) or app_case_orphaned(org_id, agency_org_id))
  with check (app_case_handler(org_id, agency_org_id) or app_case_orphaned(org_id, agency_org_id));
