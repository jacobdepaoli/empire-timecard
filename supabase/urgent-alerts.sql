-- Urgent updates: an admin pushes one to everyone or chosen people. It covers the Home screen until each
-- person acknowledges it; after that, a banner the admin wrote (text, color, emoji) shows on Home until it ends.
create table if not exists public.urgent_alerts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  audience text not null default 'all' check (audience in ('all', 'people')),
  people uuid[] not null default '{}',
  banner_title text not null default '',
  banner_body text not null default '',
  banner_color text not null default '#C0392B',
  banner_emoji text not null default '⚠️',
  banner_until date,                      -- the follow-up banner hides after this day (null = until ended)
  active boolean not null default true,   -- ended alerts show to nobody
  created_by uuid references public.employees(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists public.urgent_acks (
  alert_id uuid not null references public.urgent_alerts(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  acked_at timestamptz not null default now(),
  primary key (alert_id, employee_id)
);

alter table public.urgent_alerts enable row level security;
alter table public.urgent_acks enable row level security;

-- Crew see active alerts meant for them; admins see all.
drop policy if exists urgent_alerts_select on public.urgent_alerts;
create policy urgent_alerts_select on public.urgent_alerts for select to authenticated
  using (public.is_admin() or (public.is_active_employee() and active and (audience = 'all' or auth.uid() = any(people))));
drop policy if exists urgent_alerts_write on public.urgent_alerts;
create policy urgent_alerts_write on public.urgent_alerts for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Everyone acknowledges for themselves (only alerts they can see); admins see every acknowledgement.
drop policy if exists urgent_acks_select on public.urgent_acks;
create policy urgent_acks_select on public.urgent_acks for select to authenticated using (employee_id = auth.uid() or public.is_admin());
drop policy if exists urgent_acks_insert on public.urgent_acks;
create policy urgent_acks_insert on public.urgent_acks for insert to authenticated
  with check (employee_id = auth.uid() and public.is_active_employee()
    and exists (select 1 from public.urgent_alerts a where a.id = alert_id and a.active and (a.audience = 'all' or auth.uid() = any(a.people))));

-- Push it to phones right away (notify function, event "urgent").
drop trigger if exists push_urgent on public.urgent_alerts;
create trigger push_urgent after insert on public.urgent_alerts for each row execute function public.push_row_event('urgent');

-- Live updates on Home when an alert is posted or ended.
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'urgent_alerts') then
    alter publication supabase_realtime add table public.urgent_alerts;
  end if;
end $$;
