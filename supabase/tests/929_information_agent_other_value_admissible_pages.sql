-- 20261212100300 (30/11/2026, revue de sécurité) : une autre surface, un autre terrain, un autre nombre de pièces ou
-- une autre mise à prix lus sur une page de procès-verbal, de bail ou d'occupant nommé de la même pièce ne bloquent
-- plus ; une autre page d'annexe (attestation Carrez des diagnostics), une page admissible, une valeur sans page,
-- une autre pièce ou une lecture des annexes absente bloquent toujours ; une autre occupation bloque quelle que soit
-- sa page ; une page de l'échantillon de contrôle du filtre des pages n'est jamais publiée.
begin;

set local timezone = 'UTC';

select plan(17);

select ok(
  not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text)', 'execute')
  and not has_function_privilege('anon', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text)', 'execute'),
  'the excluded page check is callable by no API role'
);

-- Mêmes cas que pageExcludedFromPiece (TypeScript) et page_excluded_from_piece (Python).
select is(
  array[
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '22', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '7', 'rooms_count'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '22.0', 'starting_price_eur'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '25', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '5', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '22', 'occupancy_status'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '7', 'occupancy_status'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '"22"', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '22.5', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', null, 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page('{"pv_or_lease_pages": [22]}', '22', 'surface_m2'),
    app_private.information_agent_auto_publication_excluded_page(null, '22', 'surface_m2')
  ],
  array[true, true, true, false, false, false, false, false, false, false, false, false],
  'only a report, lease or named occupant page excludes another numeric value; never an occupancy, another annex page or an unreadable page'
);

-- Fixtures : une vente, un dossier, un message, le cahier joint (annexes dès la page 20, procès-verbal page 22) ----
insert into auth.users (id) values ('92900000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('92900000-0000-4000-8000-0000000000a1', 'other-value-admin-929@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur, occupancy_status,
  raw_payload, sale_procedure, sale_venue_type, quality_flags
) values (
  '92900000-1000-4000-8000-000000000001', 'licitor', 'https://example.test/929/sale-1', 'upcoming',
  current_timestamp + interval '20 days', 'Alphaville', 'apartment', null, 'unknown',
  '{}'::jsonb, '{}'::jsonb, 'tribunal', '[]'::jsonb
);
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
) values (
  '92900000-3000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-0000-4000-8000-0000000000a1', 'review', 'source_lawyer', 'avocat-929@example.test',
  'avocat-929@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['surface'], array['surface'], now() - interval '3 days', now() - interval '2 days'
);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
) values (
  '92900000-2000-4000-8000-000000000001', '92900000-0000-4000-8000-0000000000a1',
  '92900000-1000-4000-8000-000000000001', '92900000-3000-4000-8000-000000000001', 'sent',
  'avocat-929@example.test', 'Demande d''informations', 'Merci de nous transmettre les pièces.',
  array['surface'], array['surface'], '929-pgtap'
);
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
) values (
  '92900000-4000-4000-8000-000000000001', '92900000-2000-4000-8000-000000000001',
  '92900000-3000-4000-8000-000000000001', '92900000-0000-4000-8000-0000000000a1',
  'inbound', 'reply', 'received', 'Re: Demande d''informations',
  'Veuillez trouver ci-joint le cahier des conditions de vente.',
  now() - interval '2 days', 'other-value-provider-929-1',
  '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}}'::jsonb
);
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256,
  provider_attachment_id
)
select
  fixture.asset_id::uuid, '92900000-3000-4000-8000-000000000001', '92900000-4000-4000-8000-000000000001',
  '92900000-1000-4000-8000-000000000001',
  '92900000-3000-4000-8000-000000000001/92900000-4000-4000-8000-000000000001/' || fixture.name,
  fixture.name, 'application/pdf', 4096, repeat(fixture.digit, 64), 'att-929-' || fixture.digit
from (
  values
    ('92900000-6000-4000-8000-000000000001', 'cahier.pdf', 'a'),
    ('92900000-6000-4000-8000-000000000002', 'autre-piece.pdf', 'b')
) as fixture(asset_id, name, digit);
update public.information_agent_evidence_extractions
set status = 'completed', attempts = 1, completed_at = now(), document_kind = 'cahier_conditions_vente',
    extracted_facts = '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]'::jsonb,
    metadata = metadata || '{"reading": {"complete": true, "model_pages": [1, 2, 3, 4, 5, 6], "prompt_injection_seen": false, "first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}}'::jsonb
where asset_id in ('92900000-6000-4000-8000-000000000001', '92900000-6000-4000-8000-000000000002');

insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values (
  '92900000-5000-4000-8000-000000000001', '92900000-3000-4000-8000-000000000001',
  '92900000-4000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-6000-4000-8000-000000000001', 'surface_m2', '{"value": 64.35}'::jsonb, '64,35 m²',
  'La superficie privative de ce lot est de 64,35 m²', 0.9, 'semantic_evidence_v3', 4, 'page:4', 'pending'
), (
  '92900000-5000-4000-8000-000000000003', '92900000-3000-4000-8000-000000000001',
  '92900000-4000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-6000-4000-8000-000000000001', 'occupancy_status', '{"value": "vacant"}'::jsonb, 'Libre',
  'Le bien vendu est actuellement libre de toute occupation', 0.9, 'semantic_evidence_v3', 3, 'page:3', 'pending'
);

create function pg_temp.blocks_929(p_fact text) returns text[] language sql as $$
  select app_private.information_agent_auto_publication_source_blocks(p_fact::uuid)
$$;
create function pg_temp.other_value_929() returns boolean language sql as $$
  select 'other_value_in_reply' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000001'))
$$;
create function pg_temp.facts_929(p_facts jsonb, p_signals jsonb default null) returns boolean language plpgsql as $$
begin
  update public.information_agent_evidence_extractions
  set extracted_facts = p_facts,
      metadata = case when p_signals is null then metadata - 'rule_signals'
                      else jsonb_set(metadata, '{rule_signals}', p_signals) end
  where asset_id = '92900000-6000-4000-8000-000000000001';
  return pg_temp.other_value_929();
end;
$$;

select ok(not pg_temp.other_value_929(), 'the fact alone in its piece has no other value');

select ok(
  not pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 70.1}, "source_page": 22},
      {"fact_key": "surface_m2", "proposed_value": {"value": 61}, "source_page": 7}]'
  ),
  'a surface of the descriptive report or of a named occupant page no longer blocks'
);
select ok(
  pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 68}, "source_page": 30}]'
  ),
  'another Carrez surface in the annexed diagnostics still blocks'
);
select ok(
  not pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 30}]'
  ),
  'the same Carrez surface in the annexed diagnostics does not block'
);
select ok(
  pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 70.1}, "source_page": 6}]'
  ),
  'a contradiction between two admissible pages still blocks'
);
select ok(
  pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 70.1}}]'
  ),
  'a value without a known page still blocks'
);

update public.information_agent_evidence_extractions
set metadata = metadata #- '{reading,first_annex_page}'
where asset_id = '92900000-6000-4000-8000-000000000001';
select ok(
  pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4},
      {"fact_key": "surface_m2", "proposed_value": {"value": 70.1}, "source_page": 22}]'
  ),
  'without the annex reading no page is excluded: every other value blocks'
);
update public.information_agent_evidence_extractions
set metadata = jsonb_set(metadata, '{reading,first_annex_page}', '20')
where asset_id = '92900000-6000-4000-8000-000000000001';

-- Occupation : une valeur des règles sur une page qui nomme l'occupant bloque toujours un « libre ».
do $$
begin
  perform pg_temp.facts_929(
    '[{"fact_key": "occupancy_status", "proposed_value": {"value": "vacant"}, "source_page": 3}]',
    '[{"fact_key": "occupancy_status", "proposed_value": {"value": "rented"}, "source_page": 7}]'
  );
end;
$$;
select ok(
  'other_value_in_reply' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000003')),
  'a rented signal of the rules on a page naming the tenant blocks a vacant value'
);
do $$
begin
  perform pg_temp.facts_929(
    '[{"fact_key": "occupancy_status", "proposed_value": {"value": "vacant"}, "source_page": 3},
      {"fact_key": "occupancy_status", "proposed_value": {"value": "occupied"}, "source_page": 22}]'
  );
end;
$$;
select ok(
  'other_value_in_reply' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000003')),
  'an occupancy read in the descriptive report blocks too'
);
do $$
begin
  perform pg_temp.facts_929('[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]');
end;
$$;

-- Autre fait du message pour ce champ : un fait de la même pièce sur une page de procès-verbal ne bloque plus ------
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values (
  '92900000-5000-4000-8000-000000000002', '92900000-3000-4000-8000-000000000001',
  '92900000-4000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-6000-4000-8000-000000000001', 'surface_m2', '{"value": 70.1}'::jsonb, '70,1 m²',
  'L''appartement d''une superficie de 70,10 m²', 0.82, 'document_ocr_v1', 22, 'page:22', 'pending'
);
select ok(not pg_temp.other_value_929(), 'another fact of the same piece read on a report page does not block');

update public.information_agent_fact_candidates set source_page = 30
where id = '92900000-5000-4000-8000-000000000002';
select ok(pg_temp.other_value_929(), 'another fact of the same piece read in the annexed diagnostics blocks');

update public.information_agent_fact_candidates
set source_page = 22, evidence_asset_id = '92900000-6000-4000-8000-000000000002'
where id = '92900000-5000-4000-8000-000000000002';
select ok(pg_temp.other_value_929(), 'another fact of another piece of the message blocks, whatever its page');
delete from public.information_agent_fact_candidates where id = '92900000-5000-4000-8000-000000000002';

-- Échantillon de contrôle du filtre des pages : jamais publié ---------------------------------------------------
update public.information_agent_evidence_extractions
set metadata = jsonb_set(
  jsonb_set(metadata, '{reading,scope}', '"filtered_v1"'),
  '{reading,page_filter}', '{"retained": [1, 2, 3], "sample": [4, 9], "excluded": {}}'
)
where asset_id = '92900000-6000-4000-8000-000000000001';
select ok(
  'source_page_in_control_sample' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000001')),
  'a fact read on a page of the control sample is never published'
);
select ok(
  not ('source_page_in_control_sample' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000003'))),
  'a fact read on a retained page is not refused for the sample'
);
update public.information_agent_evidence_extractions
set metadata = metadata #- '{reading,page_filter,sample}'
where asset_id = '92900000-6000-4000-8000-000000000001';
select ok(
  'source_page_in_control_sample' = any(pg_temp.blocks_929('92900000-5000-4000-8000-000000000003')),
  'a filtered reading whose sample is unreadable is refused'
);

select * from finish();

rollback;
