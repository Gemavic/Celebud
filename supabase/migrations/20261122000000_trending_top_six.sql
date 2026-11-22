-- "Trending" is a computed label, not an editorial flag. Before, pinned
-- articles were exempt from losing it; since almost every original is pinned
-- (to keep it on the site), every article showed a Trending badge. Now: the
-- five most-read published articles of the last 14 days, recomputed every
-- run. Pinning still keeps an article on the site and featured.
create or replace function public.update_trending_featured_flags()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  with top as (
    select id from media_content
     where is_published and media_type = 'article'
       and published_at >= now() - interval '14 days'
     order by views_count desc nulls last, published_at desc
     limit 6
  )
  update media_content m
     set is_trending = (m.id in (select id from top))
   where m.is_trending is distinct from (m.id in (select id from top));

  -- Feature whatever the editorial calendar says is active.
  update media_content
     set is_featured = true, last_featured_at = coalesce(last_featured_at, now())
   where id in (
     select mc.id from media_content mc
     join editorial_features ef on ef.content_id = mc.id
     where ef.is_active = true and ef.end_date >= now()
   );

  -- Expire old featured articles after 30 days, but never pinned ones.
  update media_content
     set is_featured = false
   where is_featured = true
     and is_pinned = false
     and id not in (select content_id from editorial_features where is_active = true and end_date >= now())
     and (last_featured_at is null or last_featured_at < now() - interval '30 days');

  -- A pinned article is always featured.
  update media_content set is_featured = true where is_pinned = true and is_featured = false;
end $$;
