-- Job-scoped labor catalog lookup for the proposals Edge Function.
create index if not exists labor_units_active_search_idx on public.labor_units
using gin (to_tsvector('english'::regconfig, category || ' ' || description))
where active;
create or replace function public.find_proposal_labor_units(job_text text, existing_codes text[])
returns table (code text, description text, unit text, hours numeric)
language sql stable security invoker set search_path = ''
as $$
  with terms as (
    select distinct word
    from unnest(tsvector_to_array(to_tsvector('english'::regconfig, left(coalesce(job_text, ''), 12000)))) as term(word)
    where length(word) >= 3
      and word not in ('job', 'work', 'customer', 'specifi', 'propos', 'allow', 'need', 'provid', 'include', 'approv', 'standard')
    order by word
    limit 80
  ), search as (
    select to_tsquery('english'::regconfig, string_agg(quote_literal(word), ' | ')) as query from terms
  ), ranked as (
    select u.code, u.description, u.unit, u.hours,
      ts_rank(to_tsvector('english'::regconfig, u.category || ' ' || u.description), search.query) as score
    from public.labor_units u cross join search
    where u.active and to_tsvector('english'::regconfig, u.category || ' ' || u.description) @@ search.query
    order by score desc, u.code
    limit 100
  ), saved as (
    select u.code, u.description, u.unit, u.hours
    from public.labor_units u
    where u.code = any(coalesce(existing_codes, array[]::text[]))
      or (u.active and u.code in (
        select match[1]
        from regexp_matches(upper(left(coalesce(job_text, ''), 12000)), '\m([A-Z0-9]+(?:-[A-Z0-9]+)+)\M', 'g') as match
        limit 100
      ))
  )
  select * from saved
  union all
  select r.code, r.description, r.unit, r.hours from ranked r
  where not exists (select 1 from saved s where s.code = r.code);
$$;
revoke execute on function public.find_proposal_labor_units(text, text[]) from public, anon, authenticated;
grant execute on function public.find_proposal_labor_units(text, text[]) to service_role;
