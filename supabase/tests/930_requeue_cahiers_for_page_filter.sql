-- 20261212100500 (30/11/2026 ; remise en file de 20261212100400, retirée avant toute application) : les cahiers
-- terminés dont la lecture par l'IA n'est pas complète repartent en file pour le filtre des pages, et un cahier
-- classé diagnostic par l'ancien classement (titre du cahier dans le texte) ; une lecture complète, un procès-verbal,
-- un bail, un vrai diagnostic, une pièce sans type, une pièce rejetée, une pièce d'un dossier opposé ou une pièce
-- dont le fichier a disparu ne bougent pas, ni les faits déjà acceptés ; un second passage ne remet plus rien en file.
begin;

select plan(12);

insert into auth.users (id) values ('93000000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('93000000-0000-4000-8000-0000000000a1', 'requeue-admin-930@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

insert into public.auction_sales (id, source_name, source_url, status, sale_date, raw_payload)
values (
  '93000000-1000-4000-8000-000000000001', 'licitor', 'https://example.test/930/sale', 'upcoming',
  current_timestamp + interval '20 days', '{}'::jsonb
);
-- Deux dossiers : le second est opposé (opposition enregistrée au dossier).
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at, metadata
)
select
  fixture.case_id::uuid, '93000000-1000-4000-8000-000000000001', '93000000-0000-4000-8000-0000000000a1', 'review',
  'source_lawyer', fixture.email, fixture.email, 'Demande d''informations',
  'Merci de nous transmettre les informations manquantes.', array['surface'], array['surface'],
  now() - interval '3 days', now() - interval '2 days', fixture.metadata::jsonb
from (
  values
    ('93000000-3000-4000-8000-000000000001', 'avocat-930@example.test', '{}'),
    ('93000000-3000-4000-8000-000000000002', 'avocat-oppose-930@example.test',
     '{"last_inbound_contact_opposed": true}')
) as fixture(case_id, email, metadata);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
)
select
  fixture.mission_id::uuid, '93000000-0000-4000-8000-0000000000a1', '93000000-1000-4000-8000-000000000001',
  fixture.case_id::uuid, 'sent', fixture.email, 'Demande d''informations',
  'Merci de nous transmettre les informations manquantes.', array['surface'], array['surface'], '930-pgtap'
from (
  values
    ('93000000-2000-4000-8000-000000000001', '93000000-3000-4000-8000-000000000001', 'avocat-930@example.test'),
    ('93000000-2000-4000-8000-000000000002', '93000000-3000-4000-8000-000000000002',
     'avocat-oppose-930@example.test')
) as fixture(mission_id, case_id, email);
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
)
select
  fixture.message_id::uuid, fixture.mission_id::uuid, fixture.case_id::uuid,
  '93000000-0000-4000-8000-0000000000a1', 'inbound', 'reply', 'received', 'Re: Demande d''informations',
  'Voici le cahier des conditions de vente.', now() - interval '2 days', fixture.provider_id,
  '{"imported_manually": false, "sender_authentication": {"status": "pass"}, "sender_matches_recipient": true}'::jsonb
from (
  values
    ('93000000-4000-4000-8000-000000000001', '93000000-2000-4000-8000-000000000001',
     '93000000-3000-4000-8000-000000000001', 'requeue-provider-930-1'),
    ('93000000-4000-4000-8000-000000000002', '93000000-2000-4000-8000-000000000002',
     '93000000-3000-4000-8000-000000000002', 'requeue-provider-930-2')
) as fixture(message_id, mission_id, case_id, provider_id);

-- Une pièce par cas ; le déclencheur de réception crée sa ligne d'extraction en file.
--   1 cahier lu en partie par l'IA (remis en file)     2 cahier lu en entier par l'IA
--   3 procès-verbal lu en partie                       4 bail lu en partie
--   5 cahier d'un dossier opposé                       6 cahier rejeté par un administrateur
--   7 cahier dont le fichier a disparu                 8 pièce sans type ni lecture enregistrée
--   9 cahier classé diagnostic (remis en file)        10 vrai diagnostic lu en partie
--  11 cahier déjà relu avec le filtre, resté incomplet
--  12 cahier lu en entier par l'IA, sans lecture des annexes (remis en file)
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256, review_status
)
select
  fixture.asset_id::uuid, fixture.case_id::uuid,
  case when fixture.case_id like '%1' then '93000000-4000-4000-8000-000000000001'
       else '93000000-4000-4000-8000-000000000002' end::uuid,
  '93000000-1000-4000-8000-000000000001',
  fixture.case_id || '/930/' || fixture.name, fixture.name, 'application/pdf', 4096, repeat(fixture.digit, 64),
  fixture.review_status
from (
  values
    ('93000000-6000-4000-8000-000000000001', '93000000-3000-4000-8000-000000000001', 'cahier-partiel.pdf', 'a', 'pending'),
    ('93000000-6000-4000-8000-000000000002', '93000000-3000-4000-8000-000000000001', 'cahier-complet.pdf', 'b', 'pending'),
    ('93000000-6000-4000-8000-000000000003', '93000000-3000-4000-8000-000000000001', 'pv.pdf', 'c', 'pending'),
    ('93000000-6000-4000-8000-000000000004', '93000000-3000-4000-8000-000000000001', 'bail.pdf', 'd', 'pending'),
    ('93000000-6000-4000-8000-000000000005', '93000000-3000-4000-8000-000000000002', 'cahier-oppose.pdf', 'e', 'pending'),
    ('93000000-6000-4000-8000-000000000006', '93000000-3000-4000-8000-000000000001', 'cahier-rejete.pdf', 'f', 'rejected'),
    ('93000000-6000-4000-8000-000000000007', '93000000-3000-4000-8000-000000000001', 'cahier-efface.pdf', '1', 'pending'),
    ('93000000-6000-4000-8000-000000000008', '93000000-3000-4000-8000-000000000001', 'ancienne.pdf', '2', 'pending'),
    ('93000000-6000-4000-8000-000000000009', '93000000-3000-4000-8000-000000000001', 'piece-1.pdf', '3', 'pending'),
    ('93000000-6000-4000-8000-000000000010', '93000000-3000-4000-8000-000000000001', 'dpe.pdf', '4', 'pending'),
    ('93000000-6000-4000-8000-000000000011', '93000000-3000-4000-8000-000000000001', 'relu.pdf', '5', 'pending'),
    ('93000000-6000-4000-8000-000000000012', '93000000-3000-4000-8000-000000000001', 'sans-annexes.pdf', '6', 'pending')
) as fixture(asset_id, case_id, name, digit, review_status);

-- Fichiers présents dans le bucket privé, sauf celui de la pièce 7.
insert into storage.objects (bucket_id, name)
select asset.storage_bucket, asset.storage_path
  from public.information_agent_evidence_assets asset
 where asset.id::text like '93000000-6000-%' and asset.id <> '93000000-6000-4000-8000-000000000007';

update public.information_agent_evidence_extractions extraction
   set status = 'completed', attempts = 1, completed_at = now() - interval '1 day',
       document_kind = fixture.kind, summary = 'Lecture terminée.', metadata = fixture.metadata::jsonb
  from (
    values
      ('93000000-6000-4000-8000-000000000001', 'cahier_conditions_vente', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000002', 'cahier_conditions_vente',
       '{"reading": {"complete": true, "first_annex_page": null}}'),
      ('93000000-6000-4000-8000-000000000003', 'pv_huissier', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000004', 'bail', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000005', 'cahier_conditions_vente', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000006', 'cahier_conditions_vente', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000007', 'cahier_conditions_vente', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000008', null, '{}'),
      ('93000000-6000-4000-8000-000000000009', 'diagnostics_techniques', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000010', 'diagnostics_techniques', '{"reading": {"complete": false}}'),
      ('93000000-6000-4000-8000-000000000011', 'cahier_conditions_vente',
       '{"reading": {"complete": false, "scope": "filtered_v1", "first_annex_page": null}}'),
      ('93000000-6000-4000-8000-000000000012', 'cahier_conditions_vente', '{"reading": {"complete": true}}')
  ) as fixture(asset_id, kind, metadata)
 where extraction.asset_id = fixture.asset_id::uuid;
update public.information_agent_evidence_extractions
   set extracted_text = case asset_id
     when '93000000-6000-4000-8000-000000000009'
       then '--- page 1 ---\nCAHIER DES CONDITIONS DE VENTE. Désignation : superficie selon la loi Carrez.'
     else '--- page 1 ---\nDiagnostic de performance énergétique, mesurage loi Carrez.'
   end
 where asset_id in ('93000000-6000-4000-8000-000000000009', '93000000-6000-4000-8000-000000000010');

-- Un fait déjà accepté de la pièce remise en file.
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, evidence_asset_id, fact_key, proposed_value, display_value, evidence_excerpt,
  confidence, extraction_method, source_page, source_locator
) values (
  '93000000-5000-4000-8000-000000000001', '93000000-3000-4000-8000-000000000001',
  '93000000-4000-4000-8000-000000000001', '93000000-1000-4000-8000-000000000001',
  '93000000-6000-4000-8000-000000000001', 'starting_price_eur', '{"value": 95000}'::jsonb, '95 000 €',
  'La mise à prix est fixée à 95 000 euros', 0.9, 'semantic_evidence_v3', 3, 'page:3'
);
update public.information_agent_fact_candidates
   set status = 'accepted', reviewed_by = '93000000-0000-4000-8000-0000000000a1', reviewed_at = now()
 where id = '93000000-5000-4000-8000-000000000001';

create temporary table pgtap_930_before on commit drop as
select asset_id, status, attempts, completed_at, metadata, updated_at
  from public.information_agent_evidence_extractions
 where asset_id::text like '93000000-6000-%';
create temporary table pgtap_930_facts_before on commit drop as
select fact.* from public.information_agent_fact_candidates fact where fact.id::text like '93000000-5000-%';

select ok(
  not has_function_privilege(
    'service_role', 'app_private.requeue_evidence_extractions_for_page_filter()', 'execute'
  )
  and not has_function_privilege(
    'authenticated', 'app_private.requeue_evidence_extractions_for_page_filter()', 'execute'
  )
  and not has_function_privilege('anon', 'app_private.requeue_evidence_extractions_for_page_filter()', 'execute'),
  'the requeue is executable by no API role'
);

select is(
  app_private.requeue_evidence_extractions_for_page_filter(),
  3,
  'the partial cahier, the cahier filed as a diagnostic and the cahier without annex reading are put back in the queue'
);

select ok(
  (
    select status = 'queued' and attempts = 0
      from public.information_agent_evidence_extractions
     where asset_id = '93000000-6000-4000-8000-000000000012'
  ),
  'a cahier read in full but without the annex reading is read again'
);

select ok(
  (
    select bool_and(
             status = 'queued' and attempts = 0 and error_code is null and error_message is null
             and completed_at is null and locked_at is null and available_at <= statement_timestamp()
           )
      from public.information_agent_evidence_extractions
     where asset_id in ('93000000-6000-4000-8000-000000000001', '93000000-6000-4000-8000-000000000009')
  ),
  'they are queued again with no attempt spent, no error and no completion'
);

select is(
  (
    select count(*)::integer
      from public.claim_information_agent_evidence_extractions(10) claimed
     where claimed.asset_id = '93000000-6000-4000-8000-000000000001'
  ),
  1,
  'the worker claim takes the partial cahier'
);

select ok(
  (
    select (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
           is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
      from public.information_agent_evidence_extractions extraction
      join pgtap_930_before before using (asset_id)
     where extraction.asset_id = '93000000-6000-4000-8000-000000000002'
  ),
  'a piece read in full by the model, with its annex reading, is untouched'
);

select ok(
  (
    select bool_and(
             (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
               is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
           )
      from public.information_agent_evidence_extractions extraction
      join pgtap_930_before before using (asset_id)
     where extraction.asset_id in (
       '93000000-6000-4000-8000-000000000003', '93000000-6000-4000-8000-000000000004'
     )
  ),
  'a descriptive report or a lease read in part is untouched'
);

select ok(
  (
    select bool_and(
             (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
               is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
           )
      from public.information_agent_evidence_extractions extraction
      join pgtap_930_before before using (asset_id)
     where extraction.asset_id in (
       '93000000-6000-4000-8000-000000000005', '93000000-6000-4000-8000-000000000006',
       '93000000-6000-4000-8000-000000000007'
     )
  ),
  'a piece of an opposed case, a rejected piece and a piece whose file is gone are untouched'
);

select ok(
  (
    select bool_and(
             (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
               is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
           )
      from public.information_agent_evidence_extractions extraction
      join pgtap_930_before before using (asset_id)
     where extraction.asset_id in (
       '93000000-6000-4000-8000-000000000008', '93000000-6000-4000-8000-000000000010'
     )
  ),
  'a piece without a kind (a message body) and a real diagnostic are untouched'
);

select ok(
  (
    select (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
           is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
      from public.information_agent_evidence_extractions extraction
      join pgtap_930_before before using (asset_id)
     where extraction.asset_id = '93000000-6000-4000-8000-000000000011'
  ),
  'a piece already read again with the page filter and still incomplete is never put back in the queue'
);

select ok(
  (
    select (fact.status, fact.reviewed_at, fact.proposed_value, fact.source_page)
           is not distinct from (before.status, before.reviewed_at, before.proposed_value, before.source_page)
           and fact.status = 'accepted'
      from public.information_agent_fact_candidates fact
      join pgtap_930_facts_before before using (id)
  ),
  'an accepted fact of a piece put back in the queue does not move'
);

select is(
  app_private.requeue_evidence_extractions_for_page_filter(),
  0,
  'a second run puts nothing back in the queue'
);

select * from finish();

rollback;
