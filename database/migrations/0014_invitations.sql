-- M9.3: invitations are really emailed, so one sent to the wrong address must be cancellable.
-- Only an invitation nobody has accepted; a real member can never be deleted by the app.
create policy membership_cancel_invite on membership for delete
  using (org_id = app_current_org() and app_current_delegation() is null and user_id is null and status = 'invited' and not (select app_self_only()));
grant delete on membership to saqrih_app;
