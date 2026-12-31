-- DPE de l'ADEME rapproché d'une vente (20270105002100) : un seul diagnostic par vente, lu par le serveur à travers la vue.
begin;
select plan(12);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.auction_sale_dpe'::regclass)
  and not has_table_privilege('anon', 'public.auction_sale_dpe', 'SELECT')
  and not has_table_privilege('authenticated', 'public.auction_sale_dpe', 'SELECT')
  and not has_table_privilege('authenticated', 'public.auction_sale_dpe', 'INSERT')
  and not has_table_privilege('authenticated', 'public.auction_sale_dpe', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.auction_sale_dpe', 'DELETE'),
  'aucun rôle du navigateur n''atteint la table'
);
select ok(
  has_table_privilege('service_role', 'public.auction_sale_dpe', 'SELECT')
  and has_table_privilege('service_role', 'public.auction_sale_dpe', 'INSERT')
  and has_table_privilege('service_role', 'public.auction_sale_dpe', 'UPDATE'),
  'le serveur lit et écrit la table'
);
select ok(
  not has_table_privilege('anon', 'public.auction_sale_dpe_matches', 'SELECT')
  and not has_table_privilege('authenticated', 'public.auction_sale_dpe_matches', 'SELECT')
  and has_table_privilege('service_role', 'public.auction_sale_dpe_matches', 'SELECT'),
  'la vue est réservée au serveur'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.auction_sale_dpe_matches'::regclass),
  'la vue lit avec les droits de l''appelant'
);
select is(
  (select count(*)::integer from information_schema.columns
    where table_schema = 'public' and table_name = 'auction_sale_dpe'
      and column_name in ('address', 'latitude', 'longitude', 'location', 'raw_payload')),
  0, 'ni adresse, ni position, ni réponse brute'
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select ('c9994000-1000-4000-8000-00000000000' || i)::uuid, 'source-9994', 'https://annonce.example/9994/' || i,
  'Vente 9994 ' || i, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 6) i;

insert into public.auction_sale_dpe (
  sale_id, rule_version, input_key, outcome, checked_at, next_check_at, diagnostic_number, established_at, valid_until,
  dpe_class, surface_m2, property_type, confidence, dataset_updated_on
)
select ('c9994000-1000-4000-8000-00000000000' || i)::uuid, case when i = 2 then 'dpe-1' else 'dpe-2' end, 'cle', 'matched',
  case when i = 6 then now() - interval '121 days' else now() end, now() + interval '90 days',
  'DPE-' || i, '2025-05-10', case when i = 3 then date '2001-01-01' else date '2099-05-09' end,
  'E', 82.4, 'maison', 0.9, '2026-12-14'
from unnest(array[1, 2, 3, 4, 6]) i;
insert into public.auction_sale_dpe (sale_id, rule_version, input_key, outcome, next_check_at)
values ('c9994000-1000-4000-8000-000000000005', 'dpe-2', 'cle', 'ambiguous', now() + interval '14 days');
insert into public.document_reading_exclusions (source_url, reason) values ('https://annonce.example/9994/4', 'opposition');

set local role service_role;
select results_eq(
  $$select source_url, dpe_class from public.auction_sale_dpe_matches
    where source_url like 'https://annonce.example/9994/%'$$,
  $$values ('https://annonce.example/9994/1'::text, 'E'::text)$$,
  'la vue ne rend ni une autre version de la règle, ni un diagnostic expiré ou plus recherché depuis 120 jours, ni une vente exclue, ni une recherche sans résultat'
);
reset role;

select throws_ok(
  $$update public.auction_sale_dpe set diagnostic_number = null where sale_id = 'c9994000-1000-4000-8000-000000000001'$$,
  '23514', null, 'des champs d''un diagnostic sans son numéro sont refusés'
);
select throws_ok(
  $$insert into public.auction_sale_dpe (sale_id, rule_version, input_key, outcome, next_check_at)
    values ('c9994000-1000-4000-8000-000000000001', 'dpe-2', 'cle', 'ambiguous', now())$$,
  '23505', null, 'une vente n''a qu''une ligne'
);

-- Le déclencheur require_outcome_bridge_before_auction_sale_delete exige le pont vers l'Outcome Graph avant la suppression.
do $bridge$ begin perform public.bridge_auction_sales_to_outcome_graph_batch('c9993fff-ffff-4fff-8fff-ffffffffffff'::uuid, 25); end $bridge$;
delete from public.auction_sales where id = 'c9994000-1000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.auction_sale_dpe where sale_id = 'c9994000-1000-4000-8000-000000000001'),
  0, 'la suppression d''une vente emporte sa ligne'
);

-- Attente demandée par l'ADEME ------------------------------------------------------------------------------------------
select ok(
  (select relrowsecurity from pg_class where oid = 'app_private.dpe_search_pause'::regclass)
  and not has_table_privilege('anon', 'app_private.dpe_search_pause', 'SELECT')
  and not has_table_privilege('authenticated', 'app_private.dpe_search_pause', 'SELECT')
  and has_table_privilege('service_role', 'app_private.dpe_search_pause', 'UPDATE'),
  'l''attente est réservée au serveur'
);
insert into app_private.dpe_search_pause (paused_until) values (now());
select throws_ok(
  $$insert into app_private.dpe_search_pause (singleton, paused_until) values (false, now())$$,
  '23514', null, 'elle tient en une ligne'
);

select is(
  (select outcome from public.auction_sale_dpe where sale_id = 'c9994000-1000-4000-8000-000000000005'),
  'ambiguous', 'une recherche sans résultat est gardée avec sa raison'
);

select * from finish();
rollback;
