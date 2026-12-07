-- Either/or options on proposals (2026-12-07). Price groups carry `choice` ("Option 1", "Option 2") in the
-- groups JSON; the customer picks one when signing. The picked label is stored here and the proposal's
-- total becomes that option's total.
alter table public.proposals add column if not exists accepted_choice text;
