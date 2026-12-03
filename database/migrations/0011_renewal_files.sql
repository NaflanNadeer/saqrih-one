-- M8.1: a worker attaches a photo or PDF of the renewed document to their renewal report. It is stored and
-- scanned like any attachment (encrypted, quarantined until clean), linked to the report, and becomes one
-- of the document's attachments only when HR accepts the report.

alter table attachment add column renewal_submission_id uuid;
alter table attachment add constraint attachment_renewal_fk
  foreign key (renewal_submission_id, org_id) references renewal_submission (id, org_id) on delete cascade;
-- One file per report.
create unique index attachment_one_per_renewal on attachment (renewal_submission_id) where renewal_submission_id is not null;

-- Self-service members: still no company attachments, but they may add and see the file on their OWN
-- reports. (select f()) is evaluated once per statement, not per row (see 0010).
drop policy attachment_not_self on attachment;
create policy attachment_self_only on attachment as restrictive for all
  using (not (select app_self_only())
         or renewal_submission_id in (select rs.id from renewal_submission rs where rs.submitted_by = (select app_current_user())))
  with check (not (select app_self_only())
         or renewal_submission_id in (select rs.id from renewal_submission rs where rs.submitted_by = (select app_current_user()) and rs.status = 'pending'));
