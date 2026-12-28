-- Jalan-Jalan database objects. Safe to run more than once.
-- Tables sit in schema "rag", which the Supabase REST API does not expose. The Worker reads through the
-- functions at the bottom with a publishable key; it cannot write, or read the tables directly.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;
create schema if not exists rag;

do $$ begin create role rag_ingest nologin; exception when duplicate_object then null; end $$;
grant usage on schema rag, extensions to rag_ingest;

create table if not exists rag.wikivoyage_sea (
  id text primary key,
  doc_id text not null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  content_hash text not null,
  -- Half precision: 2 bytes a dimension. No HNSW index: at this size an exact search is fast, never
  -- misses rows when filters are used, and needs no index memory.
  embedding extensions.halfvec(1024) not null,
  updated_at timestamptz not null default now()
);
create index if not exists wikivoyage_sea_doc_idx on rag.wikivoyage_sea (doc_id);
create index if not exists wikivoyage_sea_meta_idx on rag.wikivoyage_sea using gin (metadata jsonb_path_ops);

alter table rag.wikivoyage_sea enable row level security;
drop policy if exists ingest_all on rag.wikivoyage_sea;
create policy ingest_all on rag.wikivoyage_sea to rag_ingest using (true) with check (true);
grant select, insert, update, delete on rag.wikivoyage_sea to rag_ingest;

-- Finds the passages for one question, in one call.
-- `places` holds up to four filters, one for each destination or country the question names. The places take
-- turns, best passage first, so "KL or Malacca?" gets a fair share from both, and a place with little to
-- offer leaves its turns to the others. `filter`, the visitor's own choice, applies to all of them.
-- A section also matches the headings that combine it with another: See finds "See and do".
-- Only the best passage from each part of a section is returned. metadata.context holds that whole part, so
-- the model also reads the neighbouring listings.
create or replace function public.wikivoyage_sea_search(
  query_embedding text, match_count int default 12, filter jsonb default '{}'::jsonb, places jsonb default '[{}]'::jsonb)
returns table (id text, content text, metadata jsonb, score double precision)
language sql stable security definer set search_path = rag, extensions, pg_temp as $$
  with asked as materialized (
    -- Read once. Written inline, Postgres would parse the text again for every row.
    select query_embedding::halfvec(1024) as embedding
  ), wanted as (
    select value as place, ordinality as n from jsonb_array_elements(places) with ordinality order by n limit 4
  ), near as (
    select w.n, c.*
    from wanted w cross join lateral (
      select p.id, p.metadata->>'part' as part, p.embedding <=> (select embedding from asked) as distance
      from rag.wikivoyage_sea p
      where p.metadata @> (w.place || (filter - 'section'))
        and (not filter ? 'section'
             or lower(filter->>'section') = any (string_to_array(lower(p.metadata->>'section'), ' and ')))
      order by distance limit 200
    ) c
  ), best as (
    select distinct on (n, part) * from near order by n, part, distance
  ), turns as (
    select *, row_number() over (partition by n order by distance) as turn from best
  )
  select c.id, c.content, c.metadata || jsonb_build_object('context', (
      select split_part(c.content, E'\n', 1) || E'\n' ||
             string_agg(substr(s.content, strpos(s.content, E'\n') + 1), E'\n' order by s.id)
      from rag.wikivoyage_sea s where s.doc_id = c.doc_id and s.metadata->>'part' = t.part)),
    1 - t.distance as score
  from turns t join rag.wikivoyage_sea c on c.id = t.id
  order by t.turn, t.distance
  limit least(greatest(match_count, 1), 50)
$$;

-- Sections are listed in the order Wikivoyage uses. Headings that only a few articles have are left out.
create or replace function public.wikivoyage_sea_facets()
returns jsonb language sql stable security definer set search_path = rag, pg_temp as $$
  with topics as (
    select distinct string_to_array(lower(section), ' and ') as names
    from (select distinct metadata->>'section' as section from rag.wikivoyage_sea) s
  )
  select jsonb_build_object(
    'country', (select coalesce(jsonb_agg(distinct metadata->>'country'), '[]') from rag.wikivoyage_sea),
    'destination', (select coalesce(jsonb_agg(distinct metadata->>'destination'), '[]') from rag.wikivoyage_sea),
    'section', (select coalesce(jsonb_agg(name order by n), '[]')
      from unnest(array['Understand', 'Talk', 'Get in', 'Get around', 'See', 'Do', 'Learn', 'Buy', 'Eat', 'Drink',
                        'Sleep', 'Stay safe', 'Stay healthy', 'Respect', 'Connect', 'Cope']) with ordinality as s (name, n)
      where exists (select 1 from topics where lower(name) = any (topics.names))))
$$;

create or replace function public.wikivoyage_sea_stats()
returns jsonb language sql stable security definer set search_path = rag, pg_temp as $$
  select jsonb_build_object('chunks', count(*), 'documents', count(distinct doc_id), 'updated_at', max(updated_at))
  from rag.wikivoyage_sea
$$;

do $$ declare f text; begin
  foreach f in array array['wikivoyage_sea_search(text, int, jsonb, jsonb)', 'wikivoyage_sea_facets()', 'wikivoyage_sea_stats()'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated, service_role', f);
  end loop;
end $$;

-- How many questions were asked today. This part is identical in all five RAG repos, which can share a database.
-- The Worker counts a question before it is answered. A day runs from midnight to midnight UTC, like the free
-- allowance of Workers AI. `visitor` is a keyed hash that changes every day, never an address; '' is the whole site.
create table if not exists rag.questions_asked (
  site text not null,
  day date not null,
  visitor text not null,
  asked int not null,
  primary key (site, day, visitor)
);
alter table rag.questions_asked enable row level security;

-- Counts one question and returns 'ok', or returns which limit is used up: 'visitor' or 'site'.
create or replace function public.rag_count_question(site text, visitor text, visitor_limit int, site_limit int)
returns text language plpgsql security definer set search_path = rag, pg_temp as $$
#variable_conflict use_column
declare
  today constant date := (now() at time zone 'utc')::date;
  total int;
begin
  if coalesce($1, '') = '' or coalesce($2, '') = '' then raise exception 'site and visitor are required'; end if;
  -- One statement each, so that questions sent at the same moment cannot slip past a limit together.
  insert into questions_asked as q values ($1, today, $2, 1)
    on conflict (site, day, visitor) do update set asked = q.asked + 1 where q.asked < $3;
  if not found then return 'visitor'; end if;
  insert into questions_asked as q values ($1, today, '', 1)
    on conflict (site, day, visitor) do update set asked = q.asked + 1 where q.asked < $4
    returning q.asked into total;
  if not found then return 'site'; end if;
  if total = 1 then delete from questions_asked q where q.site = $1 and q.day < today; end if;
  return 'ok';
end $$;
revoke all on function public.rag_count_question(text, text, int, int) from public;
grant execute on function public.rag_count_question(text, text, int, int) to anon, authenticated, service_role;
