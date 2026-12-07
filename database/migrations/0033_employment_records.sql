-- M17.5: employment records. When someone with their own account stops working for a company (HR marks
-- them as having left) or ends the link themselves, they keep a copy of what that company recorded about
-- them: role, dates, their documents (last 4 characters of numbers only) and their published payslips.
-- The copy belongs to the person: only they can read it or delete it. The company keeps its own records.

create table employment_record (
  id               uuid primary key,
  user_id          uuid not null references app_user(id) on delete cascade,
  employer_org_id  uuid not null,           -- no foreign key: the record outlives the company's space
  employee_id      uuid not null,
  employer_name    text not null,
  employee_name    text not null,
  job_title        text,
  joined_on        date,
  left_on          date,
  ended_how        text not null check (ended_how in ('left', 'unlinked')),
  documents        jsonb not null default '[]',
  payslips         jsonb not null default '[]',
  created_at       timestamptz not null default now(),
  unique (user_id, employer_org_id, employee_id)
);
alter table employment_record enable row level security;
create policy employment_record_own on employment_record for select using (user_id = app_current_user());
create policy employment_record_delete on employment_record for delete using (user_id = app_current_user());
grant select, delete on employment_record to saqrih_app;

-- Take (or refresh) the copy for one employee record. Called by the leaver trigger and by unlinking.
create function employment_snapshot(p_employee uuid, p_user uuid, p_how text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into employment_record (id, user_id, employer_org_id, employee_id, employer_name, employee_name, job_title, joined_on, left_on, ended_how, documents, payslips)
  select gen_random_uuid(), p_user, e.org_id, e.id, o.legal_name, e.full_name, e.job_title, e.joined_on,
         coalesce(e.left_on, current_date), p_how,
         coalesce((select jsonb_agg(jsonb_build_object('type', t.name, 'last4', d.number_last4, 'issuedOn', d.issued_on, 'expiresOn', d.expires_on) order by t.name, d.expires_on)
                     from document d join document_type t on t.id = d.type_id
                    where d.org_id = e.org_id and d.employee_id = e.id and d.archived_at is null), '[]'),
         coalesce((select jsonb_agg(jsonb_build_object('month', p.month, 'days', l.days, 'basic', l.basic,
                     'allowances', l.housing + l.food + l.transport, 'overtime', l.overtime, 'otherIncome', l.other_income,
                     'deductions', l.deductions,
                     'net', l.basic + l.housing + l.food + l.transport + l.overtime + l.other_income - l.deductions) order by p.month desc)
                     from payroll_line l join payroll p on p.id = l.payroll_id
                    where l.org_id = e.org_id and l.employee_id = e.id and l.included
                      and exists (select 1 from payroll_file f where f.payroll_id = p.id and f.withdrawn_at is null and f.published_at is not null)), '[]')
    from employee e join organisation o on o.id = e.org_id
   where e.id = p_employee
  on conflict (user_id, employer_org_id, employee_id) do update set
    employer_name = excluded.employer_name, employee_name = excluded.employee_name, job_title = excluded.job_title,
    joined_on = excluded.joined_on, left_on = excluded.left_on, ended_how = excluded.ended_how,
    documents = excluded.documents, payslips = excluded.payslips, created_at = now();
end $$;
revoke all on function employment_snapshot(uuid, uuid, text) from public;

create function employee_left_snapshot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform employment_snapshot(new.id, new.user_id, 'left');
  return null;
end $$;
revoke all on function employee_left_snapshot() from public;
create trigger employee_left_record after update of status on employee
  for each row when (new.status = 'left' and old.status <> 'left' and new.user_id is not null) execute function employee_left_snapshot();

-- Unlinking now leaves the person their copy first.
create or replace function app_employer_link_end(p_org uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_current_user(); v_emp uuid;
begin
  if v_user is null then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from membership m using role r where r.id = m.role_id and r.key = 'employee_self' and m.org_id = p_org and m.user_id = v_user;
  if not found then return false; end if;
  for v_emp in select id from employee where org_id = p_org and user_id = v_user loop
    perform employment_snapshot(v_emp, v_user, case when exists (select 1 from employee where id = v_emp and status = 'left') then 'left' else 'unlinked' end);
  end loop;
  update employee set user_id = null where org_id = p_org and user_id = v_user;
  update auth_session set revoked_at = now() where user_id = v_user and org_id = p_org and revoked_at is null;
  return true;
end $$;
