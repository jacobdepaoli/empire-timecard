-- Timecards by pay period with three approvals: employee signs -> manager approves -> final (Jacob or Candace).
-- Pay periods: two weeks, Sunday to Saturday, counted from payroll_settings.period_anchor (Sun 2026-11-29).
-- Every write goes through timecard_sign / timecard_act, which check who may do what. Hours are added up
-- on the server from time_logs, so a timecard always matches the clock.

create table if not exists public.payroll_settings (
  id int primary key default 1 check (id = 1),
  period_anchor date not null default '2026-11-29',
  period_days int not null default 14 check (period_days between 7 and 31),
  manager_id uuid references public.employees(id) on delete set null,
  final_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now()
);
insert into public.payroll_settings (id, period_anchor, period_days, manager_id, final_ids)
values (1, '2026-11-29', 14, '77f07dea-860f-422b-8163-89ba89d22c8e',
        array['85726424-95f6-4206-b940-3084b2285086', '5194f67f-c4af-4df3-ab60-bbd035574e8a']::uuid[])
on conflict (id) do nothing;
alter table public.payroll_settings enable row level security;
drop policy if exists payroll_settings_select on public.payroll_settings;
create policy payroll_settings_select on public.payroll_settings for select to authenticated using (public.is_active_employee());
drop policy if exists payroll_settings_write on public.payroll_settings;
create policy payroll_settings_write on public.payroll_settings for update to authenticated using (public.is_super()) with check (public.is_super());

alter table public.timecards
  add column if not exists period_end date,
  add column if not exists stage text not null default 'manager',
  add column if not exists mgr_by uuid, add column if not exists mgr_name text not null default '', add column if not exists mgr_at timestamptz,
  add column if not exists final_by uuid, add column if not exists final_name text not null default '', add column if not exists final_at timestamptz,
  add column if not exists return_note text not null default '', add column if not exists returned_by text not null default '', add column if not exists returned_at timestamptz;
alter table public.timecards drop constraint if exists timecards_stage_check;
alter table public.timecards add constraint timecards_stage_check check (stage in ('manager', 'final', 'approved', 'returned'));

-- Direct writes are closed; the functions below are the only way in. (Super admin can still delete.)
drop policy if exists timecards_insert on public.timecards;
drop policy if exists timecards_update on public.timecards;

create or replace function public.pt_date(ts timestamptz) returns date language sql immutable as $$ select (ts at time zone 'America/Los_Angeles')::date $$;

-- Start of the pay period a date falls in.
create or replace function public.pay_period_start(d date) returns date language sql stable security definer set search_path = '' as $$
  select s.period_anchor + (floor((d - s.period_anchor)::numeric / s.period_days) * s.period_days)::int from public.payroll_settings s where s.id = 1
$$;

-- Employee signs their own timecard for an ended pay period (or re-signs one that was sent back).
create or replace function public.timecard_sign(p_start date, p_signature text) returns public.timecards
language plpgsql security definer set search_path = '' as $$
declare
  me public.employees; s public.payroll_settings; p_end date; cur public.timecards; out public.timecards;
  ent jsonb; hrs numeric;
begin
  select * into me from public.employees where id = auth.uid() and active and not is_owner;
  if me.id is null then raise exception 'Only active crew can sign timecards.'; end if;
  select * into s from public.payroll_settings where id = 1;
  if (p_start - s.period_anchor) % s.period_days <> 0 then raise exception 'That is not the start of a pay period.'; end if;
  p_end := p_start + s.period_days - 1;
  if public.pt_date(now()) <= p_end then raise exception 'This pay period ends %. You can sign it after that.', to_char(p_end, 'Dy Mon FMDD'); end if;
  if coalesce(length(p_signature), 0) < 200 then raise exception 'Please sign to certify your hours.'; end if;
  if exists (select 1 from public.time_logs where employee_id = me.id and clock_out is null and public.pt_date(clock_in) between p_start and p_end) then
    raise exception 'You are still clocked in on a shift in this pay period. Clock out first.';
  end if;
  select * into cur from public.timecards where employee_id = me.id and week_start = p_start;
  if cur.id is not null and cur.stage <> 'returned' then raise exception 'This timecard is already signed.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'job', l.job_name, 'in', l.clock_in, 'out', l.clock_out,
           'hrs', round((extract(epoch from (l.clock_out - l.clock_in)) / 3600)::numeric, 2)) order by l.clock_in), '[]'::jsonb),
         coalesce(round(sum(extract(epoch from (l.clock_out - l.clock_in)) / 3600)::numeric, 2), 0)
    into ent, hrs
    from public.time_logs l where l.employee_id = me.id and l.clock_out is not null and public.pt_date(l.clock_in) between p_start and p_end;
  insert into public.timecards as t (employee_id, employee_name, week_start, period_end, total_hours, entries, status, signature, submitted_at,
      stage, mgr_by, mgr_name, mgr_at, final_by, final_name, final_at, approved_by, approved_at, return_note, returned_by, returned_at)
  values (me.id, me.name, p_start, p_end, hrs, ent, 'Submitted', p_signature, now(),
      case when me.id = s.manager_id then 'final' else 'manager' end, null, '', null, null, '', null, '', null, '', '', null)
  on conflict (employee_id, week_start) do update set
      employee_name = excluded.employee_name, period_end = excluded.period_end, total_hours = excluded.total_hours, entries = excluded.entries,
      status = 'Submitted', signature = excluded.signature, submitted_at = now(), stage = excluded.stage,
      mgr_by = null, mgr_name = '', mgr_at = null, final_by = null, final_name = '', final_at = null, approved_by = '', approved_at = null
  returning * into out;
  return out;
end $$;

-- Manager or final approver acts on a timecard: approve, or send it back to the employee with a note.
-- Manager step: the manager, or Jacob/Candace covering. Final step: Jacob or Candace. Nobody approves their own.
create or replace function public.timecard_act(p_id uuid, p_action text, p_note text default '') returns public.timecards
language plpgsql security definer set search_path = '' as $$
declare me public.employees; s public.payroll_settings; c public.timecards; out public.timecards; can boolean;
begin
  select * into me from public.employees where id = auth.uid() and active;
  select * into s from public.payroll_settings where id = 1;
  select * into c from public.timecards where id = p_id for update;
  if me.id is null or c.id is null then raise exception 'Timecard not found.'; end if;
  if c.employee_id = me.id then raise exception 'You can''t approve your own timecard.'; end if;
  can := case c.stage when 'manager' then me.id = s.manager_id or me.id = any(s.final_ids) when 'final' then me.id = any(s.final_ids) else false end;
  if not can then raise exception 'This timecard isn''t waiting on you.'; end if;
  if p_action = 'approve' then
    if c.stage = 'manager' then
      update public.timecards set stage = 'final', mgr_by = me.id, mgr_name = me.name, mgr_at = now() where id = p_id returning * into out;
    else
      update public.timecards set stage = 'approved', status = 'Approved', final_by = me.id, final_name = me.name, final_at = now(),
        approved_by = me.name, approved_at = now() where id = p_id returning * into out;
    end if;
  elsif p_action = 'return' then
    if coalesce(trim(p_note), '') = '' then raise exception 'Say what needs fixing so they know what to change.'; end if;
    update public.timecards set stage = 'returned', status = 'Returned', return_note = left(trim(p_note), 500), returned_by = me.name, returned_at = now()
      where id = p_id returning * into out;
  else raise exception 'Unknown action.'; end if;
  return out;
end $$;

revoke all on function public.timecard_sign(date, text), public.timecard_act(uuid, text, text), public.pay_period_start(date) from public, anon;
grant execute on function public.timecard_sign(date, text), public.timecard_act(uuid, text, text), public.pay_period_start(date) to authenticated;

-- Push when a timecard moves to the next step (the notify function picks who hears about it).
drop trigger if exists push_timecard_stage on public.timecards;
create trigger push_timecard_stage after insert or update on public.timecards for each row
  when (new.stage is not null) execute function public.push_row_event('timecard_stage');

-- Once a day (8:05 AM Pacific in winter, 9:05 in summer): sign reminders after a pay period ends,
-- and nudges to approvers while cards are waiting on them.
select cron.unschedule('empire-payroll-daily') where exists (select 1 from cron.job where jobname = 'empire-payroll-daily');
select cron.schedule('empire-payroll-daily', '5 16 * * *', $$select public.send_push_event('{"event":"payroll_daily"}'::jsonb)$$);
