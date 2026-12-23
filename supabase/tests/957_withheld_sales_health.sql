-- 20270103160000 : ventes masquées et annonces refusées par source et par motif (public.admin_withheld_sales_summary)
-- et alerte catalogue.withheld_sales.rise (public.evaluate_withheld_sales_health). Le compte est juste, aucun compte
-- connecté ne le lit, l'alerte ne sonne ni les premiers jours, ni pour un nombre stable, ni sur une petite source ; elle
-- s'ouvre à la hausse et se referme. Lignes annulées en fin de test.
begin;

set local timezone = 'UTC';

select plan(29);

select ok(
  (
    select pg_catalog.bool_and(
      procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    )
    from pg_proc procedure_row
    where procedure_row.oid in (
      'public.admin_withheld_sales_summary()'::regprocedure,
      'public.evaluate_withheld_sales_health(timestamptz)'::regprocedure,
      'app_private.withheld_sales_status(timestamptz)'::regprocedure,
      'app_private.hidden_sales()'::regprocedure,
      'app_private.last_collections(timestamptz)'::regprocedure,
      'app_private.refused_listings(timestamptz)'::regprocedure
    )
  ),
  'les fonctions sont security definer, à search_path vide, et réservées au service'
);

set local role authenticated;
select throws_ok(
  'select public.admin_withheld_sales_summary()', '42501', null, 'un compte connecté ne lit pas le compteur'
);
select throws_ok(
  'select public.evaluate_withheld_sales_health()', '42501', null, 'un compte connecté n''évalue pas l''alerte'
);
reset role;

insert into public.auction_source_state (source_name, enabled) values
  ('pgtap-957-grande', true), ('pgtap-957-petite', true), ('pgtap-957-coupee', false),
  ('pgtap-957-texte', true), ('pgtap-957-panne', true);

create function pg_temp.add_sales(
  p_source text, p_count integer, p_raw jsonb, p_status text default 'upcoming', p_days integer default 20
) returns void
language sql as $$
  insert into public.auction_sales (
    source_name, source_url, status, sale_date, city, property_type, starting_price_eur, raw_payload,
    sale_procedure, sale_venue_type
  )
  select p_source, 'https://example.test/957/' || gen_random_uuid(), p_status,
    current_timestamp + make_interval(days => p_days), 'Alphaville', 'apartment', 90000, p_raw, '{}'::jsonb, 'tribunal'
  from generate_series(1, p_count);
$$;

create function pg_temp.add_run(p_source text, p_ago interval, p_status text, p_items jsonb) returns void
language sql as $$
  with run as (
    insert into public.auction_runs (status, source, started_at, finished_at)
    values (p_status, p_source, current_timestamp - p_ago, current_timestamp - p_ago)
    returning id
  )
  insert into public.auction_collection_items (run_id, source_name, source_url, identity_hash, decision, reason)
  select run.id, p_source, item.url, gen_random_uuid()::text, item.decision, item.reason
  from run cross join jsonb_to_recordset(p_items) as item(url text, decision text, reason text);
$$;

-- « masquées/refusées » d'un motif, « absent » sans ligne.
create function pg_temp.counted(p_source text, p_reason text) returns text
language sql as $$
  select coalesce(
    (select status.hidden_sales || '/' || status.refused_listings
       from app_private.withheld_sales_status() status
      where status.source_name = p_source and status.reason = p_reason),
    'absent'
  );
$$;

create function pg_temp.alert() returns text
language sql as $$
  select coalesce(
    (select status || ':' || severity from public.operational_alerts
      where alert_key = 'catalogue.withheld_sales.rise'),
    'none'
  );
$$;

-- Le compte ---------------------------------------------------------------------------------------------------------
select pg_temp.add_sales('pgtap-957-grande', 5, '{}');
select pg_temp.add_sales('pgtap-957-grande', 2, '{"publication_quarantine": "property_identity_conflict",
  "publication_identity_conflict": {"reason": "ambiguous_persisted_identity"}}', 'quarantined');
select pg_temp.add_sales('pgtap-957-grande', 1, '{"publication_quarantine": "conflicting_sale_procedure"}');
select pg_temp.add_sales('pgtap-957-grande', 1, '{"publication_quarantine": "Une phrase libre, avec un nom"}');
select pg_temp.add_sales('pgtap-957-grande', 1, '{"publication_quarantine": "conflicting_sale_procedure"}', 'upcoming', -20);
select pg_temp.add_sales('pgtap-957-grande', 1, '{"publication_quarantine": "conflicting_sale_procedure"}', 'cancelled');

select is(pg_temp.counted('pgtap-957-grande', 'ambiguous_persisted_identity'), '2/0',
  'le motif précis du conflit d''identité passe avant sa famille');
select is(pg_temp.counted('pgtap-957-grande', 'conflicting_sale_procedure'), '1/0',
  'une vente passée ou annulée n''est pas comptée masquée');
select is(pg_temp.counted('pgtap-957-grande', 'other'), '1/0', 'un texte libre n''est jamais repris comme motif');

select pg_temp.add_run('pgtap-957-grande', interval '3 days', 'succeeded',
  '[{"url": "https://example.test/957/ancien", "decision": "excluded", "reason": "insufficient_listing"}]');
select pg_temp.add_run('pgtap-957-grande', interval '2 days', 'succeeded', '[
  {"url": "https://example.test/957/a", "decision": "published"},
  {"url": "https://example.test/957/b", "decision": "excluded", "reason": "department_missing"},
  {"url": "https://example.test/957/c", "decision": "excluded", "reason": "department_missing"},
  {"url": "https://example.test/957/c", "decision": "excluded", "reason": "department_missing"},
  {"url": "https://example.test/957/d", "decision": "publication_failed", "reason": "Erreur citant Une Personne"},
  {"url": "https://example.test/957/e", "decision": "quarantined", "reason": "finalization_failed: Une Personne"},
  {"url": "https://example.test/957/f", "decision": "expired", "reason": "retention_tombstone"}]');
select pg_temp.add_run('pgtap-957-grande', interval '1 day', 'failed',
  '[{"url": "https://example.test/957/echec", "decision": "excluded", "reason": "insufficient_listing"}]');

select is(pg_temp.counted('pgtap-957-grande', 'department_missing'), '0/2',
  'une annonce au département introuvable est comptée une fois par adresse');
select is(pg_temp.counted('pgtap-957-grande', 'insufficient_listing'), 'absent',
  'seul le dernier passage réussi compte');
select is(
  array[pg_temp.counted('pgtap-957-grande', 'publication_failed'), pg_temp.counted('pgtap-957-grande', 'finalization_failed'),
    pg_temp.counted('pgtap-957-grande', 'expired')],
  array['0/1', '0/1', '0/1'],
  'un message d''erreur est réduit à son code'
);
select ok(
  public.admin_withheld_sales_summary()::text not like '%Personne%'
  and public.admin_withheld_sales_summary()::text not like '%phrase libre%',
  'aucun texte libre ne sort dans le tableau'
);
select is(
  (select jsonb_agg(line ->> 'reason') from jsonb_array_elements(public.admin_withheld_sales_summary() -> 'rows') line
    where line ->> 'source_name' = 'pgtap-957-grande' and line ->> 'usual_hidden' is null),
  '["ambiguous_persisted_identity", "conflicting_sale_procedure", "other", "department_missing", "expired", "finalization_failed", "publication_failed"]'::jsonb,
  'une ligne par motif, sans nombre habituel tant qu''il n''y a pas trois clichés'
);
select is(
  (select jsonb_array_length(line -> 'urls') from jsonb_array_elements(public.admin_withheld_sales_summary() -> 'rows') line
    where line ->> 'source_name' = 'pgtap-957-grande' and line ->> 'reason' = 'department_missing'),
  2, 'chaque ligne donne les adresses des annonces'
);

-- Un mot isolé en minuscules a la forme d'un code : seuls les codes de la liste passent.
select pg_temp.add_sales('pgtap-957-texte', 1, '{"publication_quarantine": "untel"}');
select pg_temp.add_run('pgtap-957-texte', interval '1 hour', 'succeeded', '[
  {"url": "https://example.test/957/t1", "decision": "excluded", "reason": "untel"},
  {"url": "https://example.test/957/t2", "decision": "quarantined", "reason": "untel: suite du message"}]');
select is(pg_temp.counted('pgtap-957-texte', 'other'), '1/2', 'un mot qui n''est pas un code connu devient « other »');
select is(
  (select jsonb_agg(line ->> 'label') from jsonb_array_elements(public.admin_withheld_sales_summary() -> 'rows') line
    where line ->> 'source_name' = 'pgtap-957-texte'),
  '["Autre motif"]'::jsonb, 'chaque ligne porte le libellé de son motif'
);

-- L'alerte ----------------------------------------------------------------------------------------------------------
delete from public.auction_pipeline_observations where source_name = 'withheld-sales';
delete from public.operational_alerts where alert_key = 'catalogue.withheld_sales.rise';

select pg_temp.add_run('pgtap-957-petite', interval '2 days', 'succeeded',
  '[{"url": "https://example.test/957/p1", "decision": "published"}]');
select pg_temp.add_sales('pgtap-957-grande', 20, '{"publication_quarantine": "conflicting_sale_procedure"}');
select public.evaluate_withheld_sales_health(current_timestamp);
select public.evaluate_withheld_sales_health(current_timestamp);
select is(pg_temp.alert(), 'none', 'aucune alerte le premier jour, même avec beaucoup de ventes masquées');
select is(
  (select count(*)::integer from public.auction_pipeline_observations where source_name = 'withheld-sales'),
  1, 'un seul cliché par jour'
);
select ok(
  (select metrics -> 'rows' @> '[{"source": "pgtap-957-petite", "reason": null, "hidden": 0, "refused": 0}]'
      and not metrics -> 'rows' @> '[{"source": "pgtap-957-coupee"}]'
     from public.auction_pipeline_observations where source_name = 'withheld-sales'),
  'le cliché garde une source activée sans rien, pas une source coupée'
);
select ok(
  (select metrics::text not like '%untel%' and metrics::text not like '%Personne%'
     from public.auction_pipeline_observations where source_name = 'withheld-sales'),
  'aucun texte libre n''entre dans le cliché'
);

-- Trois jours de clichés au niveau d'aujourd'hui (24 masquées).
insert into public.auction_pipeline_observations (source_name, observed_at, metrics)
select 'withheld-sales', observation.observed_at - make_interval(days => day), observation.metrics
from public.auction_pipeline_observations observation cross join generate_series(1, 3) day
where observation.source_name = 'withheld-sales';

select public.evaluate_withheld_sales_health(current_timestamp);
select is(pg_temp.alert(), 'none', 'aucune alerte pour un nombre élevé mais stable');

select pg_temp.add_sales('pgtap-957-petite', 4, '{"publication_quarantine": "conflicting_sale_procedure"}');
select pg_temp.add_sales('pgtap-957-coupee', 30, '{"publication_quarantine": "conflicting_sale_procedure"}');
select pg_temp.add_sales('pgtap-957-grande', 11, '{"publication_quarantine": "conflicting_sale_procedure"}');
select public.evaluate_withheld_sales_health(current_timestamp);
select is(pg_temp.alert(), 'none',
  'ni quatre ventes de plus sur une petite source, ni une source coupée, ni moins de moitié en plus n''alertent');

select pg_temp.add_sales('pgtap-957-grande', 1, '{"publication_quarantine": "conflicting_sale_procedure"}');
select public.evaluate_withheld_sales_health(current_timestamp);
select is(pg_temp.alert(), 'open:warning', 'une hausse de moitié ouvre l''alerte');
select is(
  (select details -> 'rises' from public.operational_alerts where alert_key = 'catalogue.withheld_sales.rise'),
  '[{"source": "pgtap-957-grande", "measure": "hidden_sales", "count": 36, "usual": 24,
     "rising_reasons": {"conflicting_sale_procedure": 12}}]'::jsonb,
  'le détail ne porte que la source, la mesure, les nombres et les codes'
);

-- La hausse retombe, les ventes revenant au catalogue : la fermeture attend deux heures sous le seuil.
update public.auction_sales set raw_payload = '{}'::jsonb
where source_name = 'pgtap-957-grande' and status = 'upcoming' and catalogue_quarantined;
select public.evaluate_withheld_sales_health(current_timestamp + interval '1 minute');
select is(pg_temp.alert(), 'open:warning', 'l''alerte reste ouverte juste après la baisse');
select public.evaluate_withheld_sales_health(current_timestamp + interval '3 hours');
select is(pg_temp.alert(), 'resolved:warning', 'l''alerte se referme après deux heures sous le seuil');

-- Refus : dix annonces de plus que l'habituel sur la petite source, les annonces passées ne comptant pas.
select pg_temp.add_run('pgtap-957-petite', interval '1 hour', 'succeeded',
  (select jsonb_agg(jsonb_build_object('url', 'https://example.test/957/p' || n,
    'decision', case when n <= 10 then 'excluded' else 'expired' end, 'reason', 'insufficient_listing'))
   from generate_series(1, 40) n));
select public.evaluate_withheld_sales_health(current_timestamp + interval '4 hours');
select is(
  (select details -> 'rises' from public.operational_alerts
    where alert_key = 'catalogue.withheld_sales.rise' and status = 'open'),
  '[{"source": "pgtap-957-petite", "measure": "refused_listings", "count": 10, "usual": 0,
     "rising_reasons": {"insufficient_listing": 10}}]'::jsonb,
  'une hausse des refus ouvre aussi l''alerte'
);

-- Longue panne : dernier passage réussi il y a dix jours, puis une évaluation par jour sans collecte. -------------------
delete from public.auction_pipeline_observations where source_name = 'withheld-sales';
update public.auction_source_state set suspended_until = current_timestamp where source_name = 'pgtap-957-panne';
select pg_temp.add_run('pgtap-957-panne', interval '10 days', 'succeeded',
  '[{"url": "https://example.test/957/n0", "decision": "published"}]');
select public.evaluate_withheld_sales_health(current_timestamp - make_interval(days => 10 - day))
from generate_series(1, 9) day;
select is(
  (select array_agg(extract(day from current_timestamp - observed_at)::integer order by observed_at)
     from public.auction_pipeline_observations
    where source_name = 'withheld-sales' and metrics -> 'rows' @> '[{"source": "pgtap-957-panne"}]'),
  array[9, 8], 'le cliché d''une source s''arrête trois jours après son dernier passage réussi'
);

select pg_temp.add_sales('pgtap-957-panne', 20, '{"publication_quarantine": "conflicting_sale_procedure"}');
select pg_temp.add_run('pgtap-957-panne', interval '1 minute', 'succeeded',
  (select jsonb_agg(jsonb_build_object('url', 'https://example.test/957/n' || n, 'decision', 'excluded',
    'reason', 'insufficient_listing')) from generate_series(1, 30) n));
select public.evaluate_withheld_sales_health(current_timestamp);
select ok(
  not exists (
    select 1 from public.operational_alerts
    where alert_key = 'catalogue.withheld_sales.rise' and details -> 'rises' @> '[{"source": "pgtap-957-panne"}]'
  )
  and (select bool_and(usual_hidden is null) from app_private.withheld_sales_status()
        where source_name = 'pgtap-957-panne'),
  'la reprise après une longue panne ne sonne pas : l''habituel est inconnu'
);

-- Deux clichés le même jour (évaluations simultanées) ne font qu'un jour de mesure.
insert into public.auction_pipeline_observations (source_name, observed_at, metrics)
select source_name, observed_at, metrics from public.auction_pipeline_observations
where source_name = 'withheld-sales' and observed_at = current_timestamp;
select public.evaluate_withheld_sales_health(current_timestamp + interval '1 day');
select is(
  (select usual_hidden from app_private.withheld_sales_status(current_timestamp + interval '2 days')
    where source_name = 'pgtap-957-panne' and reason = 'conflicting_sale_procedure'),
  null, 'trois clichés sur deux jours ne suffisent pas'
);
select public.evaluate_withheld_sales_health(current_timestamp + interval '2 days');
select is(
  (select usual_hidden from app_private.withheld_sales_status(current_timestamp + interval '3 days')
    where source_name = 'pgtap-957-panne' and reason = 'conflicting_sale_procedure'),
  20, 'après trois jours de reprise, l''habituel est de nouveau connu'
);

select * from finish();
rollback;
