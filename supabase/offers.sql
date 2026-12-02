-- ─── Employment offers (Offers tool) ─────────────────────────────────────────
-- offers            one row per offer letter. Admins create/edit drafts; everything after
--                   "Send" (token, status, signing fields, PDFs) is written only by the
--                   `offers` Edge Function (service role). Super admin deletes.
-- offer_signatures  company signature images (data URLs) for Jacob, Candace, Oscar.
--                   Admins read (for previews); only the super admin changes them.
-- app_secrets       server-only key/value store (Gmail OAuth, PDF key). No policies =
--                   no client access at all; only the service role reads it.
-- storage bucket `offers` (private): <offer_id>/offer.pdf, signed.pdf, employee-signature.png

create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),
  role text not null default 'apprentice' check (role in ('apprentice','journeyman')),
  first_name text not null default '',
  last_name text not null default '',
  email text not null default '',
  data jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft','sent','viewed','signed','declined','void')),
  token text unique,
  sent_at timestamptz, sent_by uuid references public.employees(id), sent_date date,
  viewed_at timestamptz,
  signed_at timestamptz, signed_name text, signed_initials text, selected_start_date date,
  signed_ip text, signed_ua text,
  declined_at timestamptz, decline_reason text,
  sent_pdf_path text, signed_pdf_path text, signature_path text,
  last_error text,
  created_by uuid references public.employees(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.offers enable row level security;

drop policy if exists offers_select on public.offers;
drop policy if exists offers_insert on public.offers;
drop policy if exists offers_update on public.offers;
drop policy if exists offers_delete on public.offers;
create policy offers_select on public.offers for select to authenticated using (public.is_admin());
create policy offers_insert on public.offers for insert to authenticated with check (public.is_admin() and status = 'draft' and token is null);
create policy offers_update on public.offers for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy offers_delete on public.offers for delete to authenticated using (public.is_super());

-- Clients may only edit the letter fields, and only while the offer is a draft.
create or replace function public.guard_offer_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;   -- service role (Edge Function)
  if old.status <> 'draft' then raise exception 'This offer was already sent and can''t be edited. Duplicate it instead.'; end if;
  if (new.status, new.token, new.sent_at, new.sent_by, new.sent_date, new.viewed_at, new.signed_at, new.signed_name,
      new.signed_initials, new.selected_start_date, new.signed_ip, new.signed_ua, new.declined_at, new.decline_reason,
      new.sent_pdf_path, new.signed_pdf_path, new.signature_path, new.created_by, new.created_at)
     is distinct from
     (old.status, old.token, old.sent_at, old.sent_by, old.sent_date, old.viewed_at, old.signed_at, old.signed_name,
      old.signed_initials, old.selected_start_date, old.signed_ip, old.signed_ua, old.declined_at, old.decline_reason,
      old.sent_pdf_path, old.signed_pdf_path, old.signature_path, old.created_by, old.created_at) then
    raise exception 'Only the server can change sending and signing fields.';
  end if;
  return new;
end $$;
drop trigger if exists offers_guard on public.offers;
create trigger offers_guard before update on public.offers for each row execute function public.guard_offer_update();

create table if not exists public.offer_signatures (
  signer text primary key check (signer in ('jacob','candace','oscar')),
  data_url text not null,
  updated_at timestamptz not null default now()
);
alter table public.offer_signatures enable row level security;
drop policy if exists offer_sigs_select on public.offer_signatures;
drop policy if exists offer_sigs_write on public.offer_signatures;
create policy offer_sigs_select on public.offer_signatures for select to authenticated using (public.is_admin());
create policy offer_sigs_write on public.offer_signatures for all to authenticated using (public.is_super()) with check (public.is_super());

create table if not exists public.app_secrets (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_secrets enable row level security;   -- intentionally no policies

insert into storage.buckets (id, name, public) values ('offers', 'offers', false) on conflict (id) do nothing;
drop policy if exists offers_files_admin_select on storage.objects;
create policy offers_files_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'offers' and public.is_admin());

-- Lets the Vercel /api/pdf function confirm a caller holds the shared PDF key (app_secrets.pdf_key)
-- without storing the key on Vercel. (migration offers_pdf_key_check)
create or replace function public.check_pdf_key(k text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(length(k) >= 32 and exists (select 1 from public.app_secrets where key = 'pdf_key' and value = k), false)
$$;
revoke all on function public.check_pdf_key(text) from public;
grant execute on function public.check_pdf_key(text) to anon, authenticated;

-- Trigger function only; not callable over the API. (migration offers_guard_revoke_execute)
revoke execute on function public.guard_offer_update() from public, anon, authenticated;
