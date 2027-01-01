-- Dossier du terrain gardé par vente (20270106000200) : une ligne par vente, réservée au serveur, emportée avec la vente.
begin;
select plan(17);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.auction_sale_land_reports'::regclass),
  'la sécurité par ligne est activée'
);
select is(
  (select count(*)::integer
     from unnest(array['anon', 'authenticated']) role_name,
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) right_name
    where has_table_privilege(role_name, 'public.auction_sale_land_reports', right_name)),
  0, 'aucun rôle du navigateur n''a de droit sur la table'
);
select is(
  (select count(*)::integer
     from unnest(array['anon', 'authenticated']) role_name
    where has_any_column_privilege(role_name, 'public.auction_sale_land_reports', 'SELECT')),
  0, 'ni sur une de ses colonnes'
);
select is(
  (select array_agg(right_name order by right_name)
     from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) right_name
    where has_table_privilege('service_role', 'public.auction_sale_land_reports', right_name)),
  array['INSERT', 'SELECT', 'UPDATE'], 'le serveur lit et écrit, sans supprimer ni vider'
);
select is(
  (select count(*)::integer
     from pg_depend d
     join pg_rewrite r on r.oid = d.objid and d.classid = 'pg_rewrite'::regclass
    where d.refobjid = 'public.auction_sale_land_reports'::regclass),
  0, 'aucune vue ne lit la table'
);
select is(
  (select count(*)::integer from pg_proc where prosrc like '%auction_sale_land_reports%'),
  0, 'aucune fonction ne lit la table'
);
select is(
  (select count(*)::integer from information_schema.columns
    where table_schema = 'public' and table_name = 'auction_sale_land_reports'
      and column_name in ('address', 'latitude', 'longitude', 'raw_payload', 'source_url')),
  0, 'ni adresse, ni position, ni réponse brute en colonne'
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select ('c9993000-1000-4000-8000-00000000000' || i)::uuid, 'source-9993', 'https://annonce.example/9993/' || i,
  'Vente 9993 ' || i, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 2) i;

set local role service_role;
select lives_ok(
  $$insert into public.auction_sale_land_reports
      (sale_id, input_key, report_version, report, summary_key, summary, planning_ok, computed_at, next_check_at)
    values ('c9993000-1000-4000-8000-000000000001', repeat('a', 32), 'v', '{}', repeat('b', 32), '{}', true, now(), now())
    on conflict (sale_id) do update set planning_ok = excluded.planning_ok$$,
  'le serveur garde un dossier et son résumé'
);
select lives_ok(
  $$insert into public.auction_sale_land_reports (sale_id, input_key, report_version, next_check_at, last_failure)
    values ('c9993000-1000-4000-8000-000000000002', repeat('a', 32), 'v', now(), 'too_large')$$,
  'et une tentative sans dossier'
);
-- Même écriture que `landReportToKeep` quand le nouveau dossier est trop lourd : les colonnes du dossier n'y sont pas.
select lives_ok(
  $$insert into public.auction_sale_land_reports (sale_id, input_key, report_version, next_check_at, last_failure)
    values ('c9993000-1000-4000-8000-000000000001', repeat('a', 32), 'v', now(), 'too_large')
    on conflict (sale_id) do update set input_key = excluded.input_key, report_version = excluded.report_version,
      next_check_at = excluded.next_check_at, last_failure = excluded.last_failure$$,
  'une tentative trop lourde s''écrit sur une ligne déjà remplie'
);
select is(
  (select array[last_failure, report::text, summary::text] from public.auction_sale_land_reports
    where sale_id = 'c9993000-1000-4000-8000-000000000001'),
  array['too_large', '{}', '{}'], 'et le dossier gardé reste'
);
select lives_ok(
  $$update public.auction_sale_land_reports
      set input_key = repeat('0', 32), report = null, computed_at = null, summary = null, summary_key = null,
          planning_ok = false, risks_ok = false, failure_count = 0, last_failure = 'withheld', next_check_at = now()
    where sale_id = 'c9993000-1000-4000-8000-000000000002'$$,
  'la ligne d''une vente exclue se vide'
);
reset role;

select throws_ok(
  $$update public.auction_sale_land_reports set summary = null where sale_id = 'c9993000-1000-4000-8000-000000000001'$$,
  '23514', null, 'un dossier sans son résumé est refusé'
);
select throws_ok(
  $$update public.auction_sale_land_reports set input_key = '1 place de la Mairie'
    where sale_id = 'c9993000-1000-4000-8000-000000000001'$$,
  '23514', null, 'une adresse en clair n''est pas une empreinte'
);
select throws_ok(
  $$update public.auction_sale_land_reports set report = jsonb_build_object('t', repeat('x', 1500001))
    where sale_id = 'c9993000-1000-4000-8000-000000000001'$$,
  '23514', null, 'un dossier trop lourd est refusé'
);

-- Le déclencheur require_outcome_bridge_before_auction_sale_delete exige le pont vers l'Outcome Graph avant la suppression.
do $bridge$ begin perform public.bridge_auction_sales_to_outcome_graph_batch('c9992fff-ffff-4fff-8fff-ffffffffffff'::uuid, 25); end $bridge$;
delete from public.auction_sales where id = 'c9993000-1000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.auction_sale_land_reports where sale_id = 'c9993000-1000-4000-8000-000000000001'),
  0, 'la suppression d''une vente emporte son dossier'
);

select isnt(
  public.claim_cron_lease('sale-land-reports', 1800), null::uuid,
  'le bail de la préparation se prend pour la durée d''une passe'
);

select * from finish();
rollback;
