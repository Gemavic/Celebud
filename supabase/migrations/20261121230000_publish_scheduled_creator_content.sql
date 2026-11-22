-- Creator Studio videos/posts saved with status 'scheduled' were never
-- published: nothing acted on their scheduled_at. The same every-minute job
-- that publishes scheduled articles now publishes these too.
create or replace function public.publish_scheduled_articles()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n integer; m integer;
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

  update public.creator_content
     set status = 'published',
         published_at = coalesce(published_at, scheduled_at),
         updated_at = now()
   where status = 'scheduled'
     and scheduled_at is not null
     and scheduled_at <= now();
  get diagnostics m = row_count;
  return n + m;
end $$;
