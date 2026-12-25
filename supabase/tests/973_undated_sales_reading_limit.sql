-- Ventes masquées sans date, retenues par un contrôle (20270104190000) : supprimées 180 jours après la dernière lecture de leur
-- annonce, sauf si une date du jour ou à venir est écrite quelque part. Le comptage lu avant la migration donne les mêmes ventes.
begin;

select plan(5);

create function pg_temp.sale(p_n integer) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8973-' || lpad(p_n::text, 12, '0'))::uuid $$;

-- read : jours depuis last_seen_at (vide : inconnue) ; written : depuis updated_at. state, absent, checked : la présence
-- enregistrée (vide : aucune), les jours depuis le début de l'absence et depuis le dernier inventaire complet.
create temporary table expected (
  n integer, read integer, written integer, state text, absent integer, checked integer, status text, raw jsonb, observations jsonb,
  verdict text
);
insert into expected values
  (1, 181, 0, null, null, null, 'withdrawn', '{}', '[]', 'due'),
  (2, 179, 0, null, null, null, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (3, 300, 0, 'absent', 200, 190, 'withdrawn', '{}', '[]', 'due'),
  (4, 181, 0, 'absent', 60, 0, 'withdrawn', '{}', '[{"title": "?"}]', 'due'),
  (5, 181, 0, 'absent', 10, 0, 'withdrawn', '{}', '[]', 'due'),
  -- Une date à venir : sur l'annonce, l'ancienne d'une vente reportée, puis (13) dans une réponse reçue.
  (6, 300, 0, null, null, null, 'unknown', jsonb_build_object('source_conflicts', jsonb_build_array(jsonb_build_object(
     'field', 'sale_date', 'selected', null, 'alternative', to_char(now() + interval '40 days', 'YYYY-MM-DD')))), '[]', 'date_to_come'),
  (12, 300, 0, null, null, null, 'postponed', '{}', jsonb_build_array(jsonb_build_object(
     'source_name', 'limit-973', 'sale_date', to_char(now() - interval '100 days', 'YYYY-MM-DD'))), 'date_to_come'),
  (13, 300, 0, null, null, null, 'unknown', '{}', '[]', 'date_to_come'),
  -- Une lecture plus récente que last_seen_at : collecte partielle (7 ; 14 par une source sans inventaire), inventaire complet (8).
  (7, 300, 0, null, null, null, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (14, 300, 0, null, null, null, 'withdrawn', '{}', '[{"source_name": "other-973"}]', 'absence_not_proven'),
  (8, 300, 0, 'present', null, 1, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (9, 300, 0, 'present', null, 181, 'withdrawn', '{}', '[]', 'due'),
  (16, 300, 0, null, null, null, 'withdrawn', '{}', '[]', 'due'),
  -- Lecture inconnue : la dernière écriture de la vente.
  (10, null, 179, null, null, null, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (11, null, 181, null, null, null, 'withdrawn', '{}', '[]', 'due'),
  -- Une lecture sous un nom de source que la vente ne connaît pas : à sa seconde adresse (17), à celle d'une observation (18).
  (17, 300, 0, null, null, null, 'withdrawn', '{}', '[]', 'absence_not_proven'),
  (18, 300, 0, null, null, null, 'withdrawn', '{}',
   '[{"source_name": "limit-973", "source_url": "https://second.test/r973/18"}]', 'absence_not_proven'),
  -- Due sans la durée maximale.
  (15, 60, 0, 'absent', 31, 0, 'withdrawn', '{}', '[]', 'due');
insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, raw_payload, observations, last_seen_at, updated_at
)
select pg_temp.sale(n), 'limit-973', 'https://example.test/r973/' || n, 'Sale ' || n, status, null, raw, observations,
       now() - make_interval(days => read), now() - make_interval(days => written)
  from expected;
update public.auction_sales set source_urls = '["https://example.test/r973/17", "https://second.test/r973/17"]'
 where id = pg_temp.sale(17);
insert into app_private.auction_sale_source_presence (
  sale_id, source_name, availability, state, absent_inventories, absent_since, checked_at
)
select pg_temp.sale(n), 'limit-973', 'available', state, case when state = 'absent' then 2 else 0 end,
       now() - make_interval(days => absent), now() - make_interval(days => checked)
  from expected where state is not null;

set local session_replication_role = replica;
insert into public.auction_collection_items (run_id, source_name, source_url, identity_hash, decision, discovered_at)
select gen_random_uuid(), source_name, site || '/r973/' || n, source_name || n || '-' || days, 'excluded',
       now() - make_interval(days => days)
  from (values
    (7, 'limit-973', 'https://example.test', 100), (7, 'limit-973', 'https://example.test', 250),
    (14, 'other-973', 'https://example.test', 100), (16, 'limit-973', 'https://example.test', 181),
    (17, 'reader-973', 'https://second.test', 100), (18, 'reader-973', 'https://second.test', 100)
  ) as item(n, source_name, site, days);
insert into public.information_agent_fact_candidates (case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence)
values (gen_random_uuid(), gen_random_uuid(), pg_temp.sale(13), 'sale_date',
        jsonb_build_object('value', to_char(now() + interval '20 days', 'YYYY-MM-DD')), 'date', 0.9);
set local session_replication_role = origin;

set local role service_role;
create temporary table found on commit drop as
select sale_id, due, kept_by from app_private.undated_sales_without_deadline(now());
create temporary table queued on commit drop as
select sale_id from app_private.sales_due_for_purge(now()) where undated;
reset role;

-- Le comptage, mot pour mot (src/lib/undated-sales-count.test.ts compare les deux textes).
create temporary table counted on commit drop as
with kept as (
  select hidden.id, hidden.source_name, hidden.due, hidden.kept_by, hidden.last_read_at,
         coalesce(hidden.last_read_at <= now() - interval '4320 hours', false) and not exists (
         select 1
           from (
             select stated.value #>> '{}' as text, hidden.dates_from as from_day
               from jsonb_path_query(
                      jsonb_build_array(hidden.sale_procedure, hidden.raw_payload, hidden.observations),
                      'strict $.** ? (exists (@.sale_date) || exists (@.opens_at) || exists (@.closes_at)
                        || exists (@.withdrawn_closing) || @.field == "sale_date")'
                    ) as dated(entry)
              cross join lateral (values
                (dated.entry->'sale_date'), (dated.entry->'opens_at'), (dated.entry->'closes_at'), (dated.entry->'withdrawn_closing'),
                -- Désaccord entre sources (source_conflicts).
                (case when dated.entry->>'field' = 'sale_date' then dated.entry->'selected' end),
                (case when dated.entry->>'field' = 'sale_date' then dated.entry->'alternative' end),
                -- Date lue dans une pièce (pdf_fact_provenance), date acceptée (information_agent_verified_facts).
                (dated.entry #> '{sale_date,value}'), (dated.entry #> '{sale_date,value,value}')
              ) as stated(value)
              where jsonb_typeof(stated.value) = 'string'
             union all
             select publication.new_values->>'sale_date', hidden.dates_from
               from public.information_agent_fact_publications publication
              where publication.sale_id = hidden.id and publication.fact_key = 'sale_date'
             union all
             select candidate.proposed_value->>'value', hidden.dates_from
               from public.information_agent_fact_candidates candidate
              where candidate.sale_id = hidden.id and candidate.fact_key = 'sale_date' and candidate.status <> 'rejected'
             union all
             select hidden.raw_payload->>'kept_until', now()
           ) as given
          where app_private.text_states_day_from(given.text, given.from_day)
       ) as past_limit
    from (
      select sale.id, sale.source_name, sale.sale_procedure, sale.raw_payload, sale.observations, listed.due, listed.kept_by,
             greatest(coalesce(sale.last_seen_at, sale.updated_at), presence.present_at, collected.last_at) as last_read_at,
             now() - case when announced.postponed then app_private.postponed_margin() else interval '0' end as dates_from
        from app_private.undated_sales_without_deadline(now()) listed
        join public.auction_sales sale on sale.id = listed.sale_id
       cross join lateral (
         select coalesce(sale.status, '') = 'postponed'
                  or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)' as postponed
       ) as announced
       cross join lateral (
         select max(source.checked_at) filter (where source.state = 'present') as present_at
           from app_private.auction_sale_source_presence source
          where source.sale_id = sale.id
       ) as presence
       cross join lateral (
         select max(item.discovered_at) as last_at
           from (
             -- Tous les noms de source présents dans les lectures, lus une fois par un saut de nom en nom dans l'index.
             with recursive reader(name) as (
               select min(first.source_name) from public.auction_collection_items first
               union all
               select (select min(next.source_name) from public.auction_collection_items next where next.source_name > reader.name)
                 from reader where reader.name is not null
             )
             select reader.name from reader where reader.name is not null
           ) as known
          cross join (
             select sale.source_url as url
             union
             select listed.url from jsonb_array_elements_text(
               case when jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end
             ) as listed(url)
             union
             select reading.entry->>'source_url' from jsonb_array_elements(
               case when jsonb_typeof(sale.observations) = 'array' then sale.observations else '[]'::jsonb end
             ) as reading(entry)
          ) as page
          cross join lateral (
            select latest.discovered_at
              from public.auction_collection_items latest
             where latest.source_name = known.name and latest.source_url = page.url
             order by latest.discovered_at desc
             limit 1
          ) as item
       ) as collected
    ) as hidden
), traced as (
  select kept.*,
         exists (select 1 from public.user_favorites favorite where favorite.sale_id = sale.id) as followed,
         exists (
           select 1 from public.user_sale_unlocks unlocked
            where unlocked.sale_id = sale.id and unlocked.unlocked_at > now() - interval '24 months'
         ) as unlocked,
         exists (select 1 from public.saved_property_reports report where report.sale_id = sale.id) as reported,
         exists (select 1 from public.lawyer_referral_requests request where request.sale_id = sale.id) as referred,
         -- Les refus de bridge_auction_sales_to_outcome_graph_batch.
         exists (
           select 1 from public.auction_sale_outcome_bridges bridge
            where (bridge.auction_sale_id = sale.id
                   or bridge.source_key = app_private.auction_sale_catalogue_source_key(sale.source_url))
              and (bridge.auction_sale_id <> sale.id
                   or bridge.source_name_snapshot <> sale.source_name
                   or bridge.source_url_snapshot <> sale.source_url)
         ) as bridge_conflict
    from kept
    join public.auction_sales sale on sale.id = kept.id
)
select id, due, past_limit, last_read_at from traced;

select results_eq(
  $$ select n, case when found.due then 'due' else found.kept_by end from expected join found on found.sale_id = pg_temp.sale(n) order by n $$,
  $$ select n, verdict from expected order by n $$,
  'a sale kept without a date to come is due 180 days after the last reading of its listing, not before'
);
select results_eq(
  $$ select sale_id from queued where sale_id in (select pg_temp.sale(n) from expected) order by sale_id $$,
  $$ select pg_temp.sale(n) from expected where verdict = 'due' order by n $$,
  'the purge deletes them as the other undated sales'
);
select results_eq(
  $$ select id from counted where past_limit order by id $$,
  $$ select sale_id from found where due and sale_id <> pg_temp.sale(15) order by sale_id $$,
  'the count read before the migration names the same sales'
);
select is(
  (select array_agg((now()::date - last_read_at::date) order by id) from counted where id in (select pg_temp.sale(n) from unnest(array[7, 8, 10, 14, 17, 18]) as n)),
  array[100, 1, 179, 100, 100, 100], 'the last reading is the latest one known, or the last write'
);
select is(
  (select count(*)::integer from found where due and kept_by is not null), 0, 'a due sale is kept by nothing'
);

select * from finish();
rollback;
