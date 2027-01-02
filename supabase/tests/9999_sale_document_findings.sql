-- Constats lus dans les pièces (20270108000100) : une ligne par vente, réservée au serveur, valeurs fermées.
begin;
select plan(63);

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
  not exists (
    select 1 from unnest(array['anon', 'authenticated']) role_name,
      unnest(array['are_sale_document_findings(jsonb)', 'is_sale_document_finding_proof(jsonb)']) control
    where has_function_privilege(role_name, 'app_private.' || control, 'EXECUTE')
  ),
  'les fonctions de contrôle ne sont pas ouvertes au navigateur'
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values ('c9999100-1000-4000-8000-000000000001', 'source-9999', 'https://annonce.example/99991/1', 'Vente 99991', 'upcoming',
  '2099-01-01 12:00:00Z');

select ok(
  has_table_privilege('service_role', 'public.auction_sale_current_document_findings', 'SELECT')
  and not exists (
    select 1 from unnest(array['anon', 'authenticated']) role_name
    where has_table_privilege(role_name, 'public.auction_sale_current_document_findings', 'SELECT')
      or has_function_privilege(role_name, 'app_private.sale_document_findings_context_key(uuid)', 'EXECUTE')
  ),
  'les constats en vigueur et leur empreinte sont réservés au serveur'
);
select ok(
  (select 'security_invoker=true' = any (reloptions) from pg_class
    where oid = 'public.auction_sale_current_document_findings'::regclass),
  'la vue lit avec les droits de qui la lit'
);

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
grant execute on function pg_temp.finding(jsonb, jsonb) to service_role;

set local role service_role;
select lives_ok(
  $$insert into public.auction_sale_document_findings
      (sale_id, rule_version, context_key, texts_updated_at, outcome, findings)
    values ('c9999100-1000-4000-8000-000000000001', 'document-findings-1', 'cle', now(), 'read', '[]')$$,
  'le serveur écrit une lecture sans constat'
);
select lives_ok(
  $$update public.auction_sale_document_findings set findings = jsonb_build_array(pg_temp.finding())
    where sale_id = 'c9999100-1000-4000-8000-000000000001'$$,
  'le serveur écrit un constat complet'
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
  (jsonb_build_array(pg_temp.finding('{"subject": "dpe", "detail": null}')), 'un DPE constaté sans sa classe'),
  (jsonb_build_array(pg_temp.finding('{"subject": "dpe", "state": "absent", "detail": null}')), 'un DPE écarté sans sa classe'),
  (jsonb_build_array(pg_temp.finding('{"scope": "voisin"}')), 'une portée inconnue'),
  (jsonb_build_array(pg_temp.finding('{"note": "texte"}')), 'un champ de plus'),
  (jsonb_build_array(pg_temp.finding() - 'scope'), 'un champ de moins'),
  (jsonb_build_array(pg_temp.finding('{"proofs": []}')), 'un constat sans preuve'),
  (jsonb_build_array(pg_temp.finding('{"proofs": "texte"}')), 'des preuves qui ne sont pas une liste'),
  (jsonb_build_array(pg_temp.finding('{"proofs": ["texte"]}')), 'un texte au lieu d''une preuve'),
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

-- Les constats en vigueur : chaque essai part d'une lecture valable et n'en change qu'une chose.
create function pg_temp.shown(p_change text default null) returns integer language plpgsql as $$
declare shown integer;
begin
  update public.auction_sale_document_findings
    set outcome = 'read', findings = '[]', ai_attempts = 0, texts_updated_at = '2026-05-12 10:00:00Z',
      context_key = app_private.sale_document_findings_context_key(sale_id)
    where sale_id = 'c9999100-1000-4000-8000-000000000001';
  if p_change is not null then execute p_change; end if;
  set local role service_role;
  select count(*) into shown from public.auction_sale_current_document_findings
    where sale_id = 'c9999100-1000-4000-8000-000000000001';
  reset role;
  return shown;
end $$;
insert into public.auction_extractions (source_url, provider, input_hash, updated_at)
values ('https://annonce.example/99991/1', 'pdf_text', 'cle', '2026-05-12 10:00:00Z');

select is(pg_temp.shown(), 1, 'une lecture du texte et de la vente d''aujourd''hui est en vigueur');
select is(pg_temp.shown(change), 0, why)
from (values
  ($$update public.auction_sale_document_findings set texts_updated_at = '2026-05-11 10:00:00Z'$$, 'un texte écrit depuis'),
  ($$update public.auction_sale_document_findings set texts_updated_at = null$$, 'une annonce lue avant ses pièces'),
  ($$update public.auction_sale_document_findings set outcome = 'ai_failed', findings = null$$, 'une lecture sans réponse'),
  ($$update public.auction_sales set title = 'Autre titre'
     where id = 'c9999100-1000-4000-8000-000000000001'$$, 'un titre changé depuis'),
  ($$update public.auction_sales set description = 'Autre description'
     where id = 'c9999100-1000-4000-8000-000000000001'$$, 'une description changée depuis'),
  ($$update public.auction_sales
     set raw_payload = jsonb_build_object('source_lot_selection', jsonb_build_object('status', 'selected', 'lot_number', 2))
     where id = 'c9999100-1000-4000-8000-000000000001'$$, 'un lot choisi depuis'),
  ($$insert into public.auction_cadastre_parcels (source_url, parcel_key, section, parcel_number, match_kind)
     values ('https://annonce.example/99991/1', 'cle-9999', 'AB', '0012', 'reference_lookup')$$, 'une parcelle trouvée depuis'),
  ($$insert into public.document_reading_exclusions (source_url, reason)
     values ('https://annonce.example/99991/1', 'autre')$$, 'une vente exclue')
) changed(change, why);
delete from public.document_reading_exclusions where source_url = 'https://annonce.example/99991/1';
select is(pg_temp.shown(), 1, 'la lecture revient quand la vente n''est plus exclue');
select is(
  pg_temp.shown($$insert into public.auction_cadastre_parcels (source_url, parcel_key, section, parcel_number, match_kind)
    values ('https://annonce.example/99991/1', 'cle-9998', 'AC', '0034', 'point_intersection')$$),
  1, 'une parcelle trouvée par la position ne change rien'
);
delete from public.auction_extractions where source_url = 'https://annonce.example/99991/1';
select is(
  pg_temp.shown('update public.auction_sale_document_findings set texts_updated_at = null'),
  1, 'une annonce sans pièce, lue seule, est en vigueur'
);

-- Le déclencheur require_outcome_bridge_before_auction_sale_delete exige le pont vers l'Outcome Graph avant la suppression.
do $bridge$ begin perform public.bridge_auction_sales_to_outcome_graph_batch('c9998fff-ffff-4fff-8fff-ffffffffffff'::uuid, 25); end $bridge$;
delete from public.auction_sales where id = 'c9999100-1000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.auction_sale_document_findings), 0, 'la suppression d''une vente emporte sa ligne'
);

select * from finish();
rollback;
