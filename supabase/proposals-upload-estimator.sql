-- 2026-12-04: uploaded proposals + estimator catalog fixes.
-- Run after proposals.sql, proposals-inbox.sql and proposal-labor-catalog.sql.

-- 1) Uploaded proposals: a PDF built outside the hub, stored, read, sent and signed in the hub.
alter table public.proposals drop constraint if exists proposals_source_check;
alter table public.proposals add constraint proposals_source_check check (source in ('walkthrough', 'email', 'upload'));
alter table public.proposals add column if not exists upload_path text;
alter table public.proposals add column if not exists upload_name text;

-- 2) Catalog gaps the estimator kept guessing at (demo, high-bay replacement, occupancy controls).
insert into public.labor_units (code, category, description, unit, hours, source, active) values
  ('DEMO-DEV',      'Demolition', 'Demo: disconnect, make safe and remove device, box and wiring in a demolished wall', 'ea', 0.35, 'company', true),
  ('DEMO-FIX',      'Demolition', 'Demo: remove light fixture (recessed can, track head, troffer) and make safe', 'ea', 0.4, 'company', true),
  ('DEMO-HB',       'Demolition', 'Remove existing warehouse high-bay or strip fixture, separate T12 lamps and ballast', 'ea', 0.5, 'company', true),
  ('LTG-HB-REPL',   'Lighting',   'LED high-bay (UFO or linear) replacing an existing warehouse fixture: hang, connect, set motion sensor', 'ea', 1.3, 'company', true),
  ('LTG-HB-NEW',    'Lighting',   'LED high-bay at a new location with box and support (branch circuit separate)', 'ea', 1.6, 'company', true),
  ('LTG-2X4-REPL',  'Lighting',   'Remove existing 2x4 troffer and install LED lay-in in the same grid opening', 'ea', 1.0, 'company', true),
  ('OCC-WALL',      'Controls',   'Wall occupancy or vacancy sensor switch, new or replacing a switch', 'ea', 0.5, 'company', true),
  ('OCC-CEIL',      'Controls',   'Ceiling occupancy sensor with power pack and low-voltage wiring', 'ea', 1.0, 'company', true),
  ('OCC-ZONE-TEST', 'Controls',   'Program, aim and test one lighting control zone', 'ea', 0.3, 'company', true),
  ('RCW-SURF',      'Raceway',    'Surface metal raceway (Wiremold 500/700 style) with fittings, per 10 ft', '10 ft', 1.2, 'company', true)
on conflict (code) do nothing;

-- 3) Precomputed search column so ranking doesn't re-parse 13,000 descriptions on every draft.
alter table public.labor_units add column if not exists search tsvector
  generated always as (to_tsvector('english'::regconfig, coalesce(category, '') || ' ' || coalesce(description, ''))) stored;
create index if not exists labor_units_search_idx on public.labor_units using gin (search) where active;

-- 4) Catalog lookup, searched one scope line at a time.
-- The old version OR-ed every word of the whole job into one query and kept the top 100, so common words
-- ("circuit", "amp", "volt") filled the list with breakers and starters and the rows the job needed never
-- reached the estimator. Now: every company short-code row is always included (about 60), and each line of
-- the notes gets its own search and keeps its best 6 catalog rows.
create or replace function public.find_proposal_labor_units(job_text text, existing_codes text[])
returns table (code text, description text, unit text, hours numeric)
language sql stable security invoker set search_path = ''
as $$
  with company as (
    select u.code, u.description, u.unit, u.hours, 0 as pri
    from public.labor_units u
    where u.active and u.code !~ '^NEE25-'
  ), saved as (
    select u.code, u.description, u.unit, u.hours, 1 as pri
    from public.labor_units u
    where u.code = any(coalesce(existing_codes, array[]::text[]))
      or (u.active and u.code in (
        select match[1]
        from regexp_matches(upper(left(coalesce(job_text, ''), 12000)), '\m([A-Z0-9]+(?:-[A-Z0-9]+)+)\M', 'g') as match
        limit 100
      ))
  ), lines as (
    select distinct left(btrim(l), 300) as line
    from regexp_split_to_table(left(coalesce(job_text, ''), 12000), E'[\\n;•]+') as l
    where length(btrim(l)) >= 8
    limit 80
  ), queries as (
    select lines.line, (
      select to_tsquery('english'::regconfig, string_agg(quote_literal(word), ' | '))
      from (
        select distinct word
        from unnest(tsvector_to_array(to_tsvector('english'::regconfig, lines.line))) as t(word)
        where length(word) >= 3 and word !~ '^[0-9]'
          and word not in ('job', 'work', 'customer', 'specifi', 'propos', 'allow', 'need', 'provid', 'includ', 'include',
                           'approv', 'standard', 'exist', 'new', 'carri', 'budget', 'price', 'locat', 'area', 'per',
                           'approxim', 'separ', 'addit', 'total', 'base', 'add', 'item', 'verifi', 'final', 'count')
      ) w
    ) as query
    from lines
  ), hits as (
    -- One indexed search per line (labor_units_search_idx), best 6 rows each.
    select h.code, h.description, h.unit, h.hours
    from queries q
    cross join lateral (
      select u.code, u.description, u.unit, u.hours
      from public.labor_units u
      where q.query is not null and u.active
        and u.search @@ q.query
        and u.code ~ '^NEE25-'
      order by ts_rank_cd(u.search, q.query, 1) desc, u.code
      limit 6
    ) h
  ), picked as (
    select distinct on (h.code) h.code, h.description, h.unit, h.hours, 2 as pri
    from hits h
  ), everything as (
    select * from company
    union all select * from saved
    union all select * from picked
  ), uniq as (
    select distinct on (e.code) e.code, e.description, e.unit, e.hours, e.pri
    from everything e
    order by e.code, e.pri
  )
  -- Company rows and saved codes first, so the cap only ever trims catalog matches.
  select uniq.code, uniq.description, uniq.unit, uniq.hours
  from uniq
  order by uniq.pri, uniq.code
  limit 400;
$$;

-- 5) Commercial payment terms (Jacob, 2026-12-04): commercial proposals take a 25% deposit.
alter table public.proposal_settings add column if not exists payment_terms_commercial text
  default 'A 25% deposit is due at acceptance to schedule the work and order materials. The balance is due upon completion.';
update public.proposal_settings set payment_terms_commercial = coalesce(payment_terms_commercial,
  'A 25% deposit is due at acceptance to schedule the work and order materials. The balance is due upon completion.') where id = 1;
