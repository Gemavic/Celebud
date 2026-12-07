-- Personal tributes (birthdays, celebrations of a person, memorials) stay on
-- the site for families to read and share, but are kept out of Google
-- (noindex, left out of the sitemaps), so Search and AdSense judge CelebUD
-- on its guides and news. Owner's decision, 6 Dec 2026.
alter table public.media_content add column if not exists is_tribute boolean not null default false;

create or replace function public.flag_tribute() returns trigger language plpgsql as $$
begin
  if new.is_manual and new.title ~* '(^\W*(celebrating|hurray)|\mtribute\M|birthday|\mclocks\M|\mturns [0-9]+\M|golden jubilee)' then
    new.is_tribute := true;
  end if;
  return new;
end $$;

drop trigger if exists flag_tribute on public.media_content;
create trigger flag_tribute before insert or update of title, is_manual on public.media_content
  for each row execute function public.flag_tribute();

update public.media_content set is_tribute = true
 where is_manual and title ~* '(^\W*(celebrating|hurray)|\mtribute\M|birthday|\mclocks\M|\mturns [0-9]+\M|golden jubilee)';
