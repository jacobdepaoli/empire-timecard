-- ════════════════════════════════════════════════════════════════════════════
--  Customers tab + Plans & Files (2026-12-02). Run after proposals.sql.
--
--  Customers (admins): customers gain billing details; customer_contacts holds the people;
--  customer_docs holds W-9s, COIs, tax-exempt certificates, contracts, lien waivers, etc.
--  A customer_docs row with no customer_id is one of OUR company documents (our W-9, our COI)
--  that we send to GCs. Files: private bucket customer-docs, admins only.
--
--  Plans & Files: plan_files rows are either a link (to the office server or anywhere) or an
--  uploaded file in the private bucket plans/<job id or "general">/. Visible to admins and to
--  anyone with employees.can_view_plans; admins add, edit, and grant access.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Customers ────────────────────────────────────────────────────────────────
alter table public.customers
  add column if not exists billing_email text default '',
  add column if not exists website text default '',
  add column if not exists payment_terms text default '',
  add column if not exists tax_exempt boolean not null default false,
  add column if not exists active boolean not null default true,
  add column if not exists updated_at timestamptz default now();
-- kind: customer | gc | vendor (vendor/sub = someone we pay; their W-9 goes here for 1099s)
alter table public.customers drop constraint if exists customers_kind_check;
alter table public.customers add constraint customers_kind_check check (kind in ('customer', 'gc', 'vendor'));

create table if not exists public.customer_contacts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  name text not null default '',
  title text default '',
  email text default '',
  phone text default '',
  notes text default '',
  is_primary boolean not null default false,
  created_at timestamptz default now()
);
create index if not exists customer_contacts_cust_idx on public.customer_contacts (customer_id);

create table if not exists public.customer_docs (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete cascade,   -- null = our own company document
  kind text not null default 'other' check (kind in ('w9', 'coi', 'tax_exempt', 'contract', 'credit_app', 'lien_waiver', 'other')),
  title text not null default '',
  file_path text not null,
  file_name text default '',
  file_size bigint default 0,
  expires_on date,
  notes text default '',
  created_by uuid references public.employees(id) on delete set null,
  created_by_name text default '',
  created_at timestamptz default now()
);
create index if not exists customer_docs_cust_idx on public.customer_docs (customer_id, kind);

alter table public.customer_contacts enable row level security;
alter table public.customer_docs enable row level security;
revoke all on public.customer_contacts, public.customer_docs from anon;
drop policy if exists cc_admin on public.customer_contacts;
create policy cc_admin on public.customer_contacts for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists cd_admin on public.customer_docs;
create policy cd_admin on public.customer_docs for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into storage.buckets (id, name, public, file_size_limit)
  values ('customer-docs', 'customer-docs', false, 52428800)   -- 50 MB per file
  on conflict (id) do nothing;
drop policy if exists custdocs_read on storage.objects;
drop policy if exists custdocs_insert on storage.objects;
drop policy if exists custdocs_update on storage.objects;
drop policy if exists custdocs_delete on storage.objects;
create policy custdocs_read on storage.objects for select to authenticated using (bucket_id = 'customer-docs' and public.is_admin());
create policy custdocs_insert on storage.objects for insert to authenticated with check (bucket_id = 'customer-docs' and public.is_admin());
create policy custdocs_update on storage.objects for update to authenticated using (bucket_id = 'customer-docs' and public.is_admin());
create policy custdocs_delete on storage.objects for delete to authenticated using (bucket_id = 'customer-docs' and public.is_admin());

-- ─── Plans & Files ────────────────────────────────────────────────────────────
alter table public.employees add column if not exists can_view_plans boolean not null default false;

create or replace function public.can_view_plans() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.employees where id = auth.uid() and active and (is_admin or can_view_plans))
$$;
revoke all on function public.can_view_plans() from public, anon;
grant execute on function public.can_view_plans() to authenticated;

create table if not exists public.plan_files (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references public.jobs(id) on delete cascade,   -- null = general / company-wide
  folder text not null default 'Plans',
  kind text not null default 'file' check (kind in ('file', 'link')),
  title text not null default '',
  description text default '',
  url text default '',
  file_path text default '',
  file_name text default '',
  file_size bigint default 0,
  created_by uuid references public.employees(id) on delete set null,
  created_by_name text default '',
  created_at timestamptz default now()
);
create index if not exists plan_files_job_idx on public.plan_files (job_id, folder, title);
alter table public.plan_files enable row level security;
revoke all on public.plan_files from anon;
drop policy if exists pf_select on public.plan_files;
drop policy if exists pf_admin on public.plan_files;
create policy pf_select on public.plan_files for select to authenticated using (public.can_view_plans());
create policy pf_admin on public.plan_files for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into storage.buckets (id, name, public, file_size_limit)
  values ('plans', 'plans', false, 104857600)   -- 100 MB per file (plan sets are big)
  on conflict (id) do nothing;
drop policy if exists plans_read on storage.objects;
drop policy if exists plans_insert on storage.objects;
drop policy if exists plans_update on storage.objects;
drop policy if exists plans_delete on storage.objects;
create policy plans_read on storage.objects for select to authenticated using (bucket_id = 'plans' and public.can_view_plans());
create policy plans_insert on storage.objects for insert to authenticated with check (bucket_id = 'plans' and public.is_admin());
create policy plans_update on storage.objects for update to authenticated using (bucket_id = 'plans' and public.is_admin());
create policy plans_delete on storage.objects for delete to authenticated using (bucket_id = 'plans' and public.is_admin());

-- can_view_plans is admin-controlled: add it to the employee self-edit guard (otherwise crew could grant themselves).
-- (Full function: same as schema.sql's guard_employee_update with new.can_view_plans/old.can_view_plans added
--  to the "Only admins can change those fields" tuple. Applied as migration employees_guard_can_view_plans.)
