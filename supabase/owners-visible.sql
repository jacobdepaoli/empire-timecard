-- Owners (Jodee, Vern) visible in The Crew, Messages, Schedule and the home birthday strip (Jacob, 2026-12-10).
-- Timecard, payroll and approval lists still skip owners. Hidden people (is_hidden) stay hidden.
-- To hide owners again, add `and not e.is_owner` back to both where clauses.
create or replace function public.crew_directory()
 returns table(id uuid, name text, role text, photo_url text)
 language sql stable security definer set search_path to ''
as $function$
  select e.id, e.name, e.role, e.photo_url
  from public.employees e
  where e.active and public.is_active_employee() and public.can_see_employee(e.id)
  order by e.name
$function$;

create or replace function public.crew_profiles()
 returns table(id uuid, name text, nickname text, role text, photo_url text, bio text, hometown text, favorite_tool text, fun_fact text, birthday_md text, hire_date date, phone text, is_admin boolean)
 language sql stable security definer set search_path to ''
as $function$
  select e.id, e.name, e.nickname, e.role, e.photo_url, e.bio, e.hometown, e.favorite_tool, e.fun_fact,
         case when e.show_birthday and e.birthday is not null then to_char(e.birthday, 'MM-DD') end,
         e.hire_date,
         case when e.share_phone then e.phone end,
         e.is_admin
  from public.employees e
  where e.active and public.is_active_employee() and public.can_see_employee(e.id)
  order by e.name
$function$;
