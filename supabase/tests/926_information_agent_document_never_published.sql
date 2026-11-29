-- 20261212100100 : une pièce transmise à l'agent d'information n'est jamais diffusée (politique 2026-11-29.1).
--   * l'acceptation d'une pièce par un administrateur réussit, sans écrire de ligne dans auction_documents ;
--   * la pièce n'apparaît ni dans v_auction_sales_app (offre Analyse) ni dans v_auction_sales_unlocked (vente
--     débloquée), ni dans leur nombre de pièces, alors qu'une pièce de l'annonce y apparaît ;
--   * la mention sans fichier (get_sale_lawyer_pieces, 20261212100000) reste la seule trace visible ;
--   * la migration refuse de s'appliquer si une ligne écrite par l'agent existe déjà (elle resterait servie).
begin;

set local timezone = 'UTC';

-- L'offre de lancement (active par défaut, 20261028120000) donne l'accès Analyse à tout compte connecté : ce test
-- vérifie aussi un compte gratuit, il la coupe (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(11);

-- Jeu d'essai ----------------------------------------------------------------------------------------------------
-- Comptes : l'administrateur qui accepte la pièce, un compte gratuit qui débloquera la vente, un compte Analyse.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select
  fixture.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', fixture.email, '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from (
  values
    ('92600000-0000-4000-8000-0000000000a1', 'pieces-admin-926@example.test'),
    ('92600000-0000-4000-8000-000000000001', 'pieces-free-926@example.test'),
    ('92600000-0000-4000-8000-000000000002', 'pieces-analysis-926@example.test')
) as fixture(id, email);
insert into public.user_profiles (user_id, email, user_role) values
  ('92600000-0000-4000-8000-0000000000a1', 'pieces-admin-926@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values
  ('92600000-0000-4000-8000-000000000001', 'decouverte', 'active', null),
  ('92600000-0000-4000-8000-000000000002', 'analyse', 'active', now() + interval '30 days');

-- La vente, avec une pièce de l'annonce (témoin : les vues servent bien les pièces de la vente).
insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, latitude, longitude, city, property_type,
  starting_price_eur, raw_payload, sale_procedure, sale_venue_type
) values (
  '92600000-1000-4000-8000-000000000001', 'licitor', 'https://example.test/926/sale', 'Appartement 926',
  'upcoming', current_timestamp + interval '20 days', 48.85, 2.35, 'Alphaville', 'apartment', 90000,
  '{}'::jsonb, '{}'::jsonb, 'tribunal'
);
insert into public.auction_documents (source_url, document_url, label, document_type)
values (
  'https://example.test/926/sale', 'https://example.test/926/ccv-annonce.pdf', 'Cahier des conditions',
  'cahier_conditions_vente'
);

-- Le dossier de l'avocat poursuivant, sa réponse authentifiée et la pièce jointe (le nom du fichier nomme la
-- personne saisie).
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
) values (
  '92600000-3000-4000-8000-000000000001', '92600000-1000-4000-8000-000000000001',
  '92600000-0000-4000-8000-0000000000a1', 'replied', 'source_lawyer', 'me-martin-926@example.test',
  'me-martin-926@example.test', 'Demande d''informations 926', 'Merci de nous transmettre le cahier.',
  array['surface'], array['surface'], now() - interval '3 days', now() - interval '2 days'
);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
) values (
  '92600000-2000-4000-8000-000000000001', '92600000-0000-4000-8000-0000000000a1',
  '92600000-1000-4000-8000-000000000001', '92600000-3000-4000-8000-000000000001', 'sent',
  'me-martin-926@example.test', 'Demande d''informations 926', 'Merci de nous transmettre le cahier.',
  array['surface'], array['surface'], '926-pgtap'
);
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
) values (
  '92600000-4000-4000-8000-000000000001', '92600000-2000-4000-8000-000000000001',
  '92600000-3000-4000-8000-000000000001', '92600000-0000-4000-8000-0000000000a1',
  'inbound', 'reply', 'received', 'Re: Demande d''informations 926', 'Veuillez trouver le cahier ci-joint.',
  '2026-11-12 09:30:00+01', 'provider-926',
  '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'::jsonb
);
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256,
  rights_status, metadata
) values (
  '92600000-6000-4000-8000-000000000001', '92600000-3000-4000-8000-000000000001',
  '92600000-4000-4000-8000-000000000001', '92600000-1000-4000-8000-000000000001',
  '92600000-3000-4000-8000-000000000001/92600000-4000-4000-8000-000000000001/att-1/ccv.pdf',
  'CCV_saisie_Durand.pdf', 'application/pdf', 4096, repeat('c', 64), 'authorized',
  jsonb_build_object('redaction_verified_at', now(), 'redaction_verified_by', '92600000-0000-4000-8000-0000000000a1')
);
update public.information_agent_evidence_extractions
set status = 'completed', completed_at = now(), document_kind = 'cahier_conditions_vente', page_count = 30
where asset_id = '92600000-6000-4000-8000-000000000001';
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, evidence_asset_id
) values (
  '92600000-5000-4000-8000-000000000001', '92600000-3000-4000-8000-000000000001',
  '92600000-4000-4000-8000-000000000001', '92600000-1000-4000-8000-000000000001', 'document',
  jsonb_build_object(
    'value', '92600000-6000-4000-8000-000000000001',
    'public_url', 'https://abcdef.supabase.co/storage/v1/object/public/information-agent-approved/92600000-1000-4000-8000-000000000001/92600000-6000-4000-8000-000000000001/piece-jointe.pdf',
    'public_path', '92600000-1000-4000-8000-000000000001/92600000-6000-4000-8000-000000000001/piece-jointe.pdf'
  ),
  'CCV_saisie_Durand.pdf', 0.9, '92600000-6000-4000-8000-000000000001'
);

-- L'acceptation ----------------------------------------------------------------------------------------------------
select is(
  public.review_information_agent_fact_candidate_with_path(
    '92600000-0000-4000-8000-0000000000a1', '92600000-5000-4000-8000-000000000001', 'accepted', null,
    '92600000-1000-4000-8000-000000000001/92600000-6000-4000-8000-000000000001/piece-jointe.pdf')->>'status',
  'accepted',
  'an administrator accepts the piece'
);
select is(
  (select count(*)::integer from public.auction_documents
    where source_url = 'https://example.test/926/sale'
      and (raw_payload ->> 'source' = 'information_agent'
        or document_url like '%/information-agent-approved/%')),
  0,
  'the accepted piece is not written to auction_documents'
);

-- Compte Analyse : la vue de l'offre sert la pièce de l'annonce, jamais la pièce transmise.
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = '92600000-0000-4000-8000-000000000002';
select is(
  (select jsonb_agg(document ->> 'url')
     from public.v_auction_sales_app sale
     cross join lateral jsonb_array_elements(sale.documents_rich) document
    where sale.id = '92600000-1000-4000-8000-000000000001'),
  '["https://example.test/926/ccv-annonce.pdf"]'::jsonb,
  'v_auction_sales_app serves the piece of the listing and never the transmitted piece'
);
select ok(
  (select to_jsonb(sale)::text !~* 'information-agent-approved|durand|piece-jointe'
     from public.v_auction_sales_app sale where sale.id = '92600000-1000-4000-8000-000000000001'),
  'the whole Analyse row carries neither the address nor the file name of the transmitted piece'
);
select results_eq(
  $$select document_type, page_count
      from public.get_sale_lawyer_pieces('92600000-1000-4000-8000-000000000001')$$,
  $$values ('cahier_conditions_vente'::text, 30)$$,
  'the mention without the file is the only visible trace of the piece'
);
reset role;

-- Compte gratuit qui a débloqué la vente : la vue des ventes débloquées non plus.
insert into public.user_sale_unlocks (user_id, sale_id)
values ('92600000-0000-4000-8000-000000000001', '92600000-1000-4000-8000-000000000001');
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = '92600000-0000-4000-8000-000000000001';
select is(
  (select jsonb_agg(document ->> 'url')
     from public.v_auction_sales_unlocked sale
     cross join lateral jsonb_array_elements(sale.documents_rich) document
    where sale.id = '92600000-1000-4000-8000-000000000001'),
  '["https://example.test/926/ccv-annonce.pdf"]'::jsonb,
  'v_auction_sales_unlocked serves the piece of the listing and never the transmitted piece'
);
select is(
  (select document_count from public.v_auction_sales_unlocked
    where id = '92600000-1000-4000-8000-000000000001'),
  1,
  'the transmitted piece is not counted among the pieces of the sale'
);
select ok(
  (select to_jsonb(sale)::text !~* 'information-agent-approved|durand|piece-jointe'
     from public.v_auction_sales_unlocked sale where sale.id = '92600000-1000-4000-8000-000000000001'),
  'the whole unlocked row carries neither the address nor the file name of the transmitted piece'
);
reset role;

-- Précondition de la migration : une ligne écrite par l'agent avant elle resterait servie ; la migration la refuse.
select lives_ok(
  $$select app_private.assert_no_information_agent_auction_documents()$$,
  'without a document written by the information agent, the precondition of the migration holds'
);
insert into public.auction_documents (source_url, document_url, label, document_type, raw_payload)
values (
  'https://example.test/926/sale',
  'https://abcdef.supabase.co/storage/v1/object/public/information-agent-approved/926/ancienne.pdf',
  'Pièce transmise par l''avocat poursuivant le 01/11/2026', 'cahier_conditions_vente',
  '{"source": "information_agent"}'::jsonb
);
select throws_ok(
  $$select app_private.assert_no_information_agent_auction_documents()$$,
  '55000',
  '1 auction_documents row(s) written by the information agent would stay served: remove them before this migration.',
  'a legacy document written by the information agent makes the migration fail'
);
select ok(
  not exists (
    select 1
    from unnest(array['public', 'anon', 'authenticated', 'service_role']) api_role(name)
    where has_function_privilege(
      api_role.name, 'app_private.assert_no_information_agent_auction_documents()', 'EXECUTE')
  ),
  'no API role executes the precondition'
);

select * from finish();
rollback;
