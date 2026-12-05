-- M11.2: payslips. A company publishes an approved payroll; each worker then sees their own line and nothing else.
alter table payroll_file add column published_at timestamptz;
grant update (published_at) on payroll_file to saqrih_app;

-- The payroll tables stay closed to self-service members (migration 0018). This is their only way in.
create function app_my_payslips()
  returns table (month text, days int, basic int, housing int, food int, transport int, overtime int, overtime_hours int, other_income int, deductions int, deduction_code text)
  language sql stable security definer set search_path = public as $$
  select p.month, l.days, l.basic, l.housing, l.food, l.transport, l.overtime, l.overtime_hours, l.other_income, l.deductions, l.deduction_code
    from payroll_line l
    join payroll p on p.id = l.payroll_id
    join employee e on e.id = l.employee_id
   where l.org_id = app_current_org() and e.user_id = app_current_user() and app_current_delegation() is null and l.included
     and exists (select 1 from payroll_file f where f.payroll_id = p.id and f.withdrawn_at is null and f.published_at is not null)
   order by p.month desc
$$;
revoke all on function app_my_payslips() from public;
grant execute on function app_my_payslips() to saqrih_app;
