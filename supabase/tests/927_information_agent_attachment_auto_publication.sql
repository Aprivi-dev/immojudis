-- 20261212100200 : publication automatique des informations tirées des pièces jointes des avocats, mise à prix et
-- occupation (décision du propriétaire du 29/11/2026).
--   * verdicts : cinq champs, valeur texte de l'occupation, jamais une autre valeur que celle du fait ;
--   * conditions de la source d'un fait redites en base (pièce lue en entier par l'IA, page source lue par l'IA, fait
--     de l'IA avec citation, type de pièce de la liste fermée, page source hors d'une annexe procès-verbal ou bail
--     (citation sans vocabulaire d'un bail, refus dans le doute), aucune consigne, aucun
--     motif de relecture, aucune autre valeur, valeurs des règles comprises) : dans la liste des faits à juger (aucun
--     appel de Haiku sinon) et dans la RPC de publication ; la liste ne rend au code d'avant (v1) que ses trois
--     champs du corps ;
--   * mise à prix bornée (1 à 100 000 000 €), type de bien inconnu refusé, motif private_person_involved du verdict ;
--   * publication d'une occupation lue dans un cahier joint (champ tenu par le registre : décision automatique,
--     projection) et d'une mise à prix (champ hors registre : écrite par le noyau, décision enregistrée sans être
--     tenue), puis retrait par le chemin existant.
begin;

set local timezone = 'UTC';

select plan(49);

-- Structure et droits -------------------------------------------------------------------------------------------
select has_column(
  'public', 'information_agent_auto_publication_arbitrations', 'value_text',
  'the verdict table holds the text value of an occupancy'
);

select ok(
  has_function_privilege('service_role', 'public.record_information_agent_auto_publication_arbitration(uuid, numeric, text, boolean, text, numeric, text, text, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_information_agent_auto_publication_arbitration(uuid, numeric, text, boolean, text, numeric, text, text, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.record_information_agent_auto_publication_arbitration(uuid, numeric, text, boolean, text, numeric, text, text, text, text)', 'execute')
  and to_regprocedure('public.record_information_agent_auto_publication_arbitration(uuid, numeric, text, boolean, text, numeric, text, text, text)') is null,
  'the verdict RPC (with the text value) is open to the server only, and its former signature is gone'
);

select ok(
  not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_source_blocks(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.information_agent_auto_publication_source_blocks(uuid)', 'execute')
  and not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_judged_value(text, jsonb)', 'execute')
  and not has_function_privilege('anon', 'app_private.information_agent_auto_publication_distinct_reasons(text[])', 'execute')
  and not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_closed_lists()', 'execute'),
  'the conditions of the source of a fact are callable by no API role'
);

select is(
  array[
    app_private.information_agent_auto_publication_judged_value('occupancy_status', '{"value": " vacant "}'),
    app_private.information_agent_auto_publication_judged_value('occupancy_status', '{"value": "squatted"}'),
    app_private.information_agent_auto_publication_judged_value('occupancy_status', '{"value": "unknown"}'),
    app_private.information_agent_auto_publication_judged_value('starting_price_eur', '{"value": "95000"}'),
    app_private.information_agent_auto_publication_judged_value('sale_date', '{"value": "2026-12-20"}')
  ],
  array['"vacant"'::jsonb, null, null, '95000'::jsonb, null],
  'the judged value is a number, or an occupancy of the closed list the registry holds, and nothing else'
);

select is(
  array[
    app_private.information_agent_auto_publication_judged_value('starting_price_eur', '{"value": 0}'),
    app_private.information_agent_auto_publication_judged_value('starting_price_eur', '{"value": 1}'),
    app_private.information_agent_auto_publication_judged_value('starting_price_eur', '{"value": 100000000}'),
    app_private.information_agent_auto_publication_judged_value('starting_price_eur', '{"value": 100000001}')
  ],
  array[null, '1'::jsonb, '100000000'::jsonb, null],
  'a starting price is judged between 1 and 100 000 000 euros only'
);

-- Fixtures ---------------------------------------------------------------------------------------------------------
insert into auth.users (id) values ('92700000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('92700000-0000-4000-8000-0000000000a1', 'attachment-publication-admin-927@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur, occupancy_status,
  raw_payload, sale_procedure, sale_venue_type, quality_flags
) values (
  '92700000-1000-4000-8000-000000000001', 'licitor', 'https://example.test/927/sale-1', 'upcoming',
  current_timestamp + interval '20 days', 'Alphaville', 'apartment', null, 'unknown',
  '{}'::jsonb, '{}'::jsonb, 'tribunal', '[]'::jsonb
);

insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
) values (
  '92700000-3000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001',
  '92700000-0000-4000-8000-0000000000a1', 'review', 'source_lawyer', 'avocat-927@example.test',
  'avocat-927@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['occupancy'], array['occupancy'], now() - interval '3 days', now() - interval '2 days'
);

insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
) values (
  '92700000-2000-4000-8000-000000000001', '92700000-0000-4000-8000-0000000000a1',
  '92700000-1000-4000-8000-000000000001', '92700000-3000-4000-8000-000000000001', 'sent',
  'avocat-927@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['occupancy'], array['occupancy'], '927-pgtap'
);

insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
) values (
  '92700000-4000-4000-8000-000000000001', '92700000-2000-4000-8000-000000000001',
  '92700000-3000-4000-8000-000000000001', '92700000-0000-4000-8000-0000000000a1',
  'inbound', 'reply', 'received', 'Re: Demande d''informations',
  'Veuillez trouver ci-joint le cahier des conditions de vente.',
  now() - interval '2 days', 'attachment-publication-provider-927-1',
  '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "inbound_processing": {"status": "review", "reason": "candidate_or_attachment_review"}}'::jsonb
);

-- Le cahier joint, lu en entier par l'IA (pages 1 à 4), sans consigne.
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256,
  provider_attachment_id
) values (
  '92700000-6000-4000-8000-000000000001', '92700000-3000-4000-8000-000000000001',
  '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001',
  '92700000-3000-4000-8000-000000000001/92700000-4000-4000-8000-000000000001/att-1/cahier.pdf',
  'cahier.pdf', 'application/pdf', 4096,
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', 'att-927-1'
);
update public.information_agent_evidence_extractions
set status = 'completed', attempts = 1, completed_at = now(), document_kind = 'cahier_conditions_vente',
    extracted_facts = '[{"fact_key": "occupancy_status", "proposed_value": {"value": "vacant"}}, {"fact_key": "starting_price_eur", "proposed_value": {"value": 95000}}]'::jsonb,
    metadata = metadata || '{"reading": {"complete": true, "pages_read": 4, "pages_total": 4, "model_pages": [1, 2, 3, 4], "prompt_injection_seen": false, "first_annex_page": null, "pv_or_lease_pages": [], "named_occupant_pages": []}}'::jsonb
where asset_id = '92700000-6000-4000-8000-000000000001';

insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values
  ('92700000-5000-4000-8000-000000000001', '92700000-3000-4000-8000-000000000001',
   '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001',
   '92700000-6000-4000-8000-000000000001', 'occupancy_status', '{"value": "vacant"}'::jsonb, 'Libre',
   'Le bien vendu est actuellement libre de toute occupation', 0.9, 'semantic_evidence_v3', 2, 'page:2', 'pending'),
  ('92700000-5000-4000-8000-000000000002', '92700000-3000-4000-8000-000000000001',
   '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001',
   '92700000-6000-4000-8000-000000000001', 'starting_price_eur', '{"value": 95000}'::jsonb, '95 000 €',
   'La mise à prix est fixée à 95 000 euros', 0.9, 'semantic_evidence_v3', 3, 'page:3', 'pending');

-- L'administrateur passe en automatique, avec son jeton.
select set_config('request.jwt.claims', '{"sub":"92700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
select is(
  (select mode from public.set_information_agent_auto_publication_mode('auto')),
  'auto',
  'an administrator switches to automatic publication'
);
select set_config('request.jwt.claims', '', true);

-- Faits à juger : les faits d'une pièce lue en entier par l'IA, avec la valeur texte de l'occupation ----------------
select is(
  (select array_agg(fact_key || ':' || coalesce(value::text, value_text) || ':' || source_page order by fact_key)
   from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)),
  array['occupancy_status:vacant:2', 'starting_price_eur:95000:3'],
  'the facts of an attachment read in full by the model are judged, with their page and the text value of an occupancy'
);
select ok(
  not exists (select 1 from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v1', 50)),
  'the code of before (prompt v1) only receives the three body fields it knows: never a new field nor an attachment'
);

-- Verdicts : jamais une autre valeur ---------------------------------------------------------------------------------
select throws_ok(
  $$select public.record_information_agent_auto_publication_arbitration(
      '92700000-5000-4000-8000-000000000001', null, 'completed', true, 'clear_statement', 0.9,
      'claude-haiku-5-5', 'auto_publication_arbiter_v2', null, 'rented')$$,
  '22023', 'The verdict does not match the value of the fact.',
  'a verdict never carries another occupancy than the one of the fact'
);
select throws_ok(
  $$select public.record_information_agent_auto_publication_arbitration(
      '92700000-5000-4000-8000-000000000001', 1, 'completed', true, 'clear_statement', 0.9,
      'claude-haiku-5-5', 'auto_publication_arbiter_v2', null, 'vacant')$$,
  '22023', 'The verdict does not match the value of the fact.',
  'an occupancy is judged by its text value, never by a number'
);
select throws_ok(
  $$insert into public.information_agent_auto_publication_arbitrations (
      fact_id, case_id, message_id, sale_id, fact_key, value, value_text, status, model, prompt_version
    ) values (
      '92700000-5000-4000-8000-000000000001', '92700000-3000-4000-8000-000000000001',
      '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001', 'occupancy_status',
      null, 'squatted', 'unavailable', 'claude-haiku-5-5', 'auto_publication_arbiter_v2')$$,
  '23514', null,
  'the verdict table refuses an occupancy outside the closed list'
);
select is(
  public.record_information_agent_auto_publication_arbitration(
    '92700000-5000-4000-8000-000000000001', null, 'completed', true, 'clear_statement', 0.9,
    'claude-haiku-5-5', 'auto_publication_arbiter_v2', null, 'vacant'),
  true,
  'a verdict for the occupancy of the fact is recorded'
);
select is(
  public.record_information_agent_auto_publication_arbitration(
    '92700000-5000-4000-8000-000000000002', 95000, 'completed', true, 'clear_statement', 0.9,
    'claude-haiku-5-5', 'auto_publication_arbiter_v2', null),
  true,
  'a verdict for the starting price of the fact is recorded (text value left out)'
);
select is(
  (select array_agg(fact_key || ':' || coalesce(value::text, '-') || ':' || coalesce(value_text, '-') order by fact_key)
   from public.information_agent_auto_publication_arbitrations
   where fact_id in ('92700000-5000-4000-8000-000000000001', '92700000-5000-4000-8000-000000000002')),
  array['occupancy_status:-:vacant', 'starting_price_eur:95000:-'],
  'the verdict keeps the judged value of the fact, a number or the occupancy'
);
select ok(
  not exists (
    select 1 from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)
  ),
  'a judged fact is not judged again'
);

-- Chaque condition de la source d'un fait, redite en base ----------------------------------------------------------
create temporary table source_927 (label text, reasons text[]) on commit drop;
create function pg_temp.blocks_927() returns text[] language sql as $$
  select app_private.information_agent_auto_publication_source_blocks('92700000-5000-4000-8000-000000000001')
$$;

update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,model_pages}', '[1, 3, 4]')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'page not read by the model', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,model_pages}', '[1, 2, 3, 4]')
where asset_id = '92700000-6000-4000-8000-000000000001';

update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,complete}', 'false')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'not read in full', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,complete}', 'true')
where asset_id = '92700000-6000-4000-8000-000000000001';

update public.information_agent_fact_candidates set extraction_method = 'document_ocr_v1'
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'rules only', pg_temp.blocks_927();
update public.information_agent_fact_candidates set extraction_method = 'semantic_evidence_v3'
where id = '92700000-5000-4000-8000-000000000001';

update public.information_agent_evidence_extractions set document_kind = 'bail'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'lease', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set document_kind = 'pv_huissier'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'descriptive report', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set document_kind = null
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'no document kind', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set document_kind = 'diagnostics_techniques'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'diagnostic report', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set document_kind = 'cahier_conditions_vente'
where asset_id = '92700000-6000-4000-8000-000000000001';

-- Annexe procès-verbal ou bail (CPCE, art. R. 322-10) : le fait est page 2. Une annexe ouverte page 2 (ou avant) le
-- bloque ; ouverte page 3, après la clause d'occupation, non.
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,pv_or_lease_pages}', '[2]')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'source page in a report annex', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,pv_or_lease_pages}', '["1"]')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'annex pages unreadable', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set metadata = metadata #- '{reading,pv_or_lease_pages}'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'annex detection missing', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,pv_or_lease_pages}', '[]')
where asset_id = '92700000-6000-4000-8000-000000000001';
-- Premier titre d'annexes (« ANNEXE 1 ») à ou avant la page source, absent ou illisible ; occupant nommé sur la page.
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,first_annex_page}', '2')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'source page after the annexes heading', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,first_annex_page}', '"3"')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'annexes heading unreadable', pg_temp.blocks_927();
update public.information_agent_evidence_extractions set metadata = metadata #- '{reading,first_annex_page}'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'annexes heading reading missing', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,named_occupant_pages}', '[2]')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'named occupant on the source page', pg_temp.blocks_927();
-- Annexes après la page source (titre et procès-verbal page 3), occupant nommé sur une autre page : publiable.
update public.information_agent_evidence_extractions
set metadata = jsonb_set(jsonb_set(jsonb_set(metadata, '{reading,first_annex_page}', '3'),
  '{reading,pv_or_lease_pages}', '[3]'), '{reading,named_occupant_pages}', '[1]')
where asset_id = '92700000-6000-4000-8000-000000000001';
select is(
  pg_temp.blocks_927(),
  '{}'::text[],
  'an annex opened after the source page (the occupancy clause of the cahier) does not block'
);
update public.information_agent_fact_candidates set evidence_excerpt = 'Le bien est loué à M. Durand suivant bail'
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'quote naming a tenant', pg_temp.blocks_927();
update public.information_agent_fact_candidates set evidence_excerpt = 'Le preneur verse un loyer mensuel'
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'quote of a lease party', pg_temp.blocks_927();
update public.information_agent_fact_candidates set evidence_excerpt = 'Le bien est loué suivant bail du 1er mars 2020'
where id = '92700000-5000-4000-8000-000000000001';
select is(
  pg_temp.blocks_927(),
  '{}'::text[],
  '« loué suivant bail » in the occupancy clause, before any annex, does not block on its own'
);
update public.information_agent_fact_candidates set source_page = null
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'unknown source page', pg_temp.blocks_927();
update public.information_agent_fact_candidates
set source_page = 2, evidence_excerpt = 'Le bien vendu est actuellement libre de toute occupation'
where id = '92700000-5000-4000-8000-000000000001';
update public.information_agent_evidence_extractions
set metadata = metadata || '{"reading": {"complete": true, "pages_read": 4, "pages_total": 4, "model_pages": [1, 2, 3, 4], "prompt_injection_seen": false, "first_annex_page": null, "pv_or_lease_pages": [], "named_occupant_pages": []}}'::jsonb
where asset_id = '92700000-6000-4000-8000-000000000001';

-- Le cahier de 30 pages : clause d'occupation page 8, titre « ANNEXES » page 20, procès-verbal page 22 (un en-tête
-- long, « P.V. de description », « PR0CES-VERBAL », un bail à usage d'habitation, ou le corps d'un procès-verbal sans
-- titre donnent la même lecture, worker Python) : seule la page 8 est publiable.
select is(
  array[
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": []}', 8,
      'Le bien est loué suivant bail du 1er mars 2020'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": []}', 21, 'Les lieux sont loués'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": []}', 24, 'Les lieux sont loués'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": null, "pv_or_lease_pages": [5], "named_occupant_pages": []}', 6, 'Les lieux sont loués'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [8]}', 8, 'Le bien est loué'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": []}', null, 'Le bien est loué'),
    app_private.information_agent_auto_publication_outside_annexes(null, 8, 'Le bien est loué'),
    -- Numéro de page qui n'est pas un entier : illisible, refus.
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": 20.5, "pv_or_lease_pages": [], "named_occupant_pages": []}', 8, 'Le bien est loué'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": null, "pv_or_lease_pages": [22.5], "named_occupant_pages": []}', 8, 'Le bien est loué'),
    app_private.information_agent_auto_publication_outside_annexes(
      '{"first_annex_page": null, "pv_or_lease_pages": [], "named_occupant_pages": [3.5]}', 8, 'Le bien est loué')
  ],
  array[true, false, false, false, false, false, false, false, false, false],
  'only the page before the annexes heading and any report or lease page, without a named occupant, is publishable'
);
select ok(
  not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_outside_annexes(jsonb, integer, text)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.information_agent_auto_publication_outside_annexes(jsonb, integer, text)', 'execute'),
  'the annex check is callable by no API role'
);

update public.information_agent_fact_candidates set evidence_excerpt = '  '
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'empty quote', pg_temp.blocks_927();
update public.information_agent_fact_candidates
set evidence_excerpt = 'Le bien vendu est actuellement libre de toute occupation'
where id = '92700000-5000-4000-8000-000000000001';

update public.information_agent_fact_candidates set metadata = '{"review_reasons": ["semantic_disagreement"]}'
where id = '92700000-5000-4000-8000-000000000001';
insert into source_927 select 'review reason', pg_temp.blocks_927();
update public.information_agent_fact_candidates set metadata = '{}'
where id = '92700000-5000-4000-8000-000000000001';

update public.information_agent_evidence_extractions
set metadata = metadata #- '{reading,prompt_injection_seen}'
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'instructions marker missing', pg_temp.blocks_927();

update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,prompt_injection_seen}', 'true')
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'instructions to a model', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,prompt_injection_seen}', 'false')
where asset_id = '92700000-6000-4000-8000-000000000001';

update public.information_agent_evidence_extractions
set extracted_facts = extracted_facts || '[{"fact_key": "occupancy_status", "proposed_value": {"value": "rented"}}]'::jsonb
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'other value in the attachment', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set extracted_facts = extracted_facts - 2
where asset_id = '92700000-6000-4000-8000-000000000001';

-- Valeur des règles gardée hors des faits (cahier : « loué ») contre la lecture de l'IA (« libre »).
update public.information_agent_evidence_extractions
set metadata = metadata || '{"rule_signals": [{"fact_key": "occupancy_status", "proposed_value": {"value": "rented"}}]}'::jsonb
where asset_id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'other value read by the rules', pg_temp.blocks_927();
update public.information_agent_evidence_extractions
set metadata = metadata || '{"rule_signals": [{"fact_key": "occupancy_status", "proposed_value": {"value": "vacant"}}]}'::jsonb
where asset_id = '92700000-6000-4000-8000-000000000001';

update public.information_agent_evidence_assets set provider_attachment_id = 'portal:upload-927'
where id = '92700000-6000-4000-8000-000000000001';
insert into source_927 select 'portal upload', pg_temp.blocks_927();
update public.information_agent_evidence_assets set provider_attachment_id = 'att-927-1'
where id = '92700000-6000-4000-8000-000000000001';

select is(
  (select array_agg(label || ':' || array_to_string(reasons, ',') order by label) from source_927),
  array[
    'annex detection missing:source_page_in_pv_or_lease',
    'annex pages unreadable:source_page_in_pv_or_lease',
    'annexes heading reading missing:source_page_in_pv_or_lease',
    'annexes heading unreadable:source_page_in_pv_or_lease',
    'descriptive report:attachment_kind_excluded',
    'diagnostic report:attachment_kind_excluded',
    'empty quote:semantic_not_confirmed',
    'instructions marker missing:possible_manipulation',
    'instructions to a model:possible_manipulation',
    'lease:attachment_kind_excluded',
    'named occupant on the source page:source_page_in_pv_or_lease',
    'no document kind:attachment_kind_excluded',
    'not read in full:attachment_unreadable',
    'other value in the attachment:other_value_in_reply',
    'other value read by the rules:other_value_in_reply',
    'page not read by the model:attachment_unreadable',
    'portal upload:not_email_reply',
    'quote naming a tenant:source_page_in_pv_or_lease',
    'quote of a lease party:source_page_in_pv_or_lease',
    'review reason:statement_review_reason',
    'rules only:semantic_not_confirmed',
    'source page after the annexes heading:source_page_in_pv_or_lease',
    'source page in a report annex:source_page_in_pv_or_lease',
    'unknown source page:attachment_unreadable,source_page_in_pv_or_lease'
  ],
  'each condition of a fact of an attachment has its reason in the database'
);
select is(
  pg_temp.blocks_927(),
  '{}'::text[],
  'a fact read by the model in an attachment read in full meets every condition of its source (same value read by the rules)'
);

-- Mise à prix hors de ses bornes : illisible, jamais jugée.
update public.information_agent_fact_candidates set proposed_value = '{"value": 100000001}'
where id = '92700000-5000-4000-8000-000000000002';
select is(
  app_private.information_agent_auto_publication_source_blocks('92700000-5000-4000-8000-000000000002'),
  array['implausible_value']::text[],
  'a starting price above 100 000 000 euros is refused'
);
update public.information_agent_fact_candidates set proposed_value = '{"value": 95000}'
where id = '92700000-5000-4000-8000-000000000002';

-- Une autre valeur en attente, d'un autre message de la vente.
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at,
  provider_message_id, metadata
) values (
  '92700000-4000-4000-8000-000000000002', '92700000-2000-4000-8000-000000000001',
  '92700000-3000-4000-8000-000000000001', '92700000-0000-4000-8000-0000000000a1', 'inbound', 'reply', 'received',
  'Re: Demande d''informations', 'Le bien est loué.', now() - interval '1 day',
  'attachment-publication-provider-927-2', '{"imported_manually": false}'::jsonb
);
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
) values (
  '92700000-5000-4000-8000-000000000008', '92700000-3000-4000-8000-000000000001',
  '92700000-4000-4000-8000-000000000002', '92700000-1000-4000-8000-000000000001', 'occupancy_status',
  '{"value": "rented"}'::jsonb, 'Loué', 'Le bien est loué.', 0.9, 'pending'
);
select is(
  pg_temp.blocks_927(),
  array['other_value_for_sale']::text[],
  'another value pending for the sale, from another message, blocks'
);
delete from public.information_agent_fact_candidates where id = '92700000-5000-4000-8000-000000000008';
delete from public.information_agent_messages where id = '92700000-4000-4000-8000-000000000002';

-- Un autre fait du message pour ce champ, même de même valeur ; une autre valeur pour la vente ----------------------
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
) values (
  '92700000-5000-4000-8000-000000000009', '92700000-3000-4000-8000-000000000001',
  '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001', 'occupancy_status',
  '{"value": "vacant"}'::jsonb, 'Libre', 'Le bien est libre.', 0.9, 'rejected'
);
select ok(
  'other_value_in_reply' = any(pg_temp.blocks_927()),
  'another fact of the reply for the same field blocks, whatever its value and status'
);
delete from public.information_agent_fact_candidates where id = '92700000-5000-4000-8000-000000000009';

-- Lecture du corps par l'IA seule : jamais publiée.
update public.information_agent_evidence_assets set metadata = '{"evidence_kind": "email_body"}'
where id = '92700000-6000-4000-8000-000000000001';
select is(
  pg_temp.blocks_927(),
  array['semantic_only_body']::text[],
  'a fact of the reading of the body by the model alone is never published automatically'
);
select throws_ok(
  $$select public.record_information_agent_auto_publication_arbitration(
      '92700000-5000-4000-8000-000000000001', null, 'completed', true, 'clear_statement', 0.9,
      'claude-haiku-5-5', 'auto_publication_arbiter_v2', null, 'vacant')$$,
  '22023', null,
  'no verdict is recorded for a fact of the reading of the body by the model alone'
);
update public.information_agent_evidence_assets set metadata = '{}'
where id = '92700000-6000-4000-8000-000000000001';

-- Rien n'est envoyé à Haiku pour un fait qu'une condition de la source écarte.
update public.information_agent_evidence_extractions set document_kind = 'bail'
where asset_id = '92700000-6000-4000-8000-000000000001';
select ok(
  not exists (
    select 1 from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v3', 50)
  ),
  'Haiku is not called for a fact of a lease (a new prompt version would judge the clean facts again)'
);
select ok(
  (public.publish_information_agent_fact_auto(
    '92700000-5000-4000-8000-000000000001', 'occupancy_status', 'auto_publication_v2', 'auto_publication_arbiter_v2') -> 'reasons')
    ? 'attachment_kind_excluded',
  'the publication RPC refuses a fact of a lease'
);
update public.information_agent_evidence_extractions set document_kind = 'cahier_conditions_vente'
where asset_id = '92700000-6000-4000-8000-000000000001';
select is(
  (select count(*) from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v3', 50)),
  2::bigint,
  'the clean facts of the attachment are judged again under a new prompt version'
);

-- Case vide seulement : une occupation déjà affichée n'est pas remplacée.
update public.auction_sales set occupancy_status = 'rented' where id = '92700000-1000-4000-8000-000000000001';
select is(
  app_private.information_agent_auto_publication_sale_blocks('92700000-1000-4000-8000-000000000001', 'occupancy_status'),
  array['field_not_empty']::text[],
  'an occupancy already shown on the sale is never replaced'
);
update public.auction_sales set occupancy_status = 'unknown' where id = '92700000-1000-4000-8000-000000000001';
select is(
  app_private.information_agent_auto_publication_sale_blocks('92700000-1000-4000-8000-000000000001', 'occupancy_status'),
  '{}'::text[],
  'an unknown occupancy is an empty field'
);
-- Type de bien inconnu : jamais plausible (même règle que le moteur).
update public.auction_sales set property_type = 'unknown' where id = '92700000-1000-4000-8000-000000000001';
select is(
  app_private.information_agent_auto_publication_sale_blocks('92700000-1000-4000-8000-000000000001', 'starting_price_eur'),
  array['implausible_value']::text[],
  'a sale of unknown property type receives no automatic publication'
);
update public.auction_sales set property_type = 'apartment' where id = '92700000-1000-4000-8000-000000000001';

-- Publication de l'occupation : champ tenu par le registre ----------------------------------------------------------
select is(
  public.publish_information_agent_fact_auto(
    '92700000-5000-4000-8000-000000000001', 'occupancy_status', 'auto_publication_v2', 'auto_publication_arbiter_v2') ->> 'status',
  'published',
  'an occupancy read by the model in an attachment read in full is published'
);
select ok(
  exists (
    select 1 from public.auction_fact_claims claim
    where claim.evidence_locator ->> 'information_agent_fact_id' = '92700000-5000-4000-8000-000000000001'
      and claim.evidence_kind = 'email_attachment' and claim.extractor_name = 'information_agent'
      and claim.evidence_locator ->> 'evidence_asset_id' = '92700000-6000-4000-8000-000000000001'
      and claim.resolution_actor_type = 'agent' and claim.created_by is null
      and claim.value_jsonb = '"vacant"'::jsonb
  ),
  'the bridge creates an observation of an attachment of the email reply, without a human author'
);
select ok(
  exists (
    select 1 from public.auction_fact_claim_decisions decision
    where decision.information_agent_fact_id = '92700000-5000-4000-8000-000000000001'
      and decision.decision = 'accepted' and decision.actor_kind = 'system' and decision.publication_mode = 'auto'
      and decision.field_key = 'property.occupancy_status' and decision.lot_attachment = 'single_lot'
  ),
  'the registry journal carries the automatic acceptance of the occupancy'
);
select is(
  (select occupancy_status from public.auction_sales where id = '92700000-1000-4000-8000-000000000001'),
  'vacant',
  'the projection holds the occupancy on the sale'
);

-- Publication de la mise à prix : champ que le registre ne tient pas ---------------------------------------------------
select is(
  public.publish_information_agent_fact_auto(
    '92700000-5000-4000-8000-000000000002', 'starting_price_eur', 'auto_publication_v2', 'auto_publication_arbiter_v2') ->> 'status',
  'published',
  'a starting price read by the model in an attachment read in full is published'
);
select is(
  (select starting_price_eur from public.auction_sales where id = '92700000-1000-4000-8000-000000000001'),
  95000::numeric,
  'the publication core writes the starting price on the sale'
);
select ok(
  exists (
    select 1 from public.information_agent_fact_publications publication
    where publication.fact_id = '92700000-5000-4000-8000-000000000002' and publication.actor_kind = 'auto'
      and publication.actor_id is null and publication.policy_version = 'auto_publication_v2'
      and publication.previous_values = '{"starting_price_eur": null}'::jsonb
      and (publication.new_values ->> 'starting_price_eur')::numeric = 95000
  ),
  'the publication journal keeps the previous and the new starting price, with the automatic author'
);
select ok(
  exists (
    select 1 from public.auction_fact_claim_decisions decision
    join public.auction_fact_claims claim on claim.id = decision.claim_id
    where decision.information_agent_fact_id = '92700000-5000-4000-8000-000000000002'
      and decision.decision = 'accepted' and decision.actor_kind = 'system' and decision.publication_mode = 'auto'
      and decision.field_key = 'sale.starting_price_eur' and claim.evidence_kind = 'email_attachment'
  ),
  'the automatic decision of a field the registry does not hold is recorded, like an administrator one'
);
select is(
  (select count(*) from public.information_agent_auto_publication_decisions
   where case_id = '92700000-3000-4000-8000-000000000001' and outcome = 'published'),
  2::bigint,
  'both facts are published (two per case at most)'
);

-- La décision automatique du registre : la valeur et l'origine de l'observation sont celles du fait -------------------
update public.information_agent_fact_candidates set proposed_value = '{"value": "occupied"}'::jsonb
where id = '92700000-5000-4000-8000-000000000001';
select throws_ok(
  $$select app_private.accept_information_agent_claim_automatically(claim.id, 'auto_publication_v2')
      from public.auction_fact_claims claim
      where claim.evidence_locator ->> 'information_agent_fact_id' = '92700000-5000-4000-8000-000000000001'$$,
  '55000', 'claim_does_not_match_fact',
  'the automatic decision refuses an observation whose occupancy is not the one of the fact'
);
update public.information_agent_fact_candidates set proposed_value = '{"value": "vacant"}'::jsonb
where id = '92700000-5000-4000-8000-000000000001';
-- Retrait par le chemin existant (administrateur, jeton) --------------------------------------------------------------
select set_config('test927.claim', (
  select claim.id::text from public.auction_fact_claims claim
  where claim.evidence_locator ->> 'information_agent_fact_id' = '92700000-5000-4000-8000-000000000002'
), true) is not null as claim_found;
select set_config('request.jwt.claims', '{"sub":"92700000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select lives_ok(
  $$select public.withdraw_auction_fact_claim(current_setting('test927.claim')::uuid, 'other')$$,
  'an administrator withdraws an automatic publication of a starting price with the existing withdrawal'
);
reset role;
select is(
  (select decision.decision || ':' || decision.publication_mode
   from public.auction_fact_claim_decisions decision
   where decision.information_agent_fact_id = '92700000-5000-4000-8000-000000000002'
   order by decision.seq desc limit 1),
  'withdrawn:manual',
  'the withdrawal is the latest decision, made by a person'
);
select set_config('request.jwt.claims', '', true);

-- Motif private_person_involved : Haiku refuse un passage qui concerne un particulier nommé -------------------------
select lives_ok(
  $$insert into public.information_agent_auto_publication_arbitrations (
      fact_id, case_id, message_id, sale_id, fact_key, value, value_text, status, publish, reason_code, model,
      prompt_version
    ) values (
      '92700000-5000-4000-8000-000000000001', '92700000-3000-4000-8000-000000000001',
      '92700000-4000-4000-8000-000000000001', '92700000-1000-4000-8000-000000000001', 'occupancy_status',
      null, 'vacant', 'completed', false, 'private_person_involved', 'claude-haiku-5-5', 'auto_publication_arbiter_v2')$$,
  'the verdict table accepts the reason private_person_involved'
);

-- Une seule voie 'auto' : la RPC de publication lit la source du fait avant le noyau --------------------------------
select ok(
  (select position('information_agent_auto_publication_source_blocks(v_fact.id)' in prosrc) > 0
          and position('information_agent_auto_publication_source_blocks(v_fact.id)' in prosrc)
            < position('apply_information_agent_fact' in prosrc)
     from pg_proc where oid = 'public.publish_information_agent_fact_auto(uuid, text, text, text)'::regprocedure),
  'the publication reads the conditions of the source of the fact before the core'
);
select is(
  (select count(*) from pg_proc where proname = 'publish_information_agent_fact_auto'),
  1::bigint,
  'a single automatic publication RPC remains'
);

-- Durée de conservation : verdicts (valeur texte comprise), journal du moteur et journal des publications suivent la
-- vente (suppression en cascade), comme les pièces.
select ok(
  (select count(*) from public.information_agent_auto_publication_arbitrations
   where sale_id = '92700000-1000-4000-8000-000000000001' and value_text is not null) > 0
  and (select count(*) from public.information_agent_auto_publication_decisions
       where sale_id = '92700000-1000-4000-8000-000000000001') > 0
  and (select count(*) from public.information_agent_fact_publications
       where sale_id = '92700000-1000-4000-8000-000000000001') > 0,
  'the sale has verdicts with a text value, engine decisions and publications before its deletion'
);
-- Même ordre que la purge des ventes (purge_expired_auction_sales) : les demandes, puis la vente.
select count(*) > 0 from public.bridge_auction_sales_to_outcome_graph();
delete from public.information_agent_missions where sale_id = '92700000-1000-4000-8000-000000000001';
delete from public.auction_sales where id = '92700000-1000-4000-8000-000000000001';
select ok(
  not exists (select 1 from public.information_agent_auto_publication_arbitrations
              where sale_id = '92700000-1000-4000-8000-000000000001')
  and not exists (select 1 from public.information_agent_auto_publication_decisions
                  where sale_id = '92700000-1000-4000-8000-000000000001')
  and not exists (select 1 from public.information_agent_fact_publications
                  where sale_id = '92700000-1000-4000-8000-000000000001')
  and not exists (select 1 from public.information_agent_evidence_assets
                  where id = '92700000-6000-4000-8000-000000000001'),
  'the verdicts (text value included), the engine journal, the publication journal and the pieces leave with the sale'
);

select * from finish();
rollback;
