-- ─── Proposals (walkthrough + email-lead proposals, approvals, e-sign acceptance) ───
-- proposal_settings  one row: labor rate, markups, terms, who can use Proposals, first approver (Oscar)
-- labor_units        company labor-hour book (hours per unit). Starter rows are Claude's estimates
--                    marked source='starter' for Jacob to verify; a licensed book can be imported (CSV).
-- proposals          everything about one proposal. Clients edit content; workflow fields (status,
--                    approvals, token, signing, job link) are written only by the `proposals` Edge Function.
-- customers          + kind (customer|gc), contact_name, zip. jobs + job_number (EENV…).
-- storage bucket `proposals` (private): <id>/proposal.pdf, signed.pdf, customer-signature.png

alter table public.customers
  add column if not exists kind text not null default 'customer',
  add column if not exists contact_name text,
  add column if not exists zip text;
alter table public.jobs add column if not exists job_number text;
create unique index if not exists jobs_job_number_key on public.jobs (job_number) where job_number is not null;

create table if not exists public.proposal_settings (
  id int primary key default 1 check (id = 1),
  labor_rate numeric not null default 130,
  depot_markup numeric not null default 20,
  cost_markup numeric not null default 30,
  valid_days int not null default 30,
  payment_terms text not null default 'A 50% deposit is due at acceptance to schedule the work and order materials. The balance is due upon completion.',
  warranty text not null default 'Our workmanship is warranted for one year from completion. Manufacturer warranties apply to equipment and devices.',
  users text[] not null default array['jacob@empireelectricnv.com','oscar@empireelectricnv.com','candace@empireelectricnv.com'],
  first_approver uuid references public.employees(id),
  ai_model text not null default 'claude-opus-5-5',
  updated_at timestamptz not null default now()
);
insert into public.proposal_settings (id, first_approver)
  select 1, (select id from public.employees where email = 'oscar@empireelectricnv.com')
  on conflict (id) do nothing;

create or replace function public.can_propose() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.employees e, public.proposal_settings s
    where e.id = auth.uid() and e.active and (e.is_super or lower(e.email) = any (select lower(u) from unnest(s.users) u)))
$$;
revoke all on function public.can_propose() from public, anon;
grant execute on function public.can_propose() to authenticated;

alter table public.proposal_settings enable row level security;
drop policy if exists ps_select on public.proposal_settings;
drop policy if exists ps_update on public.proposal_settings;
create policy ps_select on public.proposal_settings for select to authenticated using (public.can_propose());
create policy ps_update on public.proposal_settings for update to authenticated using (public.is_super()) with check (public.is_super());

create table if not exists public.labor_units (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  category text not null default 'General',
  description text not null,
  unit text not null default 'ea',
  hours numeric not null check (hours >= 0),
  notes text,
  source text not null default 'company',
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.labor_units enable row level security;
drop policy if exists lu_select on public.labor_units;
drop policy if exists lu_write on public.labor_units;
create policy lu_select on public.labor_units for select to authenticated using (public.can_propose());
create policy lu_write on public.labor_units for all to authenticated using (public.is_super()) with check (public.is_super());

create table if not exists public.proposals (
  id uuid primary key default gen_random_uuid(),
  number text unique,
  source text not null default 'walkthrough' check (source in ('walkthrough','email')),
  status text not null default 'draft' check (status in ('draft','review','approved','sent','viewed','accepted','declined','void')),
  stage text check (stage in ('first','final')),
  kind text not null default 'residential' check (kind in ('residential','commercial')),
  title text not null default '',
  subtitle text not null default '',
  customer_id uuid references public.customers(id) on delete set null,
  customer jsonb not null default '{}'::jsonb,
  site jsonb not null default '{}'::jsonb,
  gc text not null default '',
  prepared_by text not null default 'jacob',
  difficulty numeric not null default 1,
  walk_notes text not null default '',
  overview jsonb not null default '[]'::jsonb,
  scope jsonb not null default '[]'::jsonb,
  groups jsonb not null default '[]'::jsonb,
  notes jsonb not null default '[]'::jsonb,
  exclusions jsonb not null default '[]'::jsonb,
  assumptions jsonb not null default '[]'::jsonb,
  questions jsonb not null default '[]'::jsonb,
  discount jsonb,
  settings jsonb,
  total numeric,
  ai_log jsonb not null default '[]'::jsonb,
  ai_busy boolean not null default false,
  lead jsonb,
  created_by uuid references public.employees(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  first_approved_by uuid references public.employees(id), first_approved_at timestamptz,
  final_approved_by uuid references public.employees(id), final_approved_at timestamptz,
  sent_at timestamptz, sent_by uuid references public.employees(id), sent_date date, valid_until date,
  token text unique,
  viewed_at timestamptz,
  accepted_at timestamptz, accepted_name text, accepted_ip text, accepted_ua text,
  declined_at timestamptz, decline_reason text,
  signature_path text, sent_pdf_path text, signed_pdf_path text,
  job_id uuid references public.jobs(id) on delete set null,
  job_number text,
  last_error text
);
alter table public.proposals enable row level security;
drop policy if exists pr_select on public.proposals;
drop policy if exists pr_insert on public.proposals;
drop policy if exists pr_update on public.proposals;
drop policy if exists pr_delete on public.proposals;
create policy pr_select on public.proposals for select to authenticated using (public.can_propose());
create policy pr_insert on public.proposals for insert to authenticated with check (public.can_propose() and status = 'draft' and token is null);
create policy pr_update on public.proposals for update to authenticated using (public.can_propose()) with check (public.can_propose());
create policy pr_delete on public.proposals for delete to authenticated using (public.is_super());

-- Proposal number EP-YYMMDD-NN (Pacific date), assigned on insert.
create or replace function public.proposal_number() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d text := to_char(now() at time zone 'America/Los_Angeles', 'YYMMDD'); n int;
begin
  if new.number is null then
    select count(*) + 1 into n from public.proposals where number like 'EP-' || d || '-%';
    new.number := 'EP-' || d || '-' || lpad(n::text, 2, '0');
  end if;
  return new;
end $$;
drop trigger if exists proposals_number on public.proposals;
create trigger proposals_number before insert on public.proposals for each row execute function public.proposal_number();

-- Clients edit content only while draft/review; workflow fields are server-only.
create or replace function public.guard_proposal_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if old.status not in ('draft','review') then raise exception 'This proposal was already sent and can''t be edited. Duplicate it instead.'; end if;
  if (new.number, new.source, new.status, new.stage, new.created_by, new.created_at, new.submitted_at, new.first_approved_by, new.first_approved_at,
      new.final_approved_by, new.final_approved_at, new.sent_at, new.sent_by, new.sent_date, new.token, new.viewed_at, new.accepted_at,
      new.accepted_name, new.accepted_ip, new.accepted_ua, new.declined_at, new.decline_reason, new.signature_path, new.sent_pdf_path,
      new.signed_pdf_path, new.job_id, new.job_number, new.ai_log, new.ai_busy, new.lead, new.settings)
     is distinct from
     (old.number, old.source, old.status, old.stage, old.created_by, old.created_at, old.submitted_at, old.first_approved_by, old.first_approved_at,
      old.final_approved_by, old.final_approved_at, old.sent_at, old.sent_by, old.sent_date, old.token, old.viewed_at, old.accepted_at,
      old.accepted_name, old.accepted_ip, old.accepted_ua, old.declined_at, old.decline_reason, old.signature_path, old.sent_pdf_path,
      old.signed_pdf_path, old.job_id, old.job_number, old.ai_log, old.ai_busy, old.lead, old.settings) then
    raise exception 'Only the server can change approval, sending, and signing fields.';
  end if;
  return new;
end $$;
drop trigger if exists proposals_guard on public.proposals;
create trigger proposals_guard before update on public.proposals for each row execute function public.guard_proposal_update();
revoke execute on function public.guard_proposal_update() from public, anon, authenticated;
revoke execute on function public.proposal_number() from public, anon, authenticated;

insert into storage.buckets (id, name, public) values ('proposals', 'proposals', false) on conflict (id) do nothing;
drop policy if exists proposals_files_select on storage.objects;
create policy proposals_files_select on storage.objects for select to authenticated
  using (bucket_id = 'proposals' and public.can_propose());

-- Regular customers
insert into public.customers (name, company, kind, address, city, state)
select 'TMC', 'TMC', 'gc', '716 West 6th Street', 'Reno', 'NV'
where not exists (select 1 from public.customers where company = 'TMC');
insert into public.customers (name, company, kind, address, city, state, zip)
select 'Empire Construction', 'Empire Construction', 'gc', '5001 Convair Dr', 'Carson City', 'NV', '89706'
where not exists (select 1 from public.customers where company = 'Empire Construction');

-- Starter labor units: Claude's starting estimates (source='starter'), hours per unit at standard
-- difficulty. Not copied from any published labor book. Jacob to verify/adjust, or import a licensed book.
insert into public.labor_units (code, category, description, unit, hours, source) values
 ('DEV-REC-NEW','Devices','Receptacle, new work (box, device, plate; wire run counted separately)','ea',0.5,'starter'),
 ('DEV-REC-OLD','Devices','Receptacle, old work in finished wall (cut-in box, fish wire)','ea',1.0,'starter'),
 ('DEV-SW-NEW','Devices','Switch, single-pole or 3-way, new work','ea',0.5,'starter'),
 ('DEV-SW-OLD','Devices','Switch, old work in finished wall','ea',1.0,'starter'),
 ('DEV-DIM','Devices','Dimmer or smart switch, install in existing box','ea',0.4,'starter'),
 ('DEV-GFCI','Devices','GFCI or AFCI/GFCI receptacle, replace existing','ea',0.35,'starter'),
 ('DEV-REPL','Devices','Device replacement (receptacle/switch/plate), like for like','ea',0.25,'starter'),
 ('DEV-USB','Devices','USB/specialty receptacle in existing box','ea',0.35,'starter'),
 ('LTG-CAN-NEW','Lighting','Recessed/wafer light, new work','ea',0.6,'starter'),
 ('LTG-CAN-OLD','Lighting','Recessed/wafer light, remodel in finished ceiling','ea',0.9,'starter'),
 ('LTG-FIX-REPL','Lighting','Light fixture replacement on existing box','ea',0.75,'starter'),
 ('LTG-FIX-NEW','Lighting','New fixture location with box (wire run separate)','ea',1.25,'starter'),
 ('LTG-FAN','Lighting','Ceiling fan with fan-rated box, existing location','ea',1.5,'starter'),
 ('LTG-UCL','Lighting','Under-cabinet LED run with driver/switch','run',2.0,'starter'),
 ('LTG-EXT','Lighting','Exterior wall fixture or motion light','ea',1.0,'starter'),
 ('LTG-COMM-2X4','Lighting','Commercial 2x4 LED troffer, lay-in with whip','ea',0.8,'starter'),
 ('LTG-EXIT','Lighting','Exit/emergency light','ea',0.9,'starter'),
 ('CKT-15-NEW','Circuits','15/20A branch circuit, new construction (to 50 ft, breaker incl.)','ea',1.5,'starter'),
 ('CKT-20-FIN','Circuits','20A branch circuit in finished space (to 50 ft, fishing)','ea',2.5,'starter'),
 ('CKT-240-30','Circuits','30A 240V circuit (dryer, water heater) to 50 ft','ea',3.0,'starter'),
 ('CKT-240-50','Circuits','40-60A 240V circuit (range, EV, spa) to 50 ft','ea',3.5,'starter'),
 ('CKT-EXTRA-FT','Circuits','Extra wire run beyond 50 ft, NM/MC','ft',0.02,'starter'),
 ('EV-CHARGER','Equipment','Hardwired EV charger, mount and terminate (circuit separate)','ea',1.5,'starter'),
 ('HOT-TUB','Equipment','Spa disconnect with GFCI and connection (circuit separate)','ea',2.0,'starter'),
 ('EQ-HVAC','Equipment','HVAC/condenser disconnect and whip','ea',1.5,'starter'),
 ('SMOKE','Safety','Hardwired smoke/CO alarm, interconnected','ea',0.75,'starter'),
 ('PNL-BRK','Panels','Add breaker to existing panel','ea',0.3,'starter'),
 ('PNL-SURGE','Panels','Whole-home surge protector','ea',0.75,'starter'),
 ('PNL-SUB-100','Panels','100A subpanel, set and feed (feeder to 30 ft)','ea',6.0,'starter'),
 ('PNL-REPL-200','Panels','Main panel replacement 200A, reconnect existing circuits','ea',12.0,'starter'),
 ('SVC-200','Panels','200A service upgrade (meter base, main, grounding), utility coordination','ea',16.0,'starter'),
 ('GEN-INTERLOCK','Panels','Generator inlet and interlock kit','ea',4.0,'starter'),
 ('GND-ROD','Grounding','Ground rod and GEC','ea',1.0,'starter'),
 ('GND-BOND','Grounding','Water/gas bonding correction','ea',1.0,'starter'),
 ('CND-EMT-12','Raceway','1/2" EMT installed with fittings and straps','100 ft',5.0,'starter'),
 ('CND-EMT-34','Raceway','3/4" EMT installed with fittings and straps','100 ft',6.0,'starter'),
 ('CND-EMT-1','Raceway','1" EMT installed with fittings and straps','100 ft',8.0,'starter'),
 ('WIRE-PULL','Raceway','Pull wire in conduit, per 100 ft of 3 conductors #12-#10','100 ft',1.0,'starter'),
 ('TRENCH-HAND','Site','Hand trench 18-24 in. and backfill','10 ft',1.0,'starter'),
 ('DATA-DROP','Low voltage','Cat6 drop, terminated both ends and tested','ea',1.25,'starter'),
 ('DATA-PNL','Low voltage','24-port patch panel, terminate and label','ea',3.0,'starter'),
 ('DATA-WAP','Low voltage','Wireless access point mount and connect','ea',0.75,'starter'),
 ('CAM-IP','Low voltage','IP camera mount, aim, and configure','ea',1.25,'starter'),
 ('AV-TV','Low voltage','TV wall mount with in-wall power/data kit','ea',2.0,'starter'),
 ('AC-DOOR','Low voltage','Access control door (reader, lock power, REX, wiring)','door',6.0,'starter'),
 ('SVC-DIAG','Service','Troubleshooting / diagnostic','hr',1.0,'starter'),
 ('GEN-MOB','General','Mobilization, setup, and daily cleanup','day',0.5,'starter'),
 ('GEN-PERMIT','General','Permit pull, inspection scheduling and attendance','ea',1.5,'starter'),
 ('GEN-PATCH','General','Rough patch of access hole (finish by others)','ea',0.25,'starter')
on conflict (code) do nothing;
