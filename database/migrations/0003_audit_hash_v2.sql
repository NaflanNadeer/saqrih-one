-- M1 review fix: the audit hash chain formatted `at` with the session TimeZone (timestamptz → text),
-- so audit_verify_chain() run in a session with a different time zone reported a false break.
--
-- hash_v 2 hashes `at` as a fixed UTC ISO-8601 string with microseconds, independent of session
-- settings. Rows written before this migration keep hash_v 1 and are verified with the original
-- formula (still session-dependent; pre-production rows only). History is never rewritten.

alter table audit_event add column hash_v smallint not null default 1 check (hash_v in (1, 2));
alter table audit_event alter column hash_v set default 2;

create function audit_hash_input(v smallint, id uuid, at timestamptz, actor uuid, org uuid, action text,
                                 rtype text, rid text, outcome text, req text) returns bytea
  language sql stable set search_path = public as $$
  select convert_to(concat_ws('|', id,
           case when v = 1 then at::text
                else to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
           actor, org, action, rtype, rid, outcome, req), 'UTF8')
$$;

create or replace function audit_event_chain() returns trigger
  language plpgsql security definer set search_path = public as $$
declare
  last_hash bytea;
begin
  perform pg_advisory_xact_lock(7240001);
  select hash into last_hash from audit_event order by seq desc limit 1;
  new.hash_v := 2;  -- never trust a caller-supplied version
  new.prev_hash := last_hash;
  new.hash := sha256(coalesce(last_hash, '\x'::bytea) ||
    audit_hash_input(new.hash_v, new.id, new.at, new.actor_user_id, new.org_id, new.action,
                     new.resource_type, new.resource_id, new.outcome, new.request_id));
  return new;
end $$;

create or replace function audit_verify_chain() returns bigint
  language plpgsql security definer set search_path = public as $$
declare
  r record;
  prev bytea := null;
  expect bytea;
begin
  for r in select * from audit_event order by seq loop
    expect := sha256(coalesce(prev, '\x'::bytea) ||
      audit_hash_input(r.hash_v, r.id, r.at, r.actor_user_id, r.org_id, r.action,
                       r.resource_type, r.resource_id, r.outcome, r.request_id));
    if r.hash <> expect or r.prev_hash is distinct from prev then
      return r.seq;
    end if;
    prev := r.hash;
  end loop;
  return null;
end $$;

revoke execute on function audit_verify_chain() from public;
revoke execute on function audit_hash_input(smallint, uuid, timestamptz, uuid, uuid, text, text, text, text, text) from public;
