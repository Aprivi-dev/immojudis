-- Référence cadastrale lue dans les pièces (20270106000100, 20270107000100) : une ligne par vente, lue par le serveur à travers la vue.
begin;
select plan(15);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.auction_sale_document_parcels'::regclass)
  and not exists (
    select 1 from unnest(array['anon', 'authenticated']) role_name,
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege
    where has_table_privilege(role_name, 'public.auction_sale_document_parcels', privilege)
  ),
  'aucun rôle du navigateur n''atteint la table'
);
select ok(
  has_table_privilege('service_role', 'public.auction_sale_document_parcels', 'SELECT')
  and has_table_privilege('service_role', 'public.auction_sale_document_parcels', 'INSERT')
  and has_table_privilege('service_role', 'public.auction_sale_document_parcels', 'UPDATE')
  and not has_table_privilege('service_role', 'public.auction_sale_document_parcels', 'DELETE')
  and not has_table_privilege('service_role', 'public.auction_sale_document_parcels', 'TRUNCATE'),
  'le serveur lit et écrit la table, sans plus'
);
select ok(
  not has_table_privilege('anon', 'public.auction_sale_document_parcel_refs', 'SELECT')
  and not has_table_privilege('authenticated', 'public.auction_sale_document_parcel_refs', 'SELECT')
  and has_table_privilege('service_role', 'public.auction_sale_document_parcel_refs', 'SELECT')
  and not has_table_privilege('service_role', 'public.auction_sale_document_parcel_refs', 'UPDATE'),
  'la vue est réservée à la lecture du serveur'
);
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.auction_sale_document_parcel_refs'::regclass),
  'la vue lit avec les droits de l''appelant'
);
select is(
  (select count(*)::integer from information_schema.columns
    where table_schema = 'public' and table_name = 'auction_sale_document_parcels'
      and column_name in ('quote', 'evidence', 'text', 'address', 'raw_payload', 'document_label')),
  0, 'ni citation, ni adresse, ni texte'
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select ('c9999000-1000-4000-8000-00000000000' || i)::uuid, 'source-9999', 'https://annonce.example/9999/' || i,
  'Vente 9999 ' || i, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 4) i;

insert into public.auction_sale_document_parcels (
  sale_id, rule_version, context_key, texts_updated_at, outcome, parcel_refs, total_area_m2, document_type, document_url,
  page_number
)
select ('c9999000-1000-4000-8000-00000000000' || i)::uuid, case when i = 2 then 'document-parcels-1' else 'document-parcels-ai-1' end,
  'cle', now(), 'found', '[{"prefix": "000", "section": "AB", "number": "12"}]', 640, 'pv_huissier',
  'https://pieces.example/1.pdf', 3
from generate_series(1, 3) i;
insert into public.auction_sale_document_parcels (sale_id, rule_version, context_key, outcome)
values ('c9999000-1000-4000-8000-000000000004', 'document-parcels-ai-1', 'cle', 'no_reference');
insert into public.document_reading_exclusions (source_url, reason) values ('https://annonce.example/9999/3', 'opposition');

set local role service_role;
select results_eq(
  $$select source_url, page_number from public.auction_sale_document_parcel_refs
    where source_url like 'https://annonce.example/9999/%'$$,
  $$values ('https://annonce.example/9999/1'::text, 3)$$,
  'la vue ne rend ni une autre version de la règle, ni une vente exclue, ni une lecture sans référence'
);
reset role;

select throws_ok(
  $$update public.auction_sale_document_parcels set page_number = null where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'une référence sans sa page est refusée'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set outcome = 'no_reference' where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'un autre résultat que « found » ne garde aucune preuve'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set parcel_refs = '[]' where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'une liste vide est refusée'
);
select throws_ok(
  $$update public.auction_sale_document_parcels
    set parcel_refs = '[{"prefix": "000", "section": "AB", "number": "12", "quote": "texte"}]'
    where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'un champ de plus est refusé'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set parcel_refs = '[{"prefix": "000", "section": "AB", "number": 12}]'
    where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'un numéro mal formé est refusé'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set parcel_refs = '[{"prefix": "000", "section": "AB"}]'
    where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'une parcelle incomplète est refusée'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set document_type = 'bail' where sale_id = 'c9999000-1000-4000-8000-000000000001'$$,
  '23514', null, 'une pièce qui ne décrit pas le bien vendu est refusée'
);
select throws_ok(
  $$update public.auction_sale_document_parcels set ai_attempts = 5 where sale_id = 'c9999000-1000-4000-8000-000000000004'$$,
  '23514', null, 'un cinquième essai de lecture est refusé'
);

-- Le déclencheur require_outcome_bridge_before_auction_sale_delete exige le pont vers l'Outcome Graph avant la suppression.
do $bridge$ begin perform public.bridge_auction_sales_to_outcome_graph_batch('c9998fff-ffff-4fff-8fff-ffffffffffff'::uuid, 25); end $bridge$;
delete from public.auction_sales where id = 'c9999000-1000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.auction_sale_document_parcels where sale_id = 'c9999000-1000-4000-8000-000000000001'),
  0, 'la suppression d''une vente emporte sa ligne'
);

select * from finish();
rollback;
