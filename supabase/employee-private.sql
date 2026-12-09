-- Admin-only employee info: pay, review schedule, private notes, and a dated record log
-- (coachings, warnings, praise, reviews, pay changes). The employee can't read any of it.
-- employees.pay_rate / employees.notes are no longer used by the app (the employee could read their own row).

create table if not exists public.employee_private (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  pay_rate numeric,
  pay_type text not null default 'hourly' check (pay_type in ('hourly', 'salary')),
  pay_effective date,
  review_every_months int check (review_every_months between 1 and 24),
  last_review date,
  next_review date,
  notes text not null default '',
  updated_by uuid references public.employees(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.employee_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  kind text not null default 'note' check (kind in ('note', 'coaching', 'verbal_warning', 'written_warning', 'praise', 'review', 'pay_change', 'other')),
  happened_on date not null default current_date,
  title text not null default '',
  body text not null default '',
  follow_up date,
  created_by uuid references public.employees(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists employee_records_emp_idx on public.employee_records (employee_id, happened_on desc);

alter table public.employee_private enable row level security;
alter table public.employee_records enable row level security;
drop policy if exists employee_private_admin on public.employee_private;
create policy employee_private_admin on public.employee_private for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists employee_records_admin on public.employee_records;
create policy employee_records_admin on public.employee_records for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Pay changes write themselves into the record log.
create or replace function public.log_pay_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare who text;
begin
  if (tg_op = 'INSERT' and new.pay_rate is not null)
     or (tg_op = 'UPDATE' and (new.pay_rate, new.pay_type) is distinct from (old.pay_rate, old.pay_type) and new.pay_rate is not null) then
    select name into who from public.employees where id = auth.uid();
    insert into public.employee_records (employee_id, kind, happened_on, title, body, created_by, created_by_name)
    values (new.employee_id, 'pay_change', coalesce(new.pay_effective, current_date),
      'Pay set to $' || trim(to_char(new.pay_rate, 'FM999,999,990.00')) || case when new.pay_type = 'salary' then ' per year' else ' per hour' end,
      case when tg_op = 'UPDATE' and old.pay_rate is not null then 'Was $' || trim(to_char(old.pay_rate, 'FM999,999,990.00')) || case when old.pay_type = 'salary' then ' per year' else ' per hour' end else '' end,
      auth.uid(), coalesce(who, ''));
  end if;
  new.updated_at := now(); new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;
drop trigger if exists employee_private_pay_log on public.employee_private;
create trigger employee_private_pay_log before insert or update on public.employee_private for each row execute function public.log_pay_change();
