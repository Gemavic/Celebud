-- Units of each currency per 1 Canadian dollar, refreshed by update-trackers:
-- Bank of Canada where it publishes the currency, CBN for the naira, and
-- ExchangeRate-API's daily reference rate for the rest.
create table if not exists public.fx_rates (
  code text primary key check (code ~ '^[A-Z]{3}$'),
  per_cad numeric not null check (per_cad > 0),
  source text not null,
  source_url text,
  as_of date not null,
  updated_at timestamptz not null default now()
);
alter table public.fx_rates enable row level security;
drop policy if exists "FX rates are public" on public.fx_rates;
create policy "FX rates are public" on public.fx_rates for select using (true);
