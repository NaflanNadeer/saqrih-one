-- M15.1: subscriptions and billing for companies. Amounts in dirhams (QAR x 100). Prices are hypotheses (plan section 55).
-- No card data is ever stored: payment arrives by bank transfer (recorded by Saqrih staff) or a signed gateway webhook.

create table plan_price (
  plan       text primary key check (plan in ('starter', 'standard', 'professional')),
  employees  int not null check (employees > 0),
  monthly    int not null check (monthly > 0),
  annual     int not null check (annual > 0)
);
-- Annual: ten months' price for twelve.
insert into plan_price values ('starter', 25, 9900, 99000), ('standard', 100, 29900, 299000), ('professional', 300, 59900, 599000);

create table subscription (
  org_id                uuid primary key references organisation(id) on delete cascade,
  plan                  text not null references plan_price(plan),
  cycle                 text not null default 'monthly' check (cycle in ('monthly', 'annual')),
  status                text not null check (status in ('trialing', 'active', 'past_due', 'cancelled', 'expired')),
  period_start          date not null,
  period_end            date not null check (period_end >= period_start),
  cancel_at_period_end  boolean not null default false,
  next_plan             text references plan_price(plan),
  next_cycle            text check (next_cycle in ('monthly', 'annual')),
  discount_code         text,
  discount_pct          int not null default 0 check (discount_pct between 0 and 100),
  updated_at            timestamptz not null default now()
);

create sequence invoice_no_seq;
create table invoice (
  id            uuid primary key,
  org_id        uuid not null references organisation(id) on delete cascade,
  number        text not null unique,
  plan          text not null,
  cycle         text not null,
  period_start  date not null,
  period_end    date not null,
  amount        int not null check (amount >= 0),
  discount      int not null default 0 check (discount >= 0),
  total         int not null generated always as (amount - discount) stored,
  status        text not null default 'open' check (status in ('open', 'paid', 'void')),
  due_on        date not null,
  paid_at       timestamptz,
  paid_ref      text check (length(paid_ref) <= 100),
  created_at    timestamptz not null default now(),
  check (discount <= amount),
  unique (org_id, period_start)
);
create index invoice_org on invoice (org_id, created_at desc);
create index invoice_open on invoice (due_on) where status = 'open';

create table discount_code (
  code         text primary key check (code ~ '^[A-Z0-9-]{4,30}$'),
  percent      int not null check (percent between 1 and 100),
  valid_until  date not null,
  max_uses     int not null check (max_uses > 0),
  uses         int not null default 0 check (uses <= max_uses),
  created_by   uuid not null references app_user(id),
  created_at   timestamptz not null default now()
);

-- Every gateway event, once: a repeated delivery changes nothing.
create table payment_event (
  event_id     text primary key check (length(event_id) between 1 and 200),
  invoice_id   uuid references invoice(id),
  outcome      text not null,
  received_at  timestamptz not null default now()
);

alter table subscription enable row level security;
alter table invoice enable row level security;
alter table discount_code enable row level security;
alter table payment_event enable row level security;
-- The company reads its own; plan choices go through the API. Invoices and discounts are only made by the functions below.
create policy subscription_company on subscription for all
  using (org_id = app_current_org() and app_current_delegation() is null and not (select app_self_only()))
  with check (org_id = app_current_org() and app_current_delegation() is null and not (select app_self_only()));
create policy invoice_company on invoice for select using (org_id = app_current_org() and app_current_delegation() is null and not (select app_self_only()));
grant select on plan_price, subscription, invoice to saqrih_app;
grant update (plan, cycle, cancel_at_period_end, next_plan, next_cycle, updated_at) on subscription to saqrih_app;

-- One invoice for the subscription's current period (the discount applies). Idempotent per period.
create function app_issue_invoice(p_org uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare s subscription; v_amount int; v_id uuid;
begin
  select * into s from subscription where org_id = p_org;
  if s.org_id is null or s.status not in ('active', 'past_due') then return null; end if;
  select case when s.cycle = 'annual' then annual else monthly end into v_amount from plan_price where plan = s.plan;
  insert into invoice (id, org_id, number, plan, cycle, period_start, period_end, amount, discount, due_on)
    values (gen_random_uuid(), p_org, 'INV-' || to_char(s.period_start, 'YYYY') || '-' || lpad(nextval('invoice_no_seq')::text, 6, '0'),
            s.plan, s.cycle, s.period_start, s.period_end, v_amount, v_amount * s.discount_pct / 100, s.period_start)
    on conflict (org_id, period_start) do nothing
    returning id into v_id;
  return v_id;
end $$;

-- The company's own: start a paid plan now (from a trial, a lapse, or none).
create function app_billing_start(p_plan text, p_cycle text, p_today date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid := app_current_org(); v_end date;
begin
  if v_org is null or app_current_delegation() is not null or app_self_only()
     or not exists (select 1 from organisation where id = v_org and kind = 'company') then raise exception 'not allowed' using errcode = '42501'; end if;
  v_end := (p_today + case when p_cycle = 'annual' then interval '1 year' else interval '1 month' end)::date - 1;
  insert into subscription (org_id, plan, cycle, status, period_start, period_end) values (v_org, p_plan, p_cycle, 'active', p_today, v_end)
    on conflict (org_id) do update set plan = p_plan, cycle = p_cycle, status = 'active', period_start = p_today, period_end = v_end,
      cancel_at_period_end = false, next_plan = null, next_cycle = null, updated_at = now()
    where subscription.status in ('trialing', 'cancelled', 'expired');
  if not found then raise exception 'saqrih:already_subscribed' using errcode = 'P0001'; end if;
  return app_issue_invoice(v_org);
end $$;

create function app_redeem_discount(p_code text, p_today date) returns int
language plpgsql security definer set search_path = public as $$
declare v_org uuid := app_current_org(); v_pct int;
begin
  if v_org is null or app_current_delegation() is not null or app_self_only() then raise exception 'not allowed' using errcode = '42501'; end if;
  if not exists (select 1 from subscription where org_id = v_org and discount_code is null) then raise exception 'saqrih:discount_not_allowed' using errcode = 'P0001'; end if;
  update discount_code set uses = uses + 1 where code = upper(p_code) and valid_until >= p_today and uses < max_uses returning percent into v_pct;
  if v_pct is null then raise exception 'saqrih:invalid_code' using errcode = 'P0001'; end if;
  update subscription set discount_code = upper(p_code), discount_pct = v_pct, updated_at = now() where org_id = v_org;
  return v_pct;
end $$;

-- Saqrih staff: every subscription, create discount codes, and record a bank transfer.
create function app_platform_billing() returns table (org_id uuid, legal_name text, plan text, cycle text, status text, period_end date, open_invoices int, open_total bigint)
language sql stable security definer set search_path = public as $$
  select s.org_id, o.legal_name, s.plan, s.cycle, s.status, s.period_end,
         (select count(*)::int from invoice i where i.org_id = s.org_id and i.status = 'open'),
         (select coalesce(sum(i.total), 0) from invoice i where i.org_id = s.org_id and i.status = 'open')
    from subscription s join organisation o on o.id = s.org_id where app_current_org_is_platform() order by o.legal_name
$$;
create function app_platform_open_invoices() returns table (id uuid, number text, legal_name text, total int, due_on date)
language sql stable security definer set search_path = public as $$
  select i.id, i.number, o.legal_name, i.total, i.due_on from invoice i join organisation o on o.id = i.org_id
   where app_current_org_is_platform() and i.status = 'open' order by i.due_on, i.number
$$;
create function app_platform_discount(p_code text, p_percent int, p_until date, p_max int) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  insert into discount_code (code, percent, valid_until, max_uses, created_by) values (upper(p_code), p_percent, p_until, p_max, app_current_user()) on conflict do nothing;
  return found;
end $$;

-- Marks an invoice paid (once) and brings a past-due subscription back. Used by staff and by the gateway webhook.
create function app_invoice_paid(p_invoice uuid, p_ref text) returns boolean
language plpgsql as $$
declare v_org uuid;
begin
  update invoice set status = 'paid', paid_at = now(), paid_ref = p_ref where id = p_invoice and status = 'open' returning org_id into v_org;
  if v_org is null then return false; end if;
  update subscription set status = 'active', updated_at = now() where org_id = v_org and status = 'past_due'
    and not exists (select 1 from invoice i where i.org_id = v_org and i.status = 'open' and i.due_on + 14 < current_date);
  return true;
end $$;
create function app_platform_invoice_paid(p_invoice uuid, p_ref text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  return app_invoice_paid(p_invoice, p_ref);
end $$;
-- The API calls this only after checking the gateway's signature. A repeated event id is ignored.
create function app_payment_received(p_event text, p_number text, p_amount int, p_ref text) returns text
language plpgsql security definer set search_path = public as $$
declare i invoice; v_outcome text;
begin
  if exists (select 1 from payment_event where event_id = p_event) then return 'duplicate'; end if;
  select * into i from invoice where number = p_number;
  v_outcome := case when i.id is null then 'unknown_invoice' when i.status <> 'open' then 'not_open' when i.total <> p_amount then 'wrong_amount' else 'paid' end;
  if v_outcome = 'paid' then perform app_invoice_paid(i.id, p_ref); end if;
  insert into payment_event (event_id, invoice_id, outcome) values (p_event, i.id, v_outcome);
  return v_outcome;
end $$;

-- Daily housekeeping, run by the worker on every pass (idempotent): renew, lapse and remind.
create function app_billing_tick(p_today date) returns int
language plpgsql security definer set search_path = public as $$
declare r subscription; n int := 0; v_due int;
begin
  for r in select * from subscription where period_end < p_today and status in ('trialing', 'active', 'past_due') for update loop
    n := n + 1;
    if r.status = 'trialing' then
      update subscription set status = 'expired', updated_at = now() where org_id = r.org_id;
    elsif r.cancel_at_period_end then
      update subscription set status = 'cancelled', updated_at = now() where org_id = r.org_id;
    else
      update subscription set plan = coalesce(next_plan, plan), cycle = coalesce(next_cycle, cycle), next_plan = null, next_cycle = null,
        period_start = r.period_end + 1,
        period_end = (r.period_end + 1 + case when coalesce(r.next_cycle, r.cycle) = 'annual' then interval '1 year' else interval '1 month' end)::date - 1,
        updated_at = now()
       where org_id = r.org_id;
      perform app_issue_invoice(r.org_id);
    end if;
  end loop;
  -- 14 days' grace after an invoice is due.
  update subscription s set status = 'past_due', updated_at = now()
   where s.status = 'active' and exists (select 1 from invoice i where i.org_id = s.org_id and i.status = 'open' and i.due_on + 14 < p_today);
  -- Seven days before a renewal or the end of a trial, once: everyone who manages billing.
  insert into notification (id, org_id, user_id, kind, data)
  select gen_random_uuid(), s.org_id, m.user_id, 'billing',
         jsonb_build_object('event', case when s.status = 'trialing' then 'trial_ends' when s.cancel_at_period_end then 'ends' else 'renews' end, 'on', s.period_end, 'key', s.period_end)
    from subscription s join membership m on m.org_id = s.org_id and m.status = 'active' and m.user_id is not null
    join role_permission rp on rp.role_id = m.role_id and rp.permission = 'billing.manage'
   where s.status in ('trialing', 'active') and s.period_end = p_today + 7
     and not exists (select 1 from notification x where x.org_id = s.org_id and x.user_id = m.user_id and x.kind = 'billing' and x.data->>'key' = s.period_end::text);
  get diagnostics v_due = row_count;
  return n + v_due;
end $$;

-- Customers created by Saqrih staff start a 30-day trial of Standard.
create or replace function app_platform_create_org(p_org uuid, p_kind text, p_name text, p_cr text, p_member uuid, p_email text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('create-org:' || p_cr, 95));
  if p_kind = 'platform' then return 'not_found'; end if;
  if exists (select 1 from organisation where cr_no = p_cr) then return 'cr_in_use'; end if;
  insert into organisation (id, kind, legal_name, cr_no) values (p_org, p_kind, p_name, p_cr);
  if p_kind = 'company' then
    insert into subscription (org_id, plan, status, period_start, period_end) values (p_org, 'standard', 'trialing', current_date, current_date + 29);
  end if;
  return app_platform_invite_admin(p_org, p_member, p_email);
end $$;

-- The employee limit: counted when someone becomes active. A company without a subscription (a pilot) has no limit.
create function employee_plan_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare s subscription; v_limit int;
begin
  if new.status <> 'active' or (tg_op = 'UPDATE' and old.status = 'active') then return new; end if;
  select * into s from subscription where org_id = new.org_id;
  if s.org_id is null then return new; end if;
  if s.status in ('cancelled', 'expired', 'past_due') then raise exception 'saqrih:subscription_inactive' using errcode = 'P0001'; end if;
  select employees into v_limit from plan_price where plan = s.plan;
  perform pg_advisory_xact_lock(hashtextextended('plan-limit:' || new.org_id, 96));
  if (select count(*) from employee where org_id = new.org_id and status = 'active' and id <> new.id) >= v_limit then
    raise exception 'saqrih:plan_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger employee_plan_limit before insert or update of status on employee for each row execute function employee_plan_limit();

revoke all on function app_issue_invoice(uuid), app_invoice_paid(uuid, text), app_billing_start(text, text, date), app_redeem_discount(text, date), app_platform_billing(),
  app_platform_open_invoices(), app_platform_discount(text, int, date, int), app_platform_invoice_paid(uuid, text), app_payment_received(text, text, int, text), app_billing_tick(date) from public;
grant execute on function app_billing_start(text, text, date), app_redeem_discount(text, date), app_platform_billing(), app_platform_open_invoices(),
  app_platform_discount(text, int, date, int), app_platform_invoice_paid(uuid, text), app_payment_received(text, text, int, text) to saqrih_app;
grant execute on function app_billing_tick(date) to saqrih_worker;

alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('document.expiry', 'case.update', 'renewal.submitted', 'renewal.reviewed', 'leave.requested', 'leave.decided', 'request.update', 'announcement', 'billing'));
