-- Scheduled publishing: an editor saves an article with a future
-- date/time; it stays hidden (is_published = false) until then, and this job
-- publishes it, dated to the scheduled moment so it appears as new.
alter table public.media_content
  add column if not exists scheduled_publish_at timestamptz;

create index if not exists media_content_scheduled_idx
  on public.media_content (scheduled_publish_at)
  where scheduled_publish_at is not null;

create or replace function public.publish_scheduled_articles()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n integer;
begin
  update public.media_content
     set is_published = true,
         published_at = scheduled_publish_at,
         scheduled_publish_at = null,
         updated_at = now()
   where scheduled_publish_at is not null
     and scheduled_publish_at <= now()
     and is_published = false;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.publish_scheduled_articles() from public, anon, authenticated;

-- Every minute, so an article goes live within a minute of its time.
select cron.unschedule(jobid) from cron.job where jobname = 'publish-scheduled-articles';
select cron.schedule('publish-scheduled-articles', '* * * * *', 'select public.publish_scheduled_articles();');
