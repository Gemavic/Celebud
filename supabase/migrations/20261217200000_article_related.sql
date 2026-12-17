-- Related-article linking
-- ------------------------------------------------------------------
-- Every published original article gets its 8 most closely related
-- articles, scored by TF-IDF cosine similarity over its words:
--
--   1. Tokenise each article. Words in the title and SEO keywords count
--      3, the description 2, and each use in the body 0.2 (a word's
--      total weight is capped at 6, so one long article cannot swamp it).
--   2. Weight each word by how rare it is across the site
--      (idf = ln(N / articles containing it)). Words in fewer than 2
--      articles cannot link anything; words in more than 20% of them
--      ("nigeria", "people") are too common to mean "related".
--   3. Score every pair of articles by cosine similarity of those weighted
--      word lists, plus 0.05 when they share a category.
--   4. Keep pairs scoring at least 0.04, best 8 per article.
--
-- Only live originals are candidates: never wire copy, unpublished or
-- scheduled pieces, or tributes (which are noindex). A tribute still
-- gets related links of its own.
-- Recomputed every 30 minutes by pg_cron, so a new article is linked
-- from older ones, and to them, within half an hour of going live.

create table if not exists public.article_related (
  article_id uuid not null references public.media_content(id) on delete cascade,
  related_id uuid not null references public.media_content(id) on delete cascade,
  score real not null,
  rank smallint not null,
  primary key (article_id, related_id)
);
create index if not exists article_related_rank on public.article_related (article_id, rank);

alter table public.article_related enable row level security;
drop policy if exists "article_related readable" on public.article_related;
create policy "article_related readable" on public.article_related for select using (true);

create or replace function public.refresh_article_related()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  stop text[] := array[
    'this','that','with','from','your','what','when','where','which','will','have',
    'more','about','their','they','them','than','then','into','also','just','over',
    'after','before','most','some','such','only','other','these','those','there',
    'here','been','were','being','does','each','very','much','many','make','made',
    'need','know','year','years','says','said','like','could','would','should',
    'first','last','time','while','because','still','even','across','under','between',
    'through','during','without','within','against','among','every','both','same',
    'well','back','down','part','take','takes','come','comes','gets','give','gives',
    'nbsp','http','https','celebud','article','articles','news','read','also'
  ];
  n integer;
begin
  create temp table _docs on commit drop as
    select id, category_id, coalesce(is_tribute, false) as is_tribute,
           lower(coalesce(title, '')) as title,
           lower(coalesce(seo_keywords, '')) as kw,
           lower(coalesce(description, '')) as descr,
           lower(regexp_replace(coalesce(content, ''), '<[^>]+>|&[a-z#0-9]+;', ' ', 'gi')) as body
    from media_content
    where is_published and is_manual and media_type = 'article'
      and published_at <= now();

  select count(*) into n from _docs;

  create temp table _vec on commit drop as
  with tok as (
    select id, t as term, 3.0 as w from _docs, regexp_split_to_table(title, '[^a-z0-9]+') t
    union all select id, t, 3.0 from _docs, regexp_split_to_table(kw, '[^a-z0-9]+') t
    union all select id, t, 2.0 from _docs, regexp_split_to_table(descr, '[^a-z0-9]+') t
    union all select id, t, 0.2 from _docs, regexp_split_to_table(body, '[^a-z0-9]+') t
  ),
  tf as (
    select id, term, least(sum(w), 6.0) as w
    from tok
    where length(term) > 3 and term !~ '^[0-9]+$' and term <> all (stop)
    group by id, term
  ),
  df as (select term, count(*) as df from tf group by term)
  select tf.id, tf.term, tf.w * ln(n::numeric / df.df) as v
  from tf join df using (term)
  where df.df >= 2 and df.df <= greatest(3, 0.2 * n);

  create index on _vec (term);

  delete from article_related;

  insert into article_related (article_id, related_id, score, rank)
  with norm as (select id, sqrt(sum(v * v)) as nrm from _vec group by id),
  pairs as (
    select a.id as aid, b.id as bid, sum(a.v * b.v) as dot
    from _vec a join _vec b on a.term = b.term and a.id <> b.id
    group by a.id, b.id
  ),
  scored as (
    select p.aid, p.bid,
           p.dot / nullif(na.nrm * nb.nrm, 0)
             + case when da.category_id is not distinct from db.category_id then 0.05 else 0 end as score
    from pairs p
    join norm na on na.id = p.aid
    join norm nb on nb.id = p.bid
    join _docs da on da.id = p.aid
    join _docs db on db.id = p.bid
    where not db.is_tribute
  ),
  ranked as (
    select aid, bid, score, row_number() over (partition by aid order by score desc) as rk
    from scored where score >= 0.04
  )
  select aid, bid, score, rk from ranked where rk <= 8;

  return (select count(*) from article_related);
end;
$$;

revoke all on function public.refresh_article_related() from public, anon, authenticated;

-- What the site calls: best related articles first, topped up with the
-- newest pieces from the same category when an article has few matches.
create or replace function public.related_articles(p_id uuid, p_limit integer default 6)
returns table (id uuid, title text, slug text, description text, thumbnail_url text, published_at timestamptz)
language sql
stable
set search_path = public
as $$
  with matched as (
    select m.id, m.title, m.slug, m.description, m.thumbnail_url, m.published_at, ar.rank::int as rk
    from article_related ar
    join media_content m on m.id = ar.related_id
    where ar.article_id = p_id and m.is_published and m.published_at <= now()
  ),
  filler as (
    select m.id, m.title, m.slug, m.description, m.thumbnail_url, m.published_at,
           100 + row_number() over (order by m.published_at desc)::int as rk
    from media_content m
    where m.is_published and m.is_manual and m.media_type = 'article'
      and not coalesce(m.is_tribute, false) and m.published_at <= now()
      and m.id <> p_id
      and m.category_id = (select category_id from media_content where media_content.id = p_id)
      and m.id not in (select matched.id from matched)
    order by m.published_at desc
    limit greatest(p_limit, 1)
  )
  select id, title, slug, description, thumbnail_url, published_at
  from (select * from matched union all select * from filler) x
  order by rk
  limit greatest(least(p_limit, 12), 1);
$$;

grant execute on function public.related_articles(uuid, integer) to anon, authenticated;

select public.refresh_article_related();

select cron.unschedule('refresh-article-related')
  where exists (select 1 from cron.job where jobname = 'refresh-article-related');
select cron.schedule('refresh-article-related', '7,37 * * * *', $$select public.refresh_article_related();$$);
