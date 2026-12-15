-- Either/or options on proposals (2026-12-07). Price groups carry `choice` ("Option 1", "Option 2") in the
-- groups JSON; the customer picks one when signing. The picked label is stored here and the proposal's
-- total becomes that option's total.
alter table public.proposals add column if not exists accepted_choice text;

-- 2026-12-12: per-proposal permit flag. Unchecked = price box says "Installed, tested..." without "Permitted".
alter table public.proposals add column if not exists permitted boolean not null default true;

-- Per-proposal labor rate ($/hr). Null uses proposal_settings.labor_rate.
alter table public.proposals add column if not exists labor_rate numeric check (labor_rate is null or labor_rate > 0);
