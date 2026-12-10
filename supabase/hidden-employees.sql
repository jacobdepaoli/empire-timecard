-- Hidden ("ghost") accounts, 2026-12-10.
-- employees.is_hidden = true: the person signs in and works normally (e.g. as an admin), but nobody
-- except the super admin (and the person themselves) can see them: not in employee lists, the
-- Crew directory, chat pickers, schedule, timecard approvals, time off, or admin-only records.
-- Only the super admin can set the flag (admin-users function, or Users & Logins).

alter table public.employees add column if not exists is_hidden boolean not null default false;

-- True when the signed-in user may see employee `emp`.
create or replace function public.can_see_employee(emp uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select emp = auth.uid() or public.is_super()
      or not exists (select 1 from public.employees e where e.id = emp and e.is_hidden)
$$;

-- Employees table
drop policy if exists employees_select on public.employees;
create policy employees_select on public.employees for select to authenticated
  using (id = auth.uid() or is_super() or (is_admin() and not is_hidden));
drop policy if exists employees_update on public.employees;
create policy employees_update on public.employees for update to authenticated
  using ((id = auth.uid() and is_active_employee()) or is_super() or (is_admin() and not is_hidden))
  with check ((id = auth.uid() and is_active_employee()) or is_super() or (is_admin() and not is_hidden));

-- Admin views of other people's rows
create or replace function public.can_manage_private(emp uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select public.is_admin() and public.can_see_employee(emp)
     and (emp = auth.uid() or not exists (select 1 from public.employees e where e.id = emp and e.is_super))
$$;

drop policy if exists time_logs_select on public.time_logs;
create policy time_logs_select on public.time_logs for select
  using ((employee_id = auth.uid() and is_active_employee()) or (is_admin() and can_see_employee(employee_id)));
drop policy if exists time_logs_update on public.time_logs;
create policy time_logs_update on public.time_logs for update
  using ((employee_id = auth.uid() and is_active_employee()) or (is_admin() and can_see_employee(employee_id)));
drop policy if exists timecards_select on public.timecards;
create policy timecards_select on public.timecards for select
  using ((employee_id = auth.uid() and is_active_employee()) or (is_admin() and can_see_employee(employee_id)));
drop policy if exists pto_select on public.pto_requests;
create policy pto_select on public.pto_requests for select
  using ((employee_id = auth.uid() and is_active_employee()) or (is_admin() and can_see_employee(employee_id)));
drop policy if exists pto_update on public.pto_requests;
create policy pto_update on public.pto_requests for update
  using ((employee_id = auth.uid() and status = 'Pending') or (is_admin() and can_see_employee(employee_id)));

-- Directory / chat functions
create or replace function public.crew_directory()
returns table(id uuid, name text, role text, photo_url text) language sql stable security definer set search_path to '' as $$
  select e.id, e.name, e.role, e.photo_url
  from public.employees e
  where e.active and not e.is_owner and public.is_active_employee() and public.can_see_employee(e.id)
  order by e.name
$$;

create or replace function public.crew_profiles()
returns table(id uuid, name text, nickname text, role text, photo_url text, bio text, hometown text, favorite_tool text, fun_fact text, birthday_md text, hire_date date, phone text, is_admin boolean)
language sql stable security definer set search_path to '' as $$
  select e.id, e.name, e.nickname, e.role, e.photo_url, e.bio, e.hometown, e.favorite_tool, e.fun_fact,
         case when e.show_birthday and e.birthday is not null then to_char(e.birthday, 'MM-DD') end,
         e.hire_date,
         case when e.share_phone then e.phone end,
         e.is_admin
  from public.employees e
  where e.active and not e.is_owner and public.is_active_employee() and public.can_see_employee(e.id)
  order by e.name
$$;

create or replace function public.conversation_people(p_conv uuid)
returns table(id uuid, name text, photo_url text, role text) language sql stable security definer set search_path to '' as $$
  select e.id, e.name, e.photo_url, e.role from public.conversation_members m join public.employees e on e.id = m.employee_id
  where m.conversation_id = p_conv and e.active and public.can_access_conversation(p_conv) and public.can_see_employee(e.id)
    and exists (select 1 from public.conversations c where c.id = p_conv and c.kind <> 'channel')
  order by e.name
$$;

-- Nobody can start a DM with, or add to a group, someone they can't see.
create or replace function public.start_dm(p_other uuid)
returns uuid language plpgsql security definer set search_path to '' as $$
declare v uuid;
begin
  if not public.is_active_employee() or p_other = auth.uid()
     or not exists (select 1 from public.employees where id = p_other and active)
     or not public.can_see_employee(p_other) then
    raise exception 'Not allowed';
  end if;
  select c.id into v from public.conversations c
   where c.kind = 'dm'
     and exists (select 1 from public.conversation_members m where m.conversation_id = c.id and m.employee_id = auth.uid())
     and exists (select 1 from public.conversation_members m where m.conversation_id = c.id and m.employee_id = p_other)
   limit 1;
  if v is null then
    insert into public.conversations (kind, created_by) values ('dm', auth.uid()) returning id into v;
    insert into public.conversation_members (conversation_id, employee_id) values (v, auth.uid()), (v, p_other);
  end if;
  return v;
end $$;

create or replace function public.create_group(p_name text, p_members uuid[], p_topic text default '')
returns uuid language plpgsql security definer set search_path to '' as $$
declare v uuid; n text := btrim(coalesce(p_name, ''));
begin
  if not public.is_active_employee() then raise exception 'Not allowed'; end if;
  if n = '' then raise exception 'Name the group.'; end if;
  insert into public.conversations (kind, name, topic, created_by) values ('group', left(n, 60), left(btrim(coalesce(p_topic, '')), 200), auth.uid()) returning id into v;
  insert into public.conversation_members (conversation_id, employee_id)
    select v, e.id from public.employees e
    where e.active and (e.id = auth.uid() or (e.id = any(coalesce(p_members, '{}')) and public.can_see_employee(e.id)))
  on conflict do nothing;
  return v;
end $$;

create or replace function public.add_group_members(p_conv uuid, p_members uuid[])
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.conversations where id = p_conv and kind = 'group') or not public.can_edit_conversation(p_conv) then raise exception 'Not allowed'; end if;
  insert into public.conversation_members (conversation_id, employee_id)
    select p_conv, e.id from public.employees e
    where e.active and e.id = any(coalesce(p_members, '{}')) and public.can_see_employee(e.id)
  on conflict do nothing;
end $$;

-- No birthday/anniversary posts for hidden people.
do $$ begin
  execute replace(pg_get_functiondef('public.post_celebrations'::regproc),
    'where active and not is_owner loop', 'where active and not is_owner and not is_hidden loop');
end $$;

-- Only the super admin (or the admin-users function) can change the hidden flag.
create or replace function public.guard_employee_update()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then return new; end if;   -- service role (admin-users function, SQL editor)
  if old.is_super and auth.uid() <> old.id then
    raise exception 'This profile is locked. Only % can change it.', old.name;
  end if;
  if new.email is distinct from old.email or new.is_owner is distinct from old.is_owner
     or new.is_super is distinct from old.is_super or new.id <> old.id then
    raise exception 'Login email, owner, and super admin status can only be changed by the admin-users function';
  end if;
  if (new.is_admin, new.active, new.is_hidden) is distinct from (old.is_admin, old.active, old.is_hidden) and not public.is_super() then
    raise exception 'Only the super admin can change admin rights, hidden status, or turn access on or off';
  end if;
  if not public.is_admin() then
    if (new.role, new.pay_rate, new.gps_required, new.hire_date,
        new.license_number, new.notes, new.qbo_id, new.address, new.city, new.state, new.zip,
        new.emergency_contact, new.emergency_phone, new.can_view_plans)
       is distinct from
       (old.role, old.pay_rate, old.gps_required, old.hire_date,
        old.license_number, old.notes, old.qbo_id, old.address, old.city, old.state, old.zip,
        old.emergency_contact, old.emergency_phone, old.can_view_plans) then
      raise exception 'Only admins can change those fields';
    end if;
    if new.must_change_password and not old.must_change_password then
      raise exception 'Not allowed';
    end if;
  end if;
  return new;
end $$;
