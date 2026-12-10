-- Manual / schedule-filled time entries (2026-12-10)
-- Admins can add a missed shift by typing the times or by one click from the schedule.
-- Every time entry records where it came from and who added it, so approvers can see it:
--   entry_source: 'clock' (employee clocked in), 'manual' (admin typed it), 'schedule' (admin filled it from the schedule)
--   added_by / added_by_name / added_at: the admin who added a manual or schedule entry
--   edited_by_name / edited_at: last person (other than the employee clocking out) who changed the times or job
-- These columns are set by the database; the browser can't fake them.

alter table public.time_logs
  add column if not exists entry_source text not null default 'clock',
  add column if not exists added_by uuid references public.employees(id) on delete set null,
  add column if not exists added_by_name text not null default '',
  add column if not exists added_at timestamptz,
  add column if not exists edited_by_name text not null default '',
  add column if not exists edited_at timestamptz;

do $$ begin
  alter table public.time_logs add constraint time_logs_entry_source_chk check (entry_source in ('clock', 'manual', 'schedule'));
exception when duplicate_object then null; end $$;

create or replace function public.time_log_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare who text;
begin
  if auth.uid() is null then return new; end if;  -- service role / cron: leave as sent
  select name into who from public.employees where id = auth.uid();
  if tg_op = 'INSERT' then
    if not public.is_admin() then
      new.entry_source := 'clock';
    elsif new.employee_id is distinct from auth.uid() and new.entry_source = 'clock' then
      new.entry_source := 'manual';  -- an admin can't "clock in" someone else
    end if;
    if new.entry_source = 'clock' then
      new.added_by := null; new.added_by_name := ''; new.added_at := null;
    else
      new.added_by := auth.uid(); new.added_by_name := coalesce(who, ''); new.added_at := now();
    end if;
    new.edited_by_name := ''; new.edited_at := null;
  else
    new.entry_source := old.entry_source; new.added_by := old.added_by;
    new.added_by_name := old.added_by_name; new.added_at := old.added_at;
    new.edited_by_name := old.edited_by_name; new.edited_at := old.edited_at;
    -- Mark it edited when someone else changes the times or job, or anyone (an admin) changes their own
    -- start, job, or an already-closed clock-out. Closing your own open shift is a normal clock-out.
    if ((new.clock_in, new.clock_out, new.job_id) is distinct from (old.clock_in, old.clock_out, old.job_id)
        and auth.uid() is distinct from old.employee_id)
       or (new.clock_in, new.job_id) is distinct from (old.clock_in, old.job_id)
       or (old.clock_out is not null and new.clock_out is distinct from old.clock_out) then
      new.edited_by_name := coalesce(who, ''); new.edited_at := now();
    end if;
  end if;
  return new;
end $$;
revoke all on function public.time_log_audit() from public, anon, authenticated;

drop trigger if exists time_logs_audit on public.time_logs;
create trigger time_logs_audit before insert or update on public.time_logs
  for each row execute function public.time_log_audit();

-- Timecards: carry source / added-by into the signed snapshot so approvers see it.
create or replace function public.timecard_sign(p_start date, p_signature text)
 returns public.timecards
 language plpgsql security definer set search_path to ''
as $function$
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
           'hrs', round((extract(epoch from (l.clock_out - l.clock_in)) / 3600)::numeric, 2),
           'src', l.entry_source, 'by', l.added_by_name, 'edited', l.edited_by_name) order by l.clock_in), '[]'::jsonb),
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
end $function$;
