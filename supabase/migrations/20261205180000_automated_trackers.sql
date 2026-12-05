-- Automated trackers: new series filled daily by the update-trackers edge
-- function from official sources (CBN, Bank of Canada, IRCC).
alter table public.tracker_entries drop constraint if exists tracker_entries_tracker_check;
alter table public.tracker_entries add constraint tracker_entries_tracker_check
  check (tracker = any (array['ngn-cad','ngn-usd','ngn-gbp','express-entry','fuel-price','boc-rate','proof-of-funds']));
