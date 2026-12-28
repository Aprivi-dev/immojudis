-- 20270104235700 : le retrait d'une source, puis son rétablissement, laissent catalogue_quarantined égal à la règle commune
-- app_private.catalogue_quarantine_from_payload(raw_payload), quels que soient les marqueurs de la vente.
begin;

select plan(24);

insert into public.auction_source_state (source_name) values ('pgtap-988-a'), ('pgtap-988-b');

-- Une vente par combinaison des trois marqueurs. « m » : autre garde que le retrait ; « c » : conflit d'identité ;
-- « e » : écart de source.
create temporary table sales_988 on commit drop as
select 'https://example.test/pgtap-988/' || cases.label as source_url, cases.label, cases.payload::jsonb as payload,
       cases.hidden
  from (values
    ('aucun', '{}', false),
    ('m', '{"publication_quarantine": "multi_lot"}', true),
    ('c', '{"publication_identity_conflict": {"reason": "same_address"}}', true),
    ('e', '{"source_identity_mismatch": true}', true),
    ('m+c', '{"publication_quarantine": "multi_lot", "publication_identity_conflict": {"reason": "same_address"}}', true),
    ('m+e', '{"publication_quarantine": "multi_lot", "source_identity_mismatch": true}', true),
    ('c+e', '{"publication_identity_conflict": {"reason": "same_address"}, "source_identity_mismatch": true}', true),
    ('m+c+e', '{"publication_quarantine": "multi_lot", "publication_identity_conflict": {"reason": "same_address"}, "source_identity_mismatch": true}', true),
    ('faux', '{"publication_identity_conflict": {}, "source_identity_mismatch": false}', false)
  ) as cases(label, payload, hidden);

insert into public.auction_sales (source_name, source_url, title, status, sale_date, observations, raw_payload)
select 'pgtap-988-a', source_url, label, 'upcoming', '2099-01-01 12:00:00Z', '[{"source_name": "pgtap-988-a"}]', payload
  from sales_988;
-- Une autre source, et une vente que l'autre source annonce aussi.
insert into public.auction_sales (source_name, source_url, title, status, sale_date, observations, raw_payload)
values
  ('pgtap-988-b', 'https://example.test/pgtap-988-b/libre', 'autre libre', 'upcoming', '2099-01-01 12:00:00Z',
   '[{"source_name": "pgtap-988-b"}]', '{}'),
  ('pgtap-988-b', 'https://example.test/pgtap-988-b/conflit', 'autre conflit', 'upcoming', '2099-01-01 12:00:00Z',
   '[{"source_name": "pgtap-988-b"}]', '{"publication_identity_conflict": {"reason": "same_address"}}'),
  ('pgtap-988-a', 'https://example.test/pgtap-988-b/partagee', 'partagée', 'upcoming', '2099-01-01 12:00:00Z',
   '[{"source_name": "pgtap-988-a"}, {"source_name": "pgtap-988-b"}]', '{}');

create temporary table others_before on commit drop as
  select sale.id, to_jsonb(sale) as line from public.auction_sales sale
   where sale.source_url like 'https://example.test/pgtap-988-b/%';
create temporary table triggers_988 on commit drop as
  select tgname, tgenabled from pg_trigger
   where tgrelid = 'public.auction_sales'::regclass and not tgisinternal;

create function pg_temp.wrong_columns() returns text
language sql as $function$
  select string_agg(sale.title, ', ' order by sale.title)
    from public.auction_sales sale
   where sale.source_url like 'https://example.test/pgtap-988%'
     and sale.catalogue_quarantined is distinct from app_private.catalogue_quarantine_from_payload(sale.raw_payload);
$function$;
create function pg_temp.wrong_visibility() returns text
language sql as $function$
  select string_agg(expected.label, ', ' order by expected.label)
    from sales_988 expected join public.auction_sales sale using (source_url)
   where app_private.auction_sale_is_publicly_visible(sale.id) is not distinct from expected.hidden;
$function$;
create function pg_temp.changed_triggers() returns text
language sql as $function$
  select string_agg(before.tgname::text, ', ')
    from triggers_988 before
    left join pg_trigger after
      on after.tgrelid = 'public.auction_sales'::regclass and after.tgname = before.tgname
   where after.tgenabled is distinct from before.tgenabled;
$function$;

select is(pg_temp.wrong_visibility(), null, 'au départ, chaque vente marquée est masquée, les autres sont visibles');

-- Retrait -------------------------------------------------------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$select public.set_catalogue_source_withdrawal('pgtap-988-a', true, 'pgTAP 988')$$, 'le serveur retire la source'
);
reset role;
select is(
  (select count(*) from sales_988 join public.auction_sales sale using (source_url)
    where not sale.catalogue_quarantined or app_private.auction_sale_is_publicly_visible(sale.id)),
  0::bigint, 'toutes les ventes de la source retirée sont masquées'
);
select is(pg_temp.wrong_columns(), null, 'source retirée : la colonne suit la règle');
select is(pg_temp.changed_triggers(), null, 'source retirée : chaque déclencheur a retrouvé son mode');
select is(
  app_private.reproject_source_withdrawal('pgtap-988-a'), 0, 'un second passage du retrait ne réécrit aucune vente'
);

-- Rétablissement ------------------------------------------------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$select public.set_catalogue_source_withdrawal('pgtap-988-a', false)$$, 'le serveur rétablit la source'
);
reset role;
select is(pg_temp.wrong_columns(), null, 'source rétablie : la colonne suit la règle, pour les trois marqueurs');
select is(
  pg_temp.wrong_visibility(), null,
  'source rétablie : une vente encore marquée reste masquée, une vente sans marqueur redevient visible'
);
select is(
  (select string_agg(expected.label, ', ') from sales_988 expected join public.auction_sales sale using (source_url)
    where sale.raw_payload is distinct from expected.payload),
  null, 'source rétablie : les marqueurs sont ceux du départ'
);
select is(pg_temp.changed_triggers(), null, 'source rétablie : chaque déclencheur a retrouvé son mode');
select is(app_private.fact_registry_triggers_not_always(), array[]::text[], 'le registre des pièces reste disponible');
select is(
  app_private.reproject_source_withdrawal('pgtap-988-a'), 0, 'un second passage du rétablissement ne réécrit aucune vente'
);
select is(
  (select string_agg(sale.title, ', ') from others_before before join public.auction_sales sale using (id)
    where to_jsonb(sale) is distinct from before.line),
  null, 'les ventes d''une autre source, ou partagées avec elle, ne changent pas'
);

-- Deux sources retirées l'une après l'autre ------------------------------------------------------------------------------
insert into public.auction_source_state (source_name) values ('pgtap-988-c'), ('pgtap-988-d');
insert into public.auction_sales (source_name, source_url, title, status, sale_date, observations, raw_payload)
select main, 'https://example.test/pgtap-988-paire/' || title, title, 'upcoming', '2099-01-01 12:00:00Z', observations::jsonb,
       payload::jsonb
  from (values
    ('pgtap-988-c', 'c seule', '[{"source_name": "pgtap-988-c"}]', '{}'),
    ('pgtap-988-c', 'c puis d', '[{"source_name": "pgtap-988-c"}, {"source_name": "pgtap-988-d"}]', '{}'),
    ('pgtap-988-d', 'd puis c', '[{"source_name": "pgtap-988-d"}, {"source_name": "pgtap-988-c"}]', '{}'),
    ('pgtap-988-d', 'd seule', '[{"source_name": "pgtap-988-d"}]', '{}'),
    ('pgtap-988-c', 'paire en conflit', '[{"source_name": "pgtap-988-c"}, {"source_name": "pgtap-988-d"}]',
     '{"publication_identity_conflict": {"reason": "same_address"}}')
  ) as pair(main, title, observations, payload);

create function pg_temp.visible_pairs() returns text
language sql as $function$
  select coalesce(string_agg(sale.title, ', ' order by sale.title), 'aucune')
    from public.auction_sales sale
   where sale.source_url like 'https://example.test/pgtap-988-paire/%'
     and app_private.auction_sale_is_publicly_visible(sale.id);
$function$;

select public.set_catalogue_source_withdrawal('pgtap-988-c', true, 'pgTAP 988');
select is(pg_temp.visible_pairs(), 'c puis d, d puis c, d seule', 'C retirée : une vente que D annonce aussi reste visible');
select public.set_catalogue_source_withdrawal('pgtap-988-d', true, 'pgTAP 988');
select is(pg_temp.visible_pairs(), 'aucune', 'C puis D retirées : les ventes des deux sources sont masquées');
select public.set_catalogue_source_withdrawal('pgtap-988-c', false);
select is(
  pg_temp.visible_pairs(), 'c puis d, c seule, d puis c', 'C rétablie : ses ventes reviennent, sauf un autre marqueur'
);

select public.set_catalogue_source_withdrawal('pgtap-988-c', true, 'pgTAP 988');
select is(pg_temp.visible_pairs(), 'aucune', 'D puis C retirées : les ventes des deux sources sont masquées');
select public.set_catalogue_source_withdrawal('pgtap-988-d', false);
select is(
  pg_temp.visible_pairs(), 'c puis d, d puis c, d seule', 'D rétablie : ses ventes reviennent, sauf un autre marqueur'
);
select public.set_catalogue_source_withdrawal('pgtap-988-c', false);
select is(
  pg_temp.visible_pairs(), 'c puis d, c seule, d puis c, d seule', 'les deux rétablies : seule la vente marquée reste masquée'
);
select is(pg_temp.wrong_columns(), null, 'deux sources : la colonne suit la règle');

-- Réglages ------------------------------------------------------------------------------------------------------------
select ok(
  (select prosecdef and proconfig = array['search_path=""'] and provolatile = 'v' and prorettype = 'integer'::regtype
     from pg_proc where oid = 'app_private.reproject_source_withdrawal(text)'::regprocedure),
  'la fonction garde ses réglages : droits du propriétaire et search_path vide'
);
select ok(
  has_function_privilege('service_role', 'app_private.reproject_source_withdrawal(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.reproject_source_withdrawal(text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.reproject_source_withdrawal(text)', 'EXECUTE'),
  'seul le serveur l''exécute'
);
select ok(
  not exists (
    select 1 from pg_proc routine, unnest(array['publication_identity_conflict', 'source_identity_mismatch']) marker(name)
     where routine.oid = 'app_private.reproject_source_withdrawal(text)'::regprocedure
       and routine.prosrc like '%' || marker.name || '%'),
  'elle ne recopie pas la liste des marqueurs'
);

select * from finish();
rollback;
