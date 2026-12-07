-- M17.4: content management. Saqrih staff write help articles, FAQs, guides and product updates (English or
-- Arabic). Draft → in review → published, and a different person must publish than last edited it (editorial
-- review). Every saved version is kept: guides can carry legally relevant information.
-- Also: Saqrih staff get an email when a website message arrives.

create table content_item (
  id            uuid primary key,
  kind          text not null check (kind in ('help', 'faq', 'guide', 'update')),
  slug          text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  lang          text not null check (lang in ('en', 'ar')),
  title         text not null check (length(title) between 1 and 200),
  summary       text not null default '' check (length(summary) <= 400),
  body          text not null default '' check (length(body) <= 50000),
  sources       text not null default '' check (length(sources) <= 2000),  -- legal references, one per line
  status        text not null default 'draft' check (status in ('draft', 'in_review', 'published', 'archived')),
  version       int not null default 1,
  updated_by    uuid references app_user(id) on delete set null,
  reviewed_by   uuid references app_user(id) on delete set null,
  published_at  timestamptz,
  updated_at    timestamptz not null default now(),
  unique (kind, slug, lang)
);
create table content_version (
  content_id  uuid not null references content_item(id) on delete cascade,
  version     int not null,
  status      text not null,
  title       text not null,
  summary     text not null,
  body        text not null,
  sources     text not null,
  changed_by  uuid references app_user(id) on delete set null,
  changed_at  timestamptz not null default now(),
  primary key (content_id, version)
);
alter table content_item enable row level security;
alter table content_version enable row level security;

-- Every insert and every change is kept as a numbered version.
create function content_keep_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into content_version (content_id, version, status, title, summary, body, sources, changed_by)
    values (new.id, new.version, new.status, new.title, new.summary, new.body, new.sources, coalesce(app_current_user(), new.updated_by));
  return new;
end $$;
create trigger content_keep_version after insert or update on content_item for each row execute function content_keep_version();

-- Anyone: published items.
create policy content_public on content_item for select using (status = 'published');
grant select on content_item to saqrih_app;

-- Saqrih staff, through these functions only.
create function app_content_list() returns setof content_item
language sql stable security definer set search_path = public as $$
  select * from content_item where app_current_org_is_platform() order by updated_at desc limit 500
$$;

create function app_content_save(p_id uuid, p_kind text, p_slug text, p_lang text, p_title text, p_summary text, p_body text, p_sources text, p_version int) returns text
language plpgsql security definer set search_path = public as $$
declare v_cur content_item;
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  select * into v_cur from content_item where id = p_id for update;
  if v_cur.id is null then
    insert into content_item (id, kind, slug, lang, title, summary, body, sources, updated_by)
      values (p_id, p_kind, p_slug, p_lang, p_title, p_summary, p_body, p_sources, app_current_user());
    return 'created';
  end if;
  if v_cur.version <> p_version then return 'stale'; end if;
  -- An edit to published content goes back to draft: it must be reviewed again.
  update content_item set slug = p_slug, title = p_title, summary = p_summary, body = p_body, sources = p_sources,
         status = case when status = 'archived' then 'archived' else 'draft' end, version = version + 1,
         updated_by = app_current_user(), reviewed_by = null, updated_at = now()
   where id = p_id;
  return 'saved';
end $$;

-- submit: draft → in_review. publish: in_review → published, by someone other than the last editor. archive.
create function app_content_move(p_id uuid, p_action text) returns text
language plpgsql security definer set search_path = public as $$
declare v_cur content_item;
begin
  if not app_current_org_is_platform() then raise exception 'platform organisation required' using errcode = '42501'; end if;
  select * into v_cur from content_item where id = p_id for update;
  if v_cur.id is null then return 'not_found'; end if;
  if p_action = 'submit' and v_cur.status = 'draft' then
    update content_item set status = 'in_review', version = version + 1, updated_at = now() where id = p_id;
  elsif p_action = 'publish' and v_cur.status = 'in_review' then
    if v_cur.updated_by = app_current_user() then return 'needs_other_reviewer'; end if;
    update content_item set status = 'published', version = version + 1, reviewed_by = app_current_user(), published_at = now(), updated_at = now() where id = p_id;
  elsif p_action = 'archive' and v_cur.status <> 'archived' then
    update content_item set status = 'archived', version = version + 1, updated_at = now() where id = p_id;
  elsif p_action = 'restore' and v_cur.status = 'archived' then
    update content_item set status = 'draft', version = version + 1, updated_at = now() where id = p_id;
  else
    return 'invalid_transition';
  end if;
  return 'ok';
end $$;

create function app_content_versions(p_id uuid) returns setof content_version
language sql stable security definer set search_path = public as $$
  select * from content_version where app_current_org_is_platform() and content_id = p_id order by version desc
$$;

revoke all on function content_keep_version(), app_content_list(), app_content_save(uuid, text, text, text, text, text, text, text, int), app_content_move(uuid, text), app_content_versions(uuid) from public;
grant execute on function app_content_list(), app_content_save(uuid, text, text, text, text, text, text, text, int), app_content_move(uuid, text), app_content_versions(uuid) to saqrih_app;

-- Website messages: Saqrih staff are told by email (no message text in the email; they read it in the app).
create or replace function app_site_lead(p_id uuid, p_kind text, p_name text, p_email text, p_company text, p_employees int, p_message text, p_lang text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email));
begin
  perform pg_advisory_xact_lock(hashtextextended('site-lead', 97));
  if (select count(*) from site_lead where created_at > now() - interval '1 hour') >= 200
     or (select count(*) from site_lead where email = v_email and created_at > now() - interval '1 day') >= 5 then
    return 'busy';
  end if;
  insert into site_lead (id, kind, name, email, company, employees, message, lang)
    values (p_id, p_kind, trim(p_name), v_email, nullif(trim(p_company), ''), p_employees, nullif(trim(p_message), ''), p_lang);
  insert into job (org_id, kind, payload, idempotency_key)
    select id, 'lead.notify', jsonb_build_object('leadId', p_id), 'lead:' || p_id from organisation where kind = 'platform' order by created_at limit 1;
  return 'ok';
end $$;

-- For the worker: the message's sender and company (not its text), and who at Saqrih should hear.
create function app_worker_lead(p_id uuid) returns table (kind text, name text, company text, employees int, recipients text[])
language sql stable security definer set search_path = public as $$
  select l.kind, l.name, l.company, l.employees,
         array(select distinct u.email from membership m join app_user u on u.id = m.user_id join organisation o on o.id = m.org_id
                 join role_permission rp on rp.role_id = m.role_id and rp.permission = 'platform.org.verify'
                where o.kind = 'platform' and m.status = 'active')
    from site_lead l where l.id = p_id and l.handled_at is null
$$;
revoke all on function app_worker_lead(uuid) from public;
grant execute on function app_worker_lead(uuid) to saqrih_worker;

-- Starter help, written about how the product works (no legal advice). Staff edit or archive it like any other item.
insert into content_item (id, kind, slug, lang, title, summary, body, status, published_at) values
  ('0c0e0000-0000-7000-8000-000000000001', 'help', 'getting-started-personal', 'en', 'Getting started with a personal account',
   'Sign up, add your family and their documents, and get reminders.',
   E'## Sign up\nOpen Start free, enter your name and email address, and follow the link we email you.\n\n## Add your family\nOn Family, add yourself first, then your spouse, children or parents. Up to 20 people.\n\n## Add documents\nOpen a person and add their Qatar ID, passport or permit with its expiry date. We remind you before it expires.\n\n## Your data\nAt the bottom of Family you can download a copy of everything, or delete your space for good.',
   'published', now()),
  ('0c0e0000-0000-7000-8000-000000000002', 'help', 'getting-started-personal', 'ar', 'البدء بحساب شخصي',
   'سجّل، وأضف عائلتك ووثائقهم، واحصل على التذكيرات.',
   E'## التسجيل\nافتح «ابدأ مجانًا»، وأدخل اسمك وبريدك الإلكتروني، واتبع الرابط الذي نرسله إليك.\n\n## أضف عائلتك\nفي صفحة العائلة أضف نفسك أولًا، ثم زوجك أو أطفالك أو والديك. حتى 20 شخصًا.\n\n## أضف الوثائق\nافتح صفحة الشخص وأضف بطاقته الشخصية أو جوازه أو تصريحه مع تاريخ الانتهاء. نذكّرك قبل انتهائه.\n\n## بياناتك\nفي أسفل صفحة العائلة يمكنك تنزيل نسخة من كل شيء، أو حذف مساحتك نهائيًا.',
   'published', now()),
  ('0c0e0000-0000-7000-8000-000000000003', 'help', 'link-to-your-employer', 'en', 'Linking your account to your employer',
   'Use the code your employer gives you; see what is shared before you accept.',
   E'## Get a code\nAsk HR for a link code. It looks like ABCD-EFGH-JKMN and works once, for 7 days.\n\n## Check and accept\nOpen Link to an employer, enter the code, and read who is asking and what is shared. Nothing from your personal space is shared.\n\n## End it\nOn the same page, choose End link at any time. Your account stays.',
   'published', now()),
  ('0c0e0000-0000-7000-8000-000000000004', 'help', 'import-employees', 'en', 'Importing employees from Excel',
   'Bring your staff list in from a spreadsheet, check it, then commit.',
   E'## Download the template\nOn Imports, download the template and fill one row per employee.\n\n## Upload and check\nUpload the file. Saqrih One checks every row and lists any problems with the row number. Nothing is saved yet.\n\n## Commit\nWhen the check is clean, commit the import. You can roll it back afterwards if something was wrong.',
   'published', now());
