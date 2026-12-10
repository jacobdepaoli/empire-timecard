-- ─── Formation checklist (company setup: licenses, numbers, accounts) ────────────────
-- formation_settings  one row: who can use the checklist (login emails). Super admin always can.
-- formation_items     one row per task: status (todo | waiting | done), what it's waiting on,
--                     notes, website, username. Passwords are NOT stored here.
-- formation_secrets   item -> Supabase Vault secret id. No policies: only the functions below
--                     touch it. The password itself lives in vault.secrets, encrypted at rest.
-- Access: view/add/edit/check off = can_formation(); delete = super admin only (house rule).

create table if not exists public.formation_settings (
  id int primary key default 1 check (id = 1),
  users text[] not null default array[
    'jacob@empireelectricnv.com','candace@empireelectricnv.com','oscar@empireelectricnv.com',
    'jodee@empireelectricnv.com','vern@empireelectricnv.com'],
  updated_at timestamptz not null default now()
);
insert into public.formation_settings (id) values (1) on conflict (id) do nothing;

create or replace function public.can_formation() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.employees e, public.formation_settings s
    where e.id = auth.uid() and e.active and (e.is_super or lower(e.email) = any (select lower(u) from unnest(s.users) u)))
$$;
revoke all on function public.can_formation() from public, anon;
grant execute on function public.can_formation() to authenticated;

alter table public.formation_settings enable row level security;
drop policy if exists fs_select on public.formation_settings;
drop policy if exists fs_update on public.formation_settings;
create policy fs_select on public.formation_settings for select to authenticated using (public.can_formation());
create policy fs_update on public.formation_settings for update to authenticated using (public.is_super()) with check (public.is_super());

create table if not exists public.formation_items (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  category text not null default 'Licenses & permits',
  status text not null default 'todo' check (status in ('todo','waiting','done')),
  waiting_on text,
  due_date date,
  notes text,
  website text,
  username text,
  has_password boolean not null default false,
  sort_order int not null default 0,
  created_by_name text,
  updated_by_name text,
  completed_at timestamptz,
  completed_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Stamp who/when on every change, set completed_* when checked off, keep has_password honest.
create or replace function public.formation_items_stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare who text := (select name from public.employees where id = auth.uid());
begin
  new.updated_at := now();
  new.updated_by_name := coalesce(who, new.updated_by_name);
  if tg_op = 'INSERT' then
    new.created_by_name := coalesce(who, new.created_by_name);
    new.has_password := false;
  else
    new.has_password := exists (select 1 from public.formation_secrets where item_id = new.id);
  end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status is distinct from 'done') then
    new.completed_at := now(); new.completed_by_name := who;
  elsif new.status <> 'done' then
    new.completed_at := null; new.completed_by_name := null;
  end if;
  return new;
end $$;

create table if not exists public.formation_secrets (
  item_id uuid primary key references public.formation_items(id) on delete cascade,
  secret_id uuid not null,
  updated_at timestamptz not null default now(),
  updated_by_name text
);
alter table public.formation_secrets enable row level security;   -- no policies: functions only
revoke all on public.formation_secrets from anon, authenticated;

drop trigger if exists formation_items_stamp on public.formation_items;
create trigger formation_items_stamp before insert or update on public.formation_items
  for each row execute function public.formation_items_stamp();

alter table public.formation_items enable row level security;
drop policy if exists fi_select on public.formation_items;
drop policy if exists fi_insert on public.formation_items;
drop policy if exists fi_update on public.formation_items;
drop policy if exists fi_delete on public.formation_items;
create policy fi_select on public.formation_items for select to authenticated using (public.can_formation());
create policy fi_insert on public.formation_items for insert to authenticated with check (public.can_formation());
create policy fi_update on public.formation_items for update to authenticated using (public.can_formation()) with check (public.can_formation());
create policy fi_delete on public.formation_items for delete to authenticated using (public.is_super());

-- Remove the Vault secret when an item goes away.
create or replace function public.formation_items_cleanup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id in (select secret_id from public.formation_secrets where item_id = old.id);
  return old;
end $$;
drop trigger if exists formation_items_cleanup on public.formation_items;
create trigger formation_items_cleanup before delete on public.formation_items
  for each row execute function public.formation_items_cleanup();

-- Save (or clear, with null/blank) an item's password.
create or replace function public.formation_set_password(p_item uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
declare sid uuid; who text;
begin
  if not public.can_formation() then raise exception 'not allowed' using errcode = '42501'; end if;
  if not exists (select 1 from public.formation_items where id = p_item) then raise exception 'no such item'; end if;
  who := (select name from public.employees where id = auth.uid());
  select secret_id into sid from public.formation_secrets where item_id = p_item;
  if p_password is null or p_password = '' then
    if sid is not null then
      delete from vault.secrets where id = sid;
      delete from public.formation_secrets where item_id = p_item;
    end if;
  elsif sid is null then
    sid := vault.create_secret(p_password, 'formation_' || p_item::text, 'Formation checklist password');
    insert into public.formation_secrets (item_id, secret_id, updated_by_name) values (p_item, sid, who);
  else
    perform vault.update_secret(sid, p_password);
    update public.formation_secrets set updated_at = now(), updated_by_name = who where item_id = p_item;
  end if;
  update public.formation_items set updated_at = now() where id = p_item;  -- trigger refreshes has_password
end $$;

-- Read one item's password (on Reveal / Copy only).
create or replace function public.formation_get_password(p_item uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_formation() then raise exception 'not allowed' using errcode = '42501'; end if;
  return (select d.decrypted_secret from public.formation_secrets f join vault.decrypted_secrets d on d.id = f.secret_id where f.item_id = p_item);
end $$;

revoke all on function public.formation_set_password(uuid, text) from public, anon;
revoke all on function public.formation_get_password(uuid) from public, anon;
revoke all on function public.formation_items_stamp() from public, anon, authenticated;
revoke all on function public.formation_items_cleanup() from public, anon, authenticated;
grant execute on function public.formation_set_password(uuid, text) to authenticated;
grant execute on function public.formation_get_password(uuid) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'formation_items') then
    alter publication supabase_realtime add table public.formation_items;
  end if;
end $$;

-- Starter item (Jacob's example).
insert into public.formation_items (title, category, status, waiting_on, sort_order)
select 'Carson City Business License', 'Licenses & permits', 'waiting', 'Contractor number', 10
where not exists (select 1 from public.formation_items where title = 'Carson City Business License');

-- ─── Formation documents → Resources ──────────────────────────────────────────
-- Uploading a license/confirmation/invoice on a checklist item files it in Resources,
-- folder "Company Licenses & Filings", named YYYY_MM_DD_<name>. Those rows are
-- restricted: only can_formation() people see them (table and storage, path formation/).
alter table public.resources
  add column if not exists restricted boolean not null default false,
  add column if not exists formation_item_id uuid references public.formation_items(id) on delete set null;

drop policy if exists resources_select on public.resources;
drop policy if exists resources_admin_sel on public.resources;
drop policy if exists resources_admin_ins on public.resources;
drop policy if exists resources_admin_upd on public.resources;
create policy resources_select on public.resources for select to authenticated
  using (public.is_active_employee() and (not restricted or public.can_formation()));
create policy resources_admin_sel on public.resources for select to authenticated
  using (public.is_admin() and (not restricted or public.can_formation()));
create policy resources_admin_ins on public.resources for insert to authenticated
  with check (public.is_admin() and (not restricted or public.can_formation()));
create policy resources_admin_upd on public.resources for update to authenticated
  using (public.is_admin() and (not restricted or public.can_formation()))
  with check (public.is_admin() and (not restricted or public.can_formation()));

drop policy if exists resources_files_read on storage.objects;
drop policy if exists resources_files_insert on storage.objects;
drop policy if exists resources_files_update on storage.objects;
create policy resources_files_read on storage.objects for select to authenticated
  using (bucket_id = 'resources' and public.is_active_employee() and (name not like 'formation/%' or public.can_formation()));
create policy resources_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'resources' and public.is_admin() and (name not like 'formation/%' or public.can_formation()));
create policy resources_files_update on storage.objects for update to authenticated
  using (bucket_id = 'resources' and public.is_admin() and (name not like 'formation/%' or public.can_formation()));

-- Who's handling the task (inside or outside, e.g. the CPA compiling the financial statement).
alter table public.formation_items
  add column if not exists handler_name text,
  add column if not exists handler_company text,
  add column if not exists handler_phone text,
  add column if not exists handler_email text,
  add column if not exists handler_address text;

-- Assign an item to someone on the formation team; they get a push notification.
alter table public.formation_items add column if not exists assigned_to uuid references public.employees(id) on delete set null;

create or replace function public.formation_team_member(emp uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.employees e, public.formation_settings s
    where e.id = emp and e.active and (e.is_super or lower(e.email) = any (select lower(u) from unnest(s.users) u)))
$$;
revoke all on function public.formation_team_member(uuid) from public, anon, authenticated;

create or replace function public.formation_assign_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    if not public.formation_team_member(new.assigned_to) then
      raise exception 'Can only assign to someone on the formation team' using errcode = '42501';
    end if;
    if new.assigned_to is distinct from auth.uid() then
      -- Only what the alert needs (never notes, logins, or passwords).
      perform public.send_push_event(jsonb_build_object('event', 'formation_assigned', 'row', jsonb_build_object(
        'id', new.id, 'title', new.title, 'assigned_to', new.assigned_to, 'by', new.updated_by_name)));
    end if;
  end if;
  return new;
end $$;
revoke all on function public.formation_assign_event() from public, anon, authenticated;
drop trigger if exists formation_assign_event on public.formation_items;
create trigger formation_assign_event after insert or update of assigned_to on public.formation_items
  for each row execute function public.formation_assign_event();

-- ─── 2026-12-10: several team members and several outside contacts per item ──────
-- assignees  uuid[] of formation-team employees (replaces assigned_to)
-- contacts   jsonb array of {name, company, phone, email, address} (replaces handler_*)
alter table public.formation_items
  add column if not exists assignees uuid[] not null default '{}',
  add column if not exists contacts jsonb not null default '[]'::jsonb,
  add column if not exists priority boolean not null default false;   -- flagged items sort first, red flag

-- Backfill from the single-value columns (before the new trigger exists, so no alerts go out).
update public.formation_items set assignees = array[assigned_to] where assigned_to is not null and assignees = '{}';
update public.formation_items set contacts = jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
    'name', handler_name, 'company', handler_company, 'phone', handler_phone, 'email', handler_email, 'address', handler_address)))
  where contacts = '[]'::jsonb and coalesce(handler_name, handler_company, handler_phone, handler_email, handler_address) is not null;

create or replace function public.formation_assign_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare added uuid[]; a uuid;
begin
  added := array(select x from unnest(coalesce(new.assignees, '{}')) x
                 where tg_op = 'INSERT' or not (x = any (coalesce(old.assignees, '{}'))));
  foreach a in array added loop
    if not public.formation_team_member(a) then
      raise exception 'Can only assign to people on the formation team' using errcode = '42501';
    end if;
    if a is distinct from auth.uid() then
      -- Only what the alert needs (never notes, logins, or passwords).
      perform public.send_push_event(jsonb_build_object('event', 'formation_assigned', 'row', jsonb_build_object(
        'id', new.id, 'title', new.title, 'assigned_to', a, 'by', new.updated_by_name)));
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists formation_assign_event on public.formation_items;
create trigger formation_assign_event after insert or update of assignees on public.formation_items
  for each row execute function public.formation_assign_event();
-- assigned_to and handler_* are no longer used by the app (kept until the old screen is gone).
