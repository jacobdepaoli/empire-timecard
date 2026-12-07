-- Proposal attachments (2026-12-07): plans, photos, spec sheets uploaded in the editor.
-- Each entry: { path, name, size, type, customer (sent to the customer), by, at }.
-- Files live in the private "proposals" bucket under <proposal id>/attachments/.
alter table public.proposals add column if not exists attachments jsonb not null default '[]'::jsonb;
