-- Constats lus dans les pièces (20270108000100) : une ligne par vente, réservée au serveur, valeurs fermées.
begin;
select plan(45);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.auction_sale_document_findings'::regclass)
  and not exists (
    select 1 from unnest(array['anon', 'authenticated']) role_name,
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege
    where has_table_privilege(role_name, 'public.auction_sale_document_findings', privilege)
  ),
  'aucun rôle du navigateur n''atteint la table'
);
select ok(
  has_table_privilege('service_role', 'public.auction_sale_document_findings', 'SELECT')
  and has_table_privilege('service_role', 'public.auction_sale_document_findings', 'INSERT')
  and has_table_privilege('service_role', 'public.auction_sale_document_findings', 'UPDATE')
  and not has_table_privilege('service_role', 'public.auction_sale_document_findings', 'DELETE')
  and not has_table_privilege('service_role', 'public.auction_sale_document_findings', 'TRUNCATE'),
  'le serveur lit et écrit la table, sans plus'
);
select ok(
  not has_function_privilege('anon', 'app_private.are_sale_document_findings(jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.is_sale_document_finding_proof(jsonb)', 'EXECUTE'),
  'les fonctions de contrôle ne sont pas ouvertes au navigateur'
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values ('c9999100-1000-4000-8000-000000000001', 'source-9999', 'https://annonce.example/99991/1', 'Vente 99991', 'upcoming',
  '2099-01-01 12:00:00Z');

-- Un constat valable, modifié par chaque essai.
create function pg_temp.finding(p_change jsonb default '{}', p_proof jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'subject', 'amiante', 'state', 'present', 'reason', null, 'detail', 'good_condition', 'scope', 'property',
    'proofs', jsonb_build_array(jsonb_build_object(
      'element', 'dalles de sol', 'place', 'cuisine', 'quote', 'Dalles de sol de la cuisine : amiante, bon état.',
      'quote_withheld', false, 'document_index', 2, 'document_type', 'diagnostics_techniques',
      'document_label', 'Diagnostics', 'document_url', 'https://pieces.example/2.pdf', 'page', 4,
      'document_date', '2026-05-12'
    ) || p_proof)
  ) || p_change
$$;

set local role service_role;
select lives_ok(
  $$insert into public.auction_sale_document_findings
      (sale_id, rule_version, context_key, texts_updated_at, outcome, findings)
    values ('c9999100-1000-4000-8000-000000000001', 'document-findings-1', 'cle', now(), 'read', '[]')$$,
  'le serveur écrit une lecture sans constat'
);
reset role;

create function pg_temp.accepted(p_findings jsonb) returns boolean language sql as $$
  select app_private.are_sale_document_findings(p_findings)
$$;

select ok(pg_temp.accepted(jsonb_build_array(pg_temp.finding())), 'un constat complet est accepté');
select ok(
  pg_temp.accepted(jsonb_build_array(pg_temp.finding('{}', '{"quote": null, "quote_withheld": true}'))),
  'une phrase non reprise est signalée'
);
select ok(
  pg_temp.accepted(jsonb_build_array(
    pg_temp.finding('{"subject": "gaz", "state": "to_check", "reason": "announced", "detail": null, "proofs": []}')
  )),
  'un diagnostic annoncé n''a pas de preuve'
);
select ok(
  pg_temp.accepted(jsonb_build_array(
    pg_temp.finding('{"subject": "peril", "state": "to_check", "reason": "other_building", "detail": null}')
  )),
  'un constat sur un autre bâtiment reste à vérifier'
);
select ok(
  pg_temp.accepted(jsonb_build_array(pg_temp.finding('{"subject": "dpe", "detail": "F"}'))), 'la classe du DPE est acceptée'
);
select ok(
  pg_temp.accepted(jsonb_build_array(
    pg_temp.finding('{"subject": "occupation", "state": "absent", "detail": "free"}'), pg_temp.finding()
  )),
  'deux sujets ont chacun leur constat'
);
select ok(
  pg_temp.accepted(jsonb_build_array(pg_temp.finding('{}', '{"element": null, "place": null, "document_label": null, "document_url": null, "document_date": null}'))),
  'ce que la pièce ne dit pas est nul'
);

select ok(
  pg_temp.accepted(jsonb_build_array(
    pg_temp.finding('{"subject": "gaz", "state": "to_check", "reason": "partial_reading", "detail": null, "proofs": []}')
  )),
  'une lecture partielle peut n''avoir aucune preuve'
);
select ok(
  pg_temp.accepted(jsonb_build_array(pg_temp.finding('{}',
    '{"document_index": null, "page": null, "document_url": null, "document_date": null, "document_type": "annonce_vente", "document_label": "Annonce"}'
  ))),
  'une preuve tirée de l''annonce n''a ni numéro, ni page, ni date, ni lien'
);

select is(pg_temp.accepted(refused.findings), false, refused.why)
from (values
  ('{}'::jsonb, 'un objet au lieu d''une liste'),
  ('null'::jsonb, 'un nul JSON'),
  ('["amiante"]'::jsonb, 'un texte au lieu d''un constat'),
  (jsonb_build_array(pg_temp.finding(), pg_temp.finding()), 'deux constats pour un sujet'),
  (jsonb_build_array(pg_temp.finding('{"subject": "radon"}')), 'un sujet inconnu'),
  (jsonb_build_array(pg_temp.finding('{"state": "maybe"}')), 'un état inconnu'),
  (jsonb_build_array(pg_temp.finding('{"reason": "doubt"}')), 'un motif pour un constat établi'),
  (jsonb_build_array(pg_temp.finding('{"state": "to_check", "detail": null}')), 'un « à vérifier » sans motif'),
  (jsonb_build_array(pg_temp.finding('{"state": "to_check", "reason": "autre", "detail": null}')), 'un motif inconnu'),
  (jsonb_build_array(pg_temp.finding('{"state": "to_check", "reason": "doubt"}')), 'un détail pour un « à vérifier »'),
  (jsonb_build_array(pg_temp.finding('{"detail": "F"}')), 'le détail d''un autre sujet'),
  (jsonb_build_array(pg_temp.finding('{"subject": "dpe", "detail": "D"}')), 'une classe D constatée comme un problème'),
  (jsonb_build_array(pg_temp.finding('{"scope": "voisin"}')), 'une portée inconnue'),
  (jsonb_build_array(pg_temp.finding('{"note": "texte"}')), 'un champ de plus'),
  (jsonb_build_array(pg_temp.finding() - 'scope'), 'un champ de moins'),
  (jsonb_build_array(pg_temp.finding('{"proofs": []}')), 'un constat sans preuve'),
  (jsonb_build_array(pg_temp.finding('{"proofs": "texte"}')), 'des preuves qui ne sont pas une liste'),
  (jsonb_build_array(pg_temp.finding('{"state": "to_check", "reason": "contradiction", "detail": null}')),
    'une contradiction à une seule preuve'),
  (jsonb_build_array(pg_temp.finding('{}', '{"quote": null}')), 'une phrase manquante non signalée'),
  (jsonb_build_array(pg_temp.finding('{}', '{"quote_withheld": true}')), 'une phrase gardée et dite non reprise'),
  (jsonb_build_array(pg_temp.finding('{}', jsonb_build_object('quote', repeat('a', 401)))), 'une phrase trop longue'),
  (jsonb_build_array(pg_temp.finding('{}', '{"person": "texte"}')), 'un champ de plus dans une preuve'),
  (jsonb_build_array(pg_temp.finding('{}', '{"page": 0}')), 'une page zéro'),
  (jsonb_build_array(pg_temp.finding('{}', '{"page": null}')), 'une pièce sans page'),
  (jsonb_build_array(pg_temp.finding('{}', '{"document_index": null, "page": null, "document_url": null, "document_date": null}')),
    'une pièce sans numéro'),
  (jsonb_build_array(pg_temp.finding('{}', '{"document_url": "javascript:alert(1)"}')), 'une adresse qui n''est pas http(s)'),
  (jsonb_build_array(pg_temp.finding('{}', '{"document_date": "12/05/2026"}')), 'une date mal formée')
) refused(findings, why);

select throws_ok(
  $$update public.auction_sale_document_findings set findings = '[{"subject": "radon"}]'
    where sale_id = 'c9999100-1000-4000-8000-000000000001'$$,
  '23514', null, 'la table refuse un constat mal formé'
);
select throws_ok(
  $$update public.auction_sale_document_findings set outcome = 'ai_waiting'
    where sale_id = 'c9999100-1000-4000-8000-000000000001'$$,
  '23514', null, 'une vente qui attend ne garde aucun constat'
);
select throws_ok(
  $$update public.auction_sale_document_findings set findings = null
    where sale_id = 'c9999100-1000-4000-8000-000000000001'$$,
  '23514', null, 'une vente lue a une liste, même vide'
);
select throws_ok(
  $$update public.auction_sale_document_findings set ai_attempts = 5
    where sale_id = 'c9999100-1000-4000-8000-000000000001'$$,
  '23514', null, 'un cinquième essai de lecture est refusé'
);

-- Le déclencheur require_outcome_bridge_before_auction_sale_delete exige le pont vers l'Outcome Graph avant la suppression.
do $bridge$ begin perform public.bridge_auction_sales_to_outcome_graph_batch('c9998fff-ffff-4fff-8fff-ffffffffffff'::uuid, 25); end $bridge$;
delete from public.auction_sales where id = 'c9999100-1000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.auction_sale_document_findings), 0, 'la suppression d''une vente emporte sa ligne'
);

select * from finish();
rollback;
