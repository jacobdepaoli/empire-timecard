-- ════════════════════════════════════════════════════════════════════════════
--  Suggestion box, push notifications, personal settings (2026-12-02).
--
--  employees.theme / wallpaper_url / notify_prefs: each person's own settings (they can edit their own row).
--  notify_prefs keys (missing = default): announcements, schedule, messages, timeoff, suggestions (default on),
--  channels (default off).
--  push_subscriptions: one row per device that turned notifications on.
--  Triggers send events to the `notify` Edge Function (pg_net, x-cron-key), which picks recipients,
--  checks their notify_prefs, and sends Web Push. Failures never block the insert/update.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Personal settings ───────────────────────────────────────────────────────
alter table public.employees
  add column if not exists theme text not null default 'light',
  add column if not exists wallpaper_url text default '',
  add column if not exists notify_prefs jsonb not null default '{}'::jsonb;
alter table public.employees drop constraint if exists employees_theme_check;
alter table public.employees add constraint employees_theme_check check (theme in ('light', 'dark', 'system'));

-- Wallpapers: private bucket, each person's own folder (<employee id>/...).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('wallpapers', 'wallpapers', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do nothing;
drop policy if exists wallpapers_own on storage.objects;
create policy wallpapers_own on storage.objects for all to authenticated
  using (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = auth.uid()::text);

-- ─── Push subscriptions ──────────────────────────────────────────────────────
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text default '',
  created_at timestamptz default now(),
  last_ok_at timestamptz
);
create index if not exists push_subscriptions_emp_idx on public.push_subscriptions (employee_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon;
drop policy if exists ps_own on public.push_subscriptions;
create policy ps_own on public.push_subscriptions for all to authenticated
  using (employee_id = auth.uid()) with check (employee_id = auth.uid() and public.is_active_employee());

-- ─── Suggestion box ──────────────────────────────────────────────────────────
create table if not exists public.suggestions (
  id uuid primary key default gen_random_uuid(),
  author_id uuid references public.employees(id) on delete set null,
  author_name text default '',
  title text not null,
  body text default '',
  category text not null default 'Hub app',
  status text not null default 'new' check (status in ('new', 'planned', 'in_progress', 'done', 'declined')),
  response text default '',
  responded_by text default '',
  responded_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index if not exists suggestions_created_idx on public.suggestions (created_at desc);
create table if not exists public.suggestion_votes (
  suggestion_id uuid not null references public.suggestions(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  created_at timestamptz default now(),
  primary key (suggestion_id, employee_id)
);
alter table public.suggestions enable row level security;
alter table public.suggestion_votes enable row level security;
revoke all on public.suggestions, public.suggestion_votes from anon;

drop policy if exists sg_select on public.suggestions;
drop policy if exists sg_insert on public.suggestions;
drop policy if exists sg_update on public.suggestions;
drop policy if exists sg_delete on public.suggestions;
create policy sg_select on public.suggestions for select to authenticated using (public.is_active_employee());
create policy sg_insert on public.suggestions for insert to authenticated
  with check (public.is_active_employee() and author_id = auth.uid() and status = 'new' and coalesce(response, '') = '');
create policy sg_update on public.suggestions for update to authenticated
  using (public.is_admin() or (author_id = auth.uid() and public.is_active_employee()))
  with check (public.is_admin() or (author_id = auth.uid() and public.is_active_employee()));
create policy sg_delete on public.suggestions for delete to authenticated
  using (public.is_admin() or (author_id = auth.uid() and status = 'new'));

-- Authors edit their own wording; only admins set status and respond.
create or replace function public.guard_suggestion_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if auth.uid() is null or public.is_admin() then return new; end if;
  if (new.status, new.response, new.responded_by, new.responded_at, new.author_id, new.author_name, new.created_at)
     is distinct from (old.status, old.response, old.responded_by, old.responded_at, old.author_id, old.author_name, old.created_at) then
    raise exception 'Only admins can change the status or respond.';
  end if;
  return new;
end $$;
drop trigger if exists suggestions_guard on public.suggestions;
create trigger suggestions_guard before update on public.suggestions for each row execute function public.guard_suggestion_update();

drop policy if exists sv_select on public.suggestion_votes;
drop policy if exists sv_insert on public.suggestion_votes;
drop policy if exists sv_delete on public.suggestion_votes;
create policy sv_select on public.suggestion_votes for select to authenticated using (public.is_active_employee());
create policy sv_insert on public.suggestion_votes for insert to authenticated with check (employee_id = auth.uid() and public.is_active_employee());
create policy sv_delete on public.suggestion_votes for delete to authenticated using (employee_id = auth.uid());

-- ─── Events → notify function ────────────────────────────────────────────────
create or replace function public.send_push_event(payload jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://rtwcsballappgddiklsh.supabase.co/functions/v1/notify',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select value from public.app_secrets where key = 'cron_key')),
    body := payload,
    timeout_milliseconds := 15000);
exception when others then
  raise warning 'push event not sent: %', sqlerrm;   -- never block the change itself
end $$;
revoke all on function public.send_push_event(jsonb) from public, anon, authenticated;

create or replace function public.push_row_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.send_push_event(jsonb_build_object('event', tg_argv[0], 'row', to_jsonb(new),
    'old', case when tg_op = 'UPDATE' then to_jsonb(old) end));
  return new;
end $$;

-- Schedule changes arrive in batches (copy a week, multi-day add): one event per statement.
create or replace function public.push_schedule_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into r from new_rows x;
  if jsonb_array_length(r) > 0 then
    perform public.send_push_event(jsonb_build_object('event', 'schedule', 'op', lower(tg_op), 'rows', r));
  end if;
  return null;
end $$;
revoke all on function public.push_row_event(), public.push_schedule_event() from public, anon, authenticated;

drop trigger if exists push_announcement on public.announcements;
create trigger push_announcement after insert on public.announcements for each row execute function public.push_row_event('announcement');
drop trigger if exists push_message on public.messages;
create trigger push_message after insert on public.messages for each row execute function public.push_row_event('message');
drop trigger if exists push_timeoff_new on public.pto_requests;
create trigger push_timeoff_new after insert on public.pto_requests for each row execute function public.push_row_event('timeoff_request');
drop trigger if exists push_timeoff_decided on public.pto_requests;
create trigger push_timeoff_decided after update on public.pto_requests for each row
  when (old.status is distinct from new.status and new.status in ('Approved', 'Denied')) execute function public.push_row_event('timeoff_decision');
drop trigger if exists push_suggestion_new on public.suggestions;
create trigger push_suggestion_new after insert on public.suggestions for each row execute function public.push_row_event('suggestion_new');
drop trigger if exists push_suggestion_update on public.suggestions;
create trigger push_suggestion_update after update on public.suggestions for each row
  when (old.status is distinct from new.status or old.response is distinct from new.response) execute function public.push_row_event('suggestion_update');
drop trigger if exists push_schedule_ins on public.schedule_entries;
create trigger push_schedule_ins after insert on public.schedule_entries referencing new table as new_rows
  for each statement execute function public.push_schedule_event();
drop trigger if exists push_schedule_upd on public.schedule_entries;
create trigger push_schedule_upd after update on public.schedule_entries referencing new table as new_rows
  for each statement execute function public.push_schedule_event();
