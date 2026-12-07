-- Hours log: hours that aren't in time_logs (before the hub, other contractors, classroom hours).
-- Admins add them; the person sees their own. They count toward the running total in Training > My hours.
create table if not exists public.hours_credits (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  kind text not null default 'field' check (kind in ('field', 'classroom')),
  hours numeric not null check (hours > 0 and hours <= 20000),
  label text not null default '',          -- e.g. "All Things Wired 2023-2025"
  date_from date, date_to date,
  note text default '',
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists hours_credits_emp_idx on public.hours_credits (employee_id);
alter table public.hours_credits enable row level security;
drop policy if exists hours_credits_select on public.hours_credits;
create policy hours_credits_select on public.hours_credits for select to authenticated
  using ((employee_id = auth.uid() and public.is_active_employee()) or public.is_admin());
drop policy if exists hours_credits_write on public.hours_credits;
create policy hours_credits_write on public.hours_credits for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
