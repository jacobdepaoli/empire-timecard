-- QuickBooks file sync for Customers (2026-12-07). qb_name = the customer's display name in QuickBooks
-- (set when a QuickBooks list is imported, or when the hub exports a file for QuickBooks), so later
-- imports match the same record instead of adding a duplicate.
alter table public.customers add column if not exists qb_name text, add column if not exists qb_synced_at timestamptz;
create index if not exists customers_qb_name_idx on public.customers (lower(qb_name));
