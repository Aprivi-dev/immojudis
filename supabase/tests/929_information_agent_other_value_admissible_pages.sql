-- 20261212100300 (30/11/2026) : une valeur lue sur une page exclue d'une pièce (annexe, procès-verbal, bail, occupant
-- nommé) ne bloque plus une valeur publiable de la même pièce ; une valeur d'une page admissible, sans page connue,
-- d'une autre pièce ou d'une lecture des annexes absente bloque toujours.
begin;

set local timezone = 'UTC';

select plan(11);

select ok(
  not has_function_privilege('service_role', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb)', 'execute')
  and not has_function_privilege('anon', 'app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb)', 'execute'),
  'the excluded page check is callable by no API role'
);

-- Mêmes cas que pageExcludedFromPiece (TypeScript) et page_excluded_from_piece (Python).
select is(
  array[
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '25'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": null, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '22'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '7'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '5'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '"25"'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', '25.5'),
    app_private.information_agent_auto_publication_excluded_page(
      '{"first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": [7]}', null),
    app_private.information_agent_auto_publication_excluded_page('{"pv_or_lease_pages": [22]}', '25'),
    app_private.information_agent_auto_publication_excluded_page(null, '25')
  ],
  array[true, true, true, false, false, false, false, false, false],
  'a page is excluded only after the annexes heading, from a report or lease page on, or with a named occupant, and only with a readable page and annex reading'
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
    metadata = metadata || '{"reading": {"complete": true, "model_pages": [1, 2, 3, 4, 5, 6], "prompt_injection_seen": false, "first_annex_page": 20, "pv_or_lease_pages": [22], "named_occupant_pages": []}}'::jsonb
where asset_id in ('92900000-6000-4000-8000-000000000001', '92900000-6000-4000-8000-000000000002');

insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values (
  '92900000-5000-4000-8000-000000000001', '92900000-3000-4000-8000-000000000001',
  '92900000-4000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-6000-4000-8000-000000000001', 'surface_m2', '{"value": 64.35}'::jsonb, '64,35 m²',
  'La superficie privative de ce lot est de 64,35 m²', 0.9, 'semantic_evidence_v3', 4, 'page:4', 'pending'
);

create function pg_temp.other_value_929() returns boolean language sql as $$
  select 'other_value_in_reply' = any(
    app_private.information_agent_auto_publication_source_blocks('92900000-5000-4000-8000-000000000001')
  )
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
      {"fact_key": "surface_m2", "proposed_value": {"value": 58}, "source_page": 24},
      {"fact_key": "surface_m2", "proposed_value": {"value": 68}, "source_page": 30}]'
  ),
  'values read by the rules on the report, the lease and the annexed diagnostics no longer block'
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
select ok(
  not pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]',
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 70.1}, "source_page": 23}]'
  )
  and pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]',
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 70.1}, "source_page": 3}]'
  )
  and pg_temp.facts_929(
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]',
    '[{"fact_key": "surface_m2", "proposed_value": {"value": 70.1}}]'
  ),
  'a value of the rules kept apart counts by its page the same way, and without a page it blocks'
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
do $$
begin
  perform pg_temp.facts_929('[{"fact_key": "surface_m2", "proposed_value": {"value": 64.35}, "source_page": 4}]');
end;
$$;

-- Autre fait du message pour ce champ : un fait de la même pièce sur une page exclue ne bloque plus ------------
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator, status
) values (
  '92900000-5000-4000-8000-000000000002', '92900000-3000-4000-8000-000000000001',
  '92900000-4000-4000-8000-000000000001', '92900000-1000-4000-8000-000000000001',
  '92900000-6000-4000-8000-000000000001', 'surface_m2', '{"value": 70.1}'::jsonb, '70,1 m²',
  'L''appartement d''une superficie de 70,10 m²', 0.82, 'document_ocr_v1', 22, 'page:22', 'pending'
);
select ok(not pg_temp.other_value_929(), 'another fact of the same piece read on an excluded page does not block');

update public.information_agent_fact_candidates set source_page = 6
where id = '92900000-5000-4000-8000-000000000002';
select ok(pg_temp.other_value_929(), 'another fact of the same piece read on an admissible page blocks');

update public.information_agent_fact_candidates
set source_page = 22, evidence_asset_id = '92900000-6000-4000-8000-000000000002'
where id = '92900000-5000-4000-8000-000000000002';
select ok(pg_temp.other_value_929(), 'another fact of another piece of the message blocks, whatever its page');

select * from finish();

rollback;
