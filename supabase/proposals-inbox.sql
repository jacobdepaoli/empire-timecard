-- Proposals: info@ inbox bot (migration proposals_inbox_bot, applied 2026-12-02).
-- Run after proposals.sql. The edge function `proposals` handles poll_inbox / draft_internal
-- when called with the x-cron-key header.

-- Inbox bot: every email the bot looked at, and what it did with it.
create table if not exists public.inbox_messages (
  id uuid primary key default gen_random_uuid(),
  gmail_id text not null unique,
  thread_id text,
  message_id text,
  from_addr text,
  from_name text,
  subject text,
  snippet text,
  received_at timestamptz,
  kind text not null default 'pending' check (kind in ('pending','lead','reply','acceptance','other','skipped','error')),
  summary text,
  proposal_id uuid references public.proposals(id) on delete set null,
  error text,
  created_at timestamptz not null default now()
);
alter table public.inbox_messages enable row level security;
drop policy if exists im_select on public.inbox_messages;
create policy im_select on public.inbox_messages for select to authenticated using (public.can_propose());

alter table public.proposals add column if not exists reply_flag jsonb;
alter table public.proposal_settings
  add column if not exists inbox_enabled boolean not null default true,
  add column if not exists inbox_auto_draft boolean not null default true,
  add column if not exists inbox_last_check timestamptz,
  add column if not exists inbox_last_error text;

-- reply_flag is server-only like the other workflow fields.
create or replace function public.guard_proposal_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if old.status not in ('draft','review') then raise exception 'This proposal was already sent and can''t be edited. Duplicate it instead.'; end if;
  if (new.number, new.source, new.status, new.stage, new.created_by, new.created_at, new.submitted_at, new.first_approved_by, new.first_approved_at,
      new.final_approved_by, new.final_approved_at, new.sent_at, new.sent_by, new.sent_date, new.token, new.viewed_at, new.accepted_at,
      new.accepted_name, new.accepted_ip, new.accepted_ua, new.declined_at, new.decline_reason, new.signature_path, new.sent_pdf_path,
      new.signed_pdf_path, new.job_id, new.job_number, new.ai_log, new.ai_busy, new.lead, new.settings, new.reply_flag)
     is distinct from
     (old.number, old.source, old.status, old.stage, old.created_by, old.created_at, old.submitted_at, old.first_approved_by, old.first_approved_at,
      old.final_approved_by, old.final_approved_at, old.sent_at, old.sent_by, old.sent_date, old.token, old.viewed_at, old.accepted_at,
      old.accepted_name, old.accepted_ip, old.accepted_ua, old.declined_at, old.decline_reason, old.signature_path, old.sent_pdf_path,
      old.signed_pdf_path, old.job_id, old.job_number, old.ai_log, old.ai_busy, old.lead, old.settings, old.reply_flag) then
    raise exception 'Only the server can change approval, sending, and signing fields.';
  end if;
  return new;
end $$;
revoke execute on function public.guard_proposal_update() from public, anon, authenticated;

-- Shared key the scheduler uses to call the proposals function (random; the live value stays in the database).
insert into public.app_secrets (key, value)
values ('cron_key', replace(replace(encode(extensions.gen_random_bytes(36), 'base64'), '/', '_'), '+', '-'))
on conflict (key) do nothing;

-- Check the lead inbox every 5 minutes (the function does nothing until info@ is connected).
do $$ begin
  if exists (select 1 from cron.job where jobname = 'empire-inbox-poll') then perform cron.unschedule('empire-inbox-poll'); end if;
end $$;
select cron.schedule('empire-inbox-poll', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://rtwcsballappgddiklsh.supabase.co/functions/v1/proposals',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select value from public.app_secrets where key = 'cron_key')),
    body := '{"action":"poll_inbox"}'::jsonb,
    timeout_milliseconds := 60000)
$cron$);
