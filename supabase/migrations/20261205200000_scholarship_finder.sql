-- Scholarship Finder: listings come only from each scholarship's official
-- website. scholarship-check re-reads those pages weekly and fills the
-- details (deadline, eligibility, requirements, benefits) from them.
create table if not exists public.scholarships (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9-]{3,90}$'),
  name text not null,
  provider text not null,
  official_url text not null,
  extra_urls text[] not null default '{}',
  host_countries text[] not null default '{}',
  levels text[] not null default '{}',
  funding text check (funding in ('full','partial','varies')),
  summary text,
  eligibility_scope text check (eligibility_scope in ('all','list','unclear')),
  eligible_countries text[] not null default '{}',
  eligibility_note text,
  fields text,
  benefits text[] not null default '{}',
  requirements text[] not null default '{}',
  documents text[] not null default '{}',
  how_to_apply text,
  opens_on date,
  deadline date,
  deadline_note text,
  status text not null default 'unverified' check (status in ('open','upcoming','closed','unverified')),
  last_checked_at timestamptz,
  last_changed_at timestamptz,
  check_error text,
  content_hash text,
  needs_review boolean not null default false,
  review_note text,
  is_published boolean not null default false,
  source text not null default 'editor' check (source in ('editor','discovered')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists scholarships_pub_idx on public.scholarships (is_published, deadline);
alter table public.scholarships enable row level security;
drop policy if exists "Published scholarships are public" on public.scholarships;
create policy "Published scholarships are public" on public.scholarships for select using (is_published or is_admin());
drop policy if exists "Admins manage scholarships" on public.scholarships;
create policy "Admins manage scholarships" on public.scholarships for all using (is_admin()) with check (is_admin());
