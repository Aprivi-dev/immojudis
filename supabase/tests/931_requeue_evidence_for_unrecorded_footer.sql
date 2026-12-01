-- 20261212100600 (01/12/2026, décision du propriétaire) : les réponses d'un dossier dont le message envoyé n'enregistre
-- aucun prestataire d'IA sont lues par le prestataire actuel. Lecture du pied : mêmes cas que le worker Python
-- (test_llm_provider_switch.py, fetch_footer_ai_provider). Les pièces refusées pour AI_PROVIDER_MISMATCH d'un tel
-- dossier repartent en file ; une pièce d'un dossier qui enregistre un autre prestataire, une pièce lue, rejetée,
-- opposée (dossier, contact ou message traité comme une opposition) ou dont le fichier a disparu ne bougent pas ; une
-- pièce relue n'est plus remise en file. Côté arbitre, les verdicts AI_PROVIDER_MISMATCH d'un tel dossier ne comptent
-- plus parmi les 3 permis ; ceux d'un dossier qui enregistre un autre prestataire, les autres verdicts et le délai
-- d'une heure comptent toujours.
begin;

set local timezone = 'UTC';

select plan(13);

insert into auth.users (id) values ('93100000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('93100000-0000-4000-8000-0000000000a1', 'footer-requeue-admin-931@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

-- Une vente par dossier.
insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur,
  raw_payload, sale_procedure, sale_venue_type, quality_flags
)
select
  ('93100000-1000-4000-8000-00000000000' || n)::uuid, 'licitor', 'https://example.test/931/sale-' || n, 'upcoming',
  current_timestamp + interval '20 days', 'Alphaville', 'house', 90000,
  '{}'::jsonb, '{}'::jsonb, 'tribunal', '[]'::jsonb
from generate_series(1, 6) as n;

-- Dossiers : 1 sans prestataire enregistré ; 2 Replicate enregistré ; 3 sans prestataire, opposition au dossier ;
-- 4 lecture du pied seulement ; 5 sans prestataire, contact opposé ; 6 sans prestataire, message traité comme une
-- opposition.
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at, metadata
)
select
  ('93100000-3000-4000-8000-00000000000' || fixture.n)::uuid,
  ('93100000-1000-4000-8000-00000000000' || fixture.n)::uuid,
  '93100000-0000-4000-8000-0000000000a1', 'review', 'source_lawyer', fixture.email, fixture.email,
  'Demande d''informations', 'Merci de nous transmettre les informations manquantes.', array['surface'],
  array['surface'], now() - interval '20 days', now() - interval '2 days', fixture.metadata::jsonb
from (
  values
    (1, 'avocat-931a@example.test', '{}'),
    (2, 'avocat-931b@example.test', '{}'),
    (3, 'avocat-931c@example.test', '{"last_inbound_contact_opposed": true}'),
    (4, 'avocat-931d@example.test', '{}'),
    (5, 'avocat-931e@example.test', '{}'),
    (6, 'avocat-931f@example.test', '{}')
) as fixture(n, email, metadata);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
)
select
  ('93100000-2000-4000-8000-00000000000' || case_row.n)::uuid, '93100000-0000-4000-8000-0000000000a1',
  ('93100000-1000-4000-8000-00000000000' || case_row.n)::uuid,
  ('93100000-3000-4000-8000-00000000000' || case_row.n)::uuid, 'sent', case_row.recipient_email,
  'Demande d''informations', 'Merci de nous transmettre les informations manquantes.', array['surface'],
  array['surface'], '931-pgtap'
from (
  select right(id::text, 1)::integer as n, recipient_email
    from public.information_agent_cases
   where id::text like '93100000-3000-%'
) as case_row;

-- Contact opposé du dossier 5.
insert into public.information_agent_contacts (email, opposition_status, opposed_at)
values ('avocat-931e@example.test', 'opposed', now() - interval '1 day');

-- Messages envoyés (70…) : le dossier 2 a d'abord envoyé un message sans prestataire, puis un message qui nomme
-- Replicate (seul le dernier compte). Messages reçus (40…) : les pièces des dossiers 1, 2, 3, 5 et 6 (40…1, 3, 5, 6,
-- 7 ; celui du dossier 6 traité par un administrateur comme une opposition), les faits du corps des dossiers 1 et 2
-- (40…2, 4).
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  sent_at, received_at, provider_message_id, metadata, created_at
)
select
  fixture.message_id::uuid, ('93100000-2000-4000-8000-00000000000' || fixture.n)::uuid,
  ('93100000-3000-4000-8000-00000000000' || fixture.n)::uuid, '93100000-0000-4000-8000-0000000000a1',
  fixture.direction, fixture.kind, fixture.delivery, fixture.subject, fixture.body,
  case when fixture.direction = 'outbound' then now() - fixture.age end,
  case when fixture.direction = 'inbound' then now() - fixture.age end,
  fixture.provider_id, fixture.metadata::jsonb, now() - fixture.age
from (
  values
    ('93100000-7000-4000-8000-000000000001', 1, 'outbound', 'initial', 'sent', 'Demande d''informations',
     'Merci de nous transmettre la surface.', interval '20 days', null, '{}'),
    ('93100000-7000-4000-8000-000000000002', 2, 'outbound', 'initial', 'sent', 'Demande d''informations',
     'Merci de nous transmettre la surface.', interval '20 days', null, '{}'),
    ('93100000-7000-4000-8000-000000000003', 2, 'outbound', 'followup', 'sent', 'Relance',
     'Merci de nous transmettre la surface.', interval '10 days', null, '{"ai_provider_id": " Replicate "}'),
    ('93100000-7000-4000-8000-000000000004', 3, 'outbound', 'initial', 'sent', 'Demande d''informations',
     'Merci de nous transmettre la surface.', interval '20 days', null, '{}'),
    ('93100000-7000-4000-8000-000000000005', 5, 'outbound', 'initial', 'sent', 'Demande d''informations',
     'Merci de nous transmettre la surface.', interval '20 days', null, '{}'),
    ('93100000-7000-4000-8000-000000000006', 6, 'outbound', 'initial', 'sent', 'Demande d''informations',
     'Merci de nous transmettre la surface.', interval '20 days', null, '{}'),
    ('93100000-4000-4000-8000-000000000001', 1, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'Voici les pièces.', interval '3 days', 'footer-provider-931-1',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}}'),
    ('93100000-4000-4000-8000-000000000002', 1, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'La maison fait 120 m², 5 pièces, terrain de 800 m².', interval '2 days', 'footer-provider-931-2',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "inbound_processing": {"status": "completed"}}'),
    ('93100000-4000-4000-8000-000000000003', 2, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'Voici les pièces.', interval '3 days', 'footer-provider-931-3',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}}'),
    ('93100000-4000-4000-8000-000000000004', 2, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'La maison fait 95 m².', interval '2 days', 'footer-provider-931-4',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "inbound_processing": {"status": "completed"}}'),
    ('93100000-4000-4000-8000-000000000005', 3, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'Voici les pièces.', interval '3 days', 'footer-provider-931-5',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}}'),
    ('93100000-4000-4000-8000-000000000006', 5, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'Voici les pièces.', interval '3 days', 'footer-provider-931-6',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}}'),
    ('93100000-4000-4000-8000-000000000007', 6, 'inbound', 'reply', 'received', 'Re: Demande d''informations',
     'Voici les pièces.', interval '3 days', 'footer-provider-931-7',
     '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "admin_handled_action": "record_opposition"}')
) as fixture(message_id, n, direction, kind, delivery, subject, body, age, provider_id, metadata);

-- Une pièce par cas ; le déclencheur de réception crée sa ligne d'extraction en file.
--   1 PDF refusé pour AI_PROVIDER_MISMATCH, dossier sans prestataire (remis en file)
--   2 photo refusée pour AI_PROVIDER_MISMATCH, dossier sans prestataire (remise en file)
--   3 PDF lu par l'IA, dossier sans prestataire
--   4 PDF refusé, rejeté par un administrateur       5 PDF refusé dont le fichier a disparu
--   6 PDF refusé, dossier qui enregistre Replicate    7 PDF refusé, opposition au dossier
--   8 PDF refusé, contact opposé                       9 PDF refusé, message traité comme une opposition
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256, review_status
)
select
  ('93100000-6000-4000-8000-00000000000' || fixture.asset)::uuid,
  ('93100000-3000-4000-8000-00000000000' || fixture.n)::uuid,
  ('93100000-4000-4000-8000-00000000000' || fixture.message)::uuid,
  ('93100000-1000-4000-8000-00000000000' || fixture.n)::uuid,
  '931/' || fixture.asset || '/' || fixture.name, fixture.name, fixture.mime_type, 4096, repeat(fixture.digit, 64),
  fixture.review_status
from (
  values
    (1, 1, 1, 'cahier.pdf', 'application/pdf', 'a', 'pending'),
    (2, 1, 1, 'photo.png', 'image/png', 'b', 'pending'),
    (3, 1, 1, 'lu.pdf', 'application/pdf', 'c', 'pending'),
    (4, 1, 1, 'rejete.pdf', 'application/pdf', 'd', 'rejected'),
    (5, 1, 1, 'efface.pdf', 'application/pdf', 'e', 'pending'),
    (6, 2, 3, 'replicate.pdf', 'application/pdf', 'f', 'pending'),
    (7, 3, 5, 'oppose.pdf', 'application/pdf', '1', 'pending'),
    (8, 5, 6, 'contact-oppose.pdf', 'application/pdf', '2', 'pending'),
    (9, 6, 7, 'opposition-traitee.pdf', 'application/pdf', '3', 'pending')
) as fixture(asset, n, message, name, mime_type, digit, review_status);

-- Fichiers présents dans le bucket privé, sauf celui de la pièce 5.
insert into storage.objects (bucket_id, name)
select asset.storage_bucket, asset.storage_path
  from public.information_agent_evidence_assets asset
 where asset.id::text like '93100000-6000-%' and asset.id <> '93100000-6000-4000-8000-000000000005';

update public.information_agent_evidence_extractions extraction
   set status = 'completed', attempts = 1, completed_at = now() - interval '1 day', summary = 'Lecture terminée.',
       metadata = case
         when fixture.asset = 2 then
           '{"semantic": {"status": "skipped"}, "photo_semantic": {"status": "unavailable", "error_code": "AI_PROVIDER_MISMATCH"}}'::jsonb
         when fixture.asset = 3 then '{"reading": {"complete": true}, "semantic": {"status": "completed"}}'::jsonb
         else '{"reading": {"complete": false}, "semantic": {"status": "unavailable", "error_code": "AI_PROVIDER_MISMATCH"}}'::jsonb
       end
  from generate_series(1, 9) as fixture(asset)
 where extraction.asset_id = ('93100000-6000-4000-8000-00000000000' || fixture.asset)::uuid;

-- Faits du corps à juger par l'arbitre : 1 à 3 du dossier sans prestataire, 4 du dossier qui enregistre Replicate.
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
) values
  ('93100000-5000-4000-8000-000000000001', '93100000-3000-4000-8000-000000000001',
   '93100000-4000-4000-8000-000000000002', '93100000-1000-4000-8000-000000000001', 'surface_m2',
   '{"value": 120}'::jsonb, '120 m²', 'La maison fait 120 m²', 0.9, 'pending'),
  ('93100000-5000-4000-8000-000000000002', '93100000-3000-4000-8000-000000000001',
   '93100000-4000-4000-8000-000000000002', '93100000-1000-4000-8000-000000000001', 'rooms_count',
   '{"value": 5}'::jsonb, '5 pièces', '5 pièces', 0.9, 'pending'),
  ('93100000-5000-4000-8000-000000000003', '93100000-3000-4000-8000-000000000001',
   '93100000-4000-4000-8000-000000000002', '93100000-1000-4000-8000-000000000001', 'land_surface_m2',
   '{"value": 800}'::jsonb, '800 m²', 'terrain de 800 m²', 0.9, 'pending'),
  ('93100000-5000-4000-8000-000000000004', '93100000-3000-4000-8000-000000000002',
   '93100000-4000-4000-8000-000000000004', '93100000-1000-4000-8000-000000000002', 'surface_m2',
   '{"value": 95}'::jsonb, '95 m²', 'La maison fait 95 m²', 0.9, 'pending');

create temporary table pgtap_931_before on commit drop as
select asset_id, status, attempts, completed_at, metadata, updated_at
  from public.information_agent_evidence_extractions
 where asset_id::text like '93100000-6000-%';

-- Droits et lecture du pied ------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('service_role', 'app_private.information_agent_footer_ai_provider(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.information_agent_footer_ai_provider(uuid)', 'execute')
  and not has_function_privilege('anon', 'app_private.information_agent_footer_ai_provider(uuid)', 'execute')
  and not has_function_privilege(
    'service_role', 'app_private.requeue_evidence_extractions_for_unrecorded_footer()', 'execute'
  )
  and not has_function_privilege(
    'authenticated', 'app_private.requeue_evidence_extractions_for_unrecorded_footer()', 'execute'
  )
  and not has_function_privilege('anon', 'app_private.requeue_evidence_extractions_for_unrecorded_footer()', 'execute'),
  'the footer reading and the requeue are executable by no API role'
);

-- Mêmes cas que test_the_footer_provider_is_read_like_the_database_reads_it (Python).
create temporary table footer_931 (label text, provider text) on commit drop;
insert into footer_931 values
  ('last message, " Replicate "',
   app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000002')),
  ('no key', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000001')),
  ('no message', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000004'));
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, sent_at, metadata
) values (
  '93100000-7000-4000-8000-000000000007', '93100000-2000-4000-8000-000000000004',
  '93100000-3000-4000-8000-000000000004', '93100000-0000-4000-8000-0000000000a1', 'outbound', 'initial', 'sent',
  'Demande d''informations', 'Merci de nous transmettre la surface.', now() - interval '20 days',
  '{"ai_provider_id": ""}'::jsonb
);
insert into footer_931
select 'empty', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000004');
update public.information_agent_messages set metadata = '{"ai_provider_id": "  "}'::jsonb
 where id = '93100000-7000-4000-8000-000000000007';
insert into footer_931
select 'spaces', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000004');
update public.information_agent_messages set metadata = '{"ai_provider_id": "\t\n"}'::jsonb
 where id = '93100000-7000-4000-8000-000000000007';
insert into footer_931
select 'tab and newline', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000004');
update public.information_agent_messages set metadata = '{"ai_provider_id": 42}'::jsonb
 where id = '93100000-7000-4000-8000-000000000007';
insert into footer_931
select 'not a text', app_private.information_agent_footer_ai_provider('93100000-3000-4000-8000-000000000004');

select is(
  (select array_agg(label || ' = ' || coalesce(provider, 'null') order by label collate "C") from footer_931),
  array[
    'empty = null', 'last message, " Replicate " = replicate', 'no key = null', 'no message = null',
    'not a text = null', 'spaces = null', 'tab and newline = null'
  ],
  'the footer provider is the trimmed, lower-cased text of the last outbound message, null when none is recorded'
);

-- Arbitre : faits à juger -------------------------------------------------------------------------------------------
select set_config(
  'request.jwt.claims', '{"sub":"93100000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true
);
select is(
  (select mode from public.set_information_agent_auto_publication_mode('simulation')),
  'simulation',
  'an administrator switches to simulation'
);
select set_config('request.jwt.claims', '', true);

select is(
  (select array_agg(right(fact_id::text, 1) order by fact_id)
   from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)),
  array['1', '2', '3', '4'],
  'without any verdict, the four body facts are judged'
);

-- Verdicts passés : 3 refus de prestataire (faits 1 et 4), 3 erreurs du fournisseur (fait 2), un refus de prestataire
-- il y a dix minutes (fait 3).
insert into public.information_agent_auto_publication_arbitrations (
  recorded_at, fact_id, case_id, message_id, sale_id, fact_key, value, status, publish, model, prompt_version,
  error_code
)
select
  now() - fixture.age, fact.id, fact.case_id, fact.message_id, fact.sale_id, fact.fact_key,
  (fact.proposed_value ->> 'value')::numeric, 'unavailable', false, 'claude-haiku-5-5', 'auto_publication_arbiter_v2',
  fixture.error_code
from (
  values
    ('93100000-5000-4000-8000-000000000001', 'AI_PROVIDER_MISMATCH', interval '5 hours'),
    ('93100000-5000-4000-8000-000000000001', 'AI_PROVIDER_MISMATCH', interval '4 hours'),
    ('93100000-5000-4000-8000-000000000001', 'AI_PROVIDER_MISMATCH', interval '3 hours'),
    ('93100000-5000-4000-8000-000000000002', 'ARBITER_PROVIDER_ERROR', interval '5 hours'),
    ('93100000-5000-4000-8000-000000000002', 'ARBITER_PROVIDER_ERROR', interval '4 hours'),
    ('93100000-5000-4000-8000-000000000002', 'ARBITER_PROVIDER_ERROR', interval '3 hours'),
    ('93100000-5000-4000-8000-000000000003', 'AI_PROVIDER_MISMATCH', interval '10 minutes'),
    ('93100000-5000-4000-8000-000000000004', 'AI_PROVIDER_MISMATCH', interval '5 hours'),
    ('93100000-5000-4000-8000-000000000004', 'AI_PROVIDER_MISMATCH', interval '4 hours'),
    ('93100000-5000-4000-8000-000000000004', 'AI_PROVIDER_MISMATCH', interval '3 hours')
) as fixture(fact_id, error_code, age)
join public.information_agent_fact_candidates fact on fact.id = fixture.fact_id::uuid;

select is(
  (select array_agg(right(fact_id::text, 1) order by fact_id)
   from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)),
  array['1'],
  'a fact refused three times for the provider of a footer that records none is judged again; three other failures, '
    || 'a refusal within the hour or a footer that records another provider still hold it back'
);

-- Pièces : remise en file -------------------------------------------------------------------------------------------
select is(
  app_private.requeue_evidence_extractions_for_unrecorded_footer(),
  2,
  'the text and the photo refused for the provider of a footer that records none are put back in the queue'
);

select ok(
  (
    select bool_and(
             status = 'queued' and attempts = 0 and error_code is null and error_message is null
             and completed_at is null and locked_at is null and available_at <= statement_timestamp()
           )
      from public.information_agent_evidence_extractions
     where asset_id in ('93100000-6000-4000-8000-000000000001', '93100000-6000-4000-8000-000000000002')
  ),
  'they are queued again with no attempt spent, no error and no completion'
);

select is(
  (
    select count(*)::integer
      from public.claim_information_agent_evidence_extractions(10) claimed
     where claimed.asset_id = '93100000-6000-4000-8000-000000000001'
  ),
  1,
  'the worker claim takes the refused PDF'
);

select ok(
  (
    select (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
           is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
      from public.information_agent_evidence_extractions extraction
      join pgtap_931_before before using (asset_id)
     where extraction.asset_id = '93100000-6000-4000-8000-000000000003'
  ),
  'a piece already read by the model is untouched'
);

select ok(
  (
    select bool_and(
             (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
               is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
           )
      from public.information_agent_evidence_extractions extraction
      join pgtap_931_before before using (asset_id)
     where extraction.asset_id in ('93100000-6000-4000-8000-000000000004', '93100000-6000-4000-8000-000000000005')
  ),
  'a rejected piece and a piece whose file is gone are untouched'
);

select ok(
  (
    select (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
           is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
      from public.information_agent_evidence_extractions extraction
      join pgtap_931_before before using (asset_id)
     where extraction.asset_id = '93100000-6000-4000-8000-000000000006'
  ),
  'a piece of a case whose last message records another provider stays refused'
);

select ok(
  (
    select count(*) = 3 and bool_and(
             (extraction.status, extraction.attempts, extraction.completed_at, extraction.metadata)
               is not distinct from (before.status, before.attempts, before.completed_at, before.metadata)
           )
      from public.information_agent_evidence_extractions extraction
      join pgtap_931_before before using (asset_id)
     where extraction.asset_id in (
       '93100000-6000-4000-8000-000000000007', '93100000-6000-4000-8000-000000000008',
       '93100000-6000-4000-8000-000000000009'
     )
  ),
  'a piece of an opposed case, of an opposed contact or of a case handled as an opposition is untouched'
);

-- Relecture par le nouveau worker : les deux pièces sont de nouveau terminées, lues cette fois (sans le code). Le
-- statut « completed » ne les écarte plus : seule l'absence du code le fait.
update public.information_agent_evidence_extractions
   set status = 'completed', attempts = 1, locked_at = null, completed_at = now(),
       metadata = '{"reading": {"complete": true}, "semantic": {"status": "completed"}, "photo_semantic": {"status": "completed"}}'::jsonb
 where asset_id in ('93100000-6000-4000-8000-000000000001', '93100000-6000-4000-8000-000000000002');

select is(
  app_private.requeue_evidence_extractions_for_unrecorded_footer(),
  0,
  'a second run puts nothing back in the queue once the pieces have been read'
);

select * from finish();

rollback;
