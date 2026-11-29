-- 20261212100000 : pièces transmises par l'avocat poursuivant, mentionnées sans fichier sur la fiche des abonnés.
--   * deux fonctions publiques SECURITY INVOKER (lecture SECURITY DEFINER à search_path vide dans app_private),
--     exécutables par authenticated, jamais par anon ni public ;
--   * get_sale_lawyer_pieces rend le type de la pièce (liste fermée), le jour de réception (heure de Paris) et le
--     nombre de pages, et rien d'autre : ni nom de fichier, ni chemin, ni adresse, ni nom ;
--   * seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée) : un compte
--     gratuit qui n'a pas débloqué la vente ne reçoit rien ;
--   * une pièce n'est rendue que si l'expéditeur est authentifié (adresse contactée, DKIM et DMARC « pass »), si le
--     dossier visait l'avocat poursuivant, sans opposition, analyse terminée, ni procès-verbal descriptif ni bail,
--     ni photo, ni pièce rejetée ; la même pièce reçue deux fois ne compte qu'une fois ;
--   * get_sale_lawyer_fact_pages rend, pour une valeur que la mention de l'avocat attribue encore à l'avocat, la
--     pièce et la page gardées par le noyau de publication ; rien pour une valeur du corps du message ou sans page.
begin;

set local timezone = 'UTC';

-- L'offre de lancement (active par défaut, 20261028120000) donne l'accès Analyse à tout compte connecté : ce test
-- vérifie les règles d'un compte gratuit, il la coupe (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(23);

-- Le contrat ---------------------------------------------------------------------------------------------------
select is(
  pg_get_function_result('public.get_sale_lawyer_pieces(uuid)'::regprocedure),
  'TABLE(document_type text, received_on date, page_count integer)',
  'the pieces answer is limited to the type of the piece, its day of reception and its page count'
);
select is(
  pg_get_function_result('public.get_sale_lawyer_fact_pages(uuid)'::regprocedure),
  'TABLE(fact_key text, document_type text, page_number integer)',
  'the pages answer is limited to the displayed column, the type of the piece and its page'
);
select ok(
  not exists (
    select 1
    from unnest(array['app_private.get_sale_lawyer_pieces(uuid)', 'app_private.get_sale_lawyer_fact_pages(uuid)'])
      routine(signature)
    join pg_proc on pg_proc.oid = routine.signature::regprocedure
    where not (pg_proc.prosecdef and pg_proc.proconfig @> array['search_path=""']::text[])
  )
  and not exists (
    select 1
    from unnest(array['public.get_sale_lawyer_pieces(uuid)', 'public.get_sale_lawyer_fact_pages(uuid)'])
      routine(signature)
    join pg_proc on pg_proc.oid = routine.signature::regprocedure
    where pg_proc.prosecdef or not pg_proc.proconfig @> array['search_path=""']::text[]
  ),
  'the reads are security definer with an empty search_path, the wrappers security invoker'
);
select ok(
  not exists (
    select 1
    from unnest(array['public', 'anon']) api_role(name)
    cross join unnest(array[
      'public.get_sale_lawyer_pieces(uuid)', 'public.get_sale_lawyer_fact_pages(uuid)',
      'app_private.get_sale_lawyer_pieces(uuid)', 'app_private.get_sale_lawyer_fact_pages(uuid)']) routine(signature)
    where has_function_privilege(api_role.name, routine.signature, 'EXECUTE')
  )
  and has_function_privilege('authenticated', 'public.get_sale_lawyer_pieces(uuid)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.get_sale_lawyer_fact_pages(uuid)', 'EXECUTE'),
  'an account can call both functions, a visitor and public cannot'
);

select ok(
  not exists (
    select 1
    from unnest(array['public', 'anon', 'authenticated', 'service_role']) api_role(name)
    where has_function_privilege(api_role.name, 'app_private.sale_lawyer_piece_type(text)', 'EXECUTE')
  ),
  'no API role executes the closed list of piece types'
);
select results_eq(
  $$select app_private.sale_lawyer_piece_type(kind)
      from unnest(array['cahier_conditions_vente', 'pv_huissier', 'bail', 'pdf', 'other', 'pv_dupont', null])
        with ordinality as kinds(kind, ord)
      order by ord$$,
  $$values ('cahier_conditions_vente'), (null::text), (null::text), (null::text), (null::text), (null::text),
           (null::text)$$,
  'a type of the closed list is kept; a descriptive report, a lease, a generic or unknown type is null'
);

-- Jeu d'essai ----------------------------------------------------------------------------------------------------
-- Vente 1 au catalogue public ; vente 2 mise à l'écart par un opérateur (hors du catalogue public).
insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur,
  raw_payload, sale_procedure, sale_venue_type, app_surface_m2, surface_m2, land_surface_m2, rooms_count
)
select
  fixture.id::uuid, 'licitor', fixture.source_url, 'upcoming', current_timestamp + interval '20 days',
  'Alphaville', 'apartment', 90000, fixture.raw_payload, '{}'::jsonb, 'tribunal', 54, 54, 300, 3
from (
  values
    ('92500000-1000-4000-8000-000000000001', 'https://example.test/925/01', '{}'::jsonb),
    ('92500000-1000-4000-8000-000000000002', 'https://example.test/925/02',
      '{"publication_quarantine": "operator_hold"}'::jsonb)
) as fixture(id, source_url, raw_payload);

-- Comptes : l'administrateur auteur des dossiers, deux comptes gratuits (Découverte, l'un débloquera la vente), un
-- compte Analyse.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select
  fixture.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', fixture.email, '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
from (
  values
    ('92500000-0000-4000-8000-0000000000a1', 'pieces-admin-925@example.test'),
    ('92500000-0000-4000-8000-000000000001', 'pieces-free-925@example.test'),
    ('92500000-0000-4000-8000-000000000002', 'pieces-analysis-925@example.test'),
    ('92500000-0000-4000-8000-000000000003', 'pieces-free-locked-925@example.test')
) as fixture(id, email);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values
  ('92500000-0000-4000-8000-000000000001', 'decouverte', 'active', null),
  ('92500000-0000-4000-8000-000000000002', 'analyse', 'active', now() + interval '30 days'),
  ('92500000-0000-4000-8000-000000000003', 'decouverte', 'active', null);

-- Dossiers : 1 et 3 adressés à l'avocat poursuivant (ventes 1 et 2), 2 à un autre contact de la vente 1.
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
)
select
  fixture.id::uuid, fixture.sale_id::uuid, '92500000-0000-4000-8000-0000000000a1', 'replied', fixture.kind,
  fixture.email, fixture.email, 'Demande d''informations 925', 'Merci de nous transmettre le cahier.',
  array['surface'], array['surface'], now() - interval '3 days', now() - interval '2 days'
from (
  values
    ('92500000-3000-4000-8000-000000000001', '92500000-1000-4000-8000-000000000001', 'source_lawyer',
      'me-martin-925@example.test'),
    ('92500000-3000-4000-8000-000000000002', '92500000-1000-4000-8000-000000000001', 'source_contact',
      'agence-925@example.test'),
    ('92500000-3000-4000-8000-000000000003', '92500000-1000-4000-8000-000000000002', 'source_lawyer',
      'me-martin-925@example.test')
) as fixture(id, sale_id, kind, email);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
)
select
  fixture.id::uuid, '92500000-0000-4000-8000-0000000000a1', case_row.sale_id, case_row.id, 'sent',
  case_row.recipient_email, case_row.subject, case_row.body_text, case_row.question_keys,
  case_row.missing_information, '925-pgtap'
from (
  values
    ('92500000-2000-4000-8000-000000000001', '92500000-3000-4000-8000-000000000001'),
    ('92500000-2000-4000-8000-000000000002', '92500000-3000-4000-8000-000000000002'),
    ('92500000-2000-4000-8000-000000000003', '92500000-3000-4000-8000-000000000003')
) as fixture(id, case_id)
join public.information_agent_cases case_row on case_row.id = fixture.case_id::uuid;

-- Messages : 1 authentifié (reçu le 12/11 à 23 h 30 UTC, soit le 13/11 à Paris), 2 sans DKIM, 3 d'une autre
-- adresse que celle contactée, 4 authentifié et reçu plus tard (même pièce renvoyée), 5 authentifié mais adressé à un
-- autre contact, 6 authentifié pour la vente hors catalogue.
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text,
  received_at, provider_message_id, metadata
)
select
  fixture.id::uuid, mission.id, mission.case_id, '92500000-0000-4000-8000-0000000000a1', 'inbound', 'reply',
  'received', 'Re: Demande d''informations 925', 'Veuillez trouver le cahier ci-joint.',
  fixture.received_at::timestamptz, 'provider-925-' || fixture.id, fixture.metadata::jsonb
from (
  values
    ('92500000-4000-4000-8000-000000000001', '92500000-2000-4000-8000-000000000001', '2026-11-12 23:30:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('92500000-4000-4000-8000-000000000002', '92500000-2000-4000-8000-000000000001', '2026-11-14 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "fail", "dmarc": "pass"}}'),
    ('92500000-4000-4000-8000-000000000003', '92500000-2000-4000-8000-000000000001', '2026-11-15 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": false, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('92500000-4000-4000-8000-000000000004', '92500000-2000-4000-8000-000000000001', '2026-11-20 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('92500000-4000-4000-8000-000000000005', '92500000-2000-4000-8000-000000000002', '2026-11-16 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('92500000-4000-4000-8000-000000000006', '92500000-2000-4000-8000-000000000003', '2026-11-16 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}')
) as fixture(id, mission_id, received_at, metadata)
join public.information_agent_missions mission on mission.id = fixture.mission_id::uuid;

-- Pièces : le nom du fichier nomme la personne saisie (« Durand ») ; il ne doit jamais sortir.
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_path, original_filename, mime_type, size_bytes, sha256,
  rights_status, review_status
)
select
  fixture.id::uuid, message.case_id, message.id, case_row.sale_id,
  message.case_id || '/' || message.id || '/' || fixture.filename, fixture.filename, fixture.mime_type, 4096,
  repeat(fixture.digest, 64), 'authorized', fixture.review_status
from (
  values
    -- Message 1 : le cahier (rendu), sa copie renvoyée au message 4 (comptée une fois), une pièce générique
    -- (rendue, type nul), un procès-verbal descriptif, un bail, une pièce en cours d'analyse, une photo, une pièce
    -- rejetée.
    ('92500000-6000-4000-8000-000000000001', '92500000-4000-4000-8000-000000000001', 'CCV_saisie_Durand.pdf',
      'application/pdf', '1', 'pending'),
    ('92500000-6000-4000-8000-000000000002', '92500000-4000-4000-8000-000000000004', 'CCV_saisie_Durand.pdf',
      'application/pdf', '1', 'pending'),
    ('92500000-6000-4000-8000-000000000003', '92500000-4000-4000-8000-000000000001', 'Annexe_Durand.pdf',
      'application/pdf', '2', 'pending'),
    ('92500000-6000-4000-8000-000000000004', '92500000-4000-4000-8000-000000000001', 'PV_descriptif_Durand.pdf',
      'application/pdf', '3', 'pending'),
    ('92500000-6000-4000-8000-000000000005', '92500000-4000-4000-8000-000000000001', 'Bail_Durand.pdf',
      'application/pdf', '4', 'pending'),
    ('92500000-6000-4000-8000-000000000006', '92500000-4000-4000-8000-000000000001', 'Diagnostics_Durand.pdf',
      'application/pdf', '5', 'pending'),
    ('92500000-6000-4000-8000-000000000007', '92500000-4000-4000-8000-000000000001', 'Facade_Durand.jpg',
      'image/jpeg', '6', 'pending'),
    ('92500000-6000-4000-8000-000000000008', '92500000-4000-4000-8000-000000000001', 'Titre_Durand.pdf',
      'application/pdf', '7', 'rejected'),
    -- Messages 2 (sans DKIM), 3 (autre adresse), 5 (autre contact), 6 (vente hors catalogue) : jamais rendues.
    ('92500000-6000-4000-8000-000000000009', '92500000-4000-4000-8000-000000000002', 'CCV_bis_Durand.pdf',
      'application/pdf', '8', 'pending'),
    ('92500000-6000-4000-8000-000000000010', '92500000-4000-4000-8000-000000000003', 'CCV_ter_Durand.pdf',
      'application/pdf', '9', 'pending'),
    ('92500000-6000-4000-8000-000000000011', '92500000-4000-4000-8000-000000000005', 'CCV_agence_Durand.pdf',
      'application/pdf', 'a', 'pending'),
    ('92500000-6000-4000-8000-000000000012', '92500000-4000-4000-8000-000000000006', 'CCV_autre_Durand.pdf',
      'application/pdf', 'b', 'pending')
) as fixture(id, message_id, filename, mime_type, digest, review_status)
join public.information_agent_messages message on message.id = fixture.message_id::uuid
join public.information_agent_cases case_row on case_row.id = message.case_id;

update public.information_agent_evidence_extractions extraction
set status = fixture.status, completed_at = now(), document_kind = fixture.kind, page_count = fixture.pages
from (
  values
    ('92500000-6000-4000-8000-000000000001', 'completed', 'cahier_conditions_vente', 48),
    ('92500000-6000-4000-8000-000000000002', 'completed', 'cahier_conditions_vente', 48),
    ('92500000-6000-4000-8000-000000000003', 'completed', 'other', null),
    ('92500000-6000-4000-8000-000000000004', 'completed', 'pv_huissier', 12),
    ('92500000-6000-4000-8000-000000000005', 'completed', 'bail', 6),
    ('92500000-6000-4000-8000-000000000006', 'processing', 'diagnostics_techniques', null),
    ('92500000-6000-4000-8000-000000000007', 'completed', null, 1),
    ('92500000-6000-4000-8000-000000000008', 'completed', 'titre_propriete', 9),
    ('92500000-6000-4000-8000-000000000009', 'completed', 'cahier_conditions_vente', 40),
    ('92500000-6000-4000-8000-000000000010', 'completed', 'cahier_conditions_vente', 40),
    ('92500000-6000-4000-8000-000000000011', 'completed', 'cahier_conditions_vente', 40),
    ('92500000-6000-4000-8000-000000000012', 'completed', 'cahier_conditions_vente', 40)
) as fixture(asset_id, status, kind, pages)
where extraction.asset_id = fixture.asset_id::uuid;

-- Faits créés par le webhook : « photo » pour une image, « document » pour le reste.
insert into public.information_agent_fact_candidates (
  case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, evidence_asset_id, status
)
select
  asset.case_id, asset.message_id, asset.sale_id,
  case when asset.mime_type like 'image/%' then 'photo' else 'document' end,
  jsonb_build_object('value', asset.id, 'storage_path', asset.storage_path), asset.original_filename, 1, asset.id,
  'pending'
from public.information_agent_evidence_assets asset
where asset.id::text like '92500000-6000-%';

-- Le comportement des pièces -------------------------------------------------------------------------------------
create function pg_temp.sign_in(p_user uuid) returns void
language sql as $function$
  select set_config(
    'request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$function$;

-- Visiteur sans compte : refusé.
set local role anon;
select throws_ok(
  $$select * from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')$$,
  '42501',
  null,
  'a visitor cannot read the pieces'
);
reset role;

-- Compte gratuit qui n'a pas débloqué la vente : rien.
select pg_temp.sign_in('92500000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  0,
  'a free account that did not unlock the sale gets no piece'
);
reset role;

-- Compte Analyse : le cahier (une fois, au jour de Paris de sa première réception) et la pièce générique.
select pg_temp.sign_in('92500000-0000-4000-8000-000000000002');
set local role authenticated;
select results_eq(
  $$select document_type, received_on, page_count
      from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')$$,
  $$values ('cahier_conditions_vente', '2026-11-13'::date, 48), (null::text, '2026-11-13'::date, null::integer)$$,
  'an Analyse account gets the cahier once, at the Paris day of its first reception, and the generic piece without a type; never a descriptive report, a lease, a piece still analysed, a photo, a rejected piece, an unauthenticated or mismatched sender, nor a reply of another contact'
);
select ok(
  not exists (
    select 1
    from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001') piece
    where row_to_json(piece)::text ~* 'durand|example\.test|\.pdf|92500000|martin'
  ),
  'the answer carries neither a file name, nor a path, nor an address, nor a name'
);
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000002')),
  0,
  'a sale outside the public catalogue gives nothing'
);
reset role;

-- Compte gratuit qui a débloqué la vente : les mêmes pièces.
insert into public.user_sale_unlocks (user_id, sale_id)
values ('92500000-0000-4000-8000-000000000001', '92500000-1000-4000-8000-000000000001');
select pg_temp.sign_in('92500000-0000-4000-8000-000000000001');
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  2,
  'a free account that unlocked the sale gets the pieces, as the unlocked view serves the pieces'
);
reset role;

-- Opposition : au dossier, ou message du dossier traité comme une opposition ou un mauvais destinataire.
select pg_temp.sign_in('92500000-0000-4000-8000-000000000002');
update public.information_agent_cases
   set metadata = metadata || '{"last_inbound_contact_opposed": true}'::jsonb
 where id = '92500000-3000-4000-8000-000000000001';
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  0,
  'an opposition recorded on the case removes the mention'
);
reset role;
update public.information_agent_cases
   set metadata = metadata - 'last_inbound_contact_opposed'
 where id = '92500000-3000-4000-8000-000000000001';

update public.information_agent_messages
   set metadata = metadata || '{"admin_handled_action": "record_opposition"}'::jsonb
 where id = '92500000-4000-4000-8000-000000000003';
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  0,
  'a message of the case handled as an opposition removes the mention'
);
reset role;
update public.information_agent_messages
   set metadata = metadata || '{"admin_handled_action": "wrong_recipient"}'::jsonb
 where id = '92500000-4000-4000-8000-000000000003';
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  0,
  'a message of the case handled as sent to the wrong recipient removes the mention'
);
reset role;
update public.information_agent_messages
   set metadata = metadata - 'admin_handled_action'
 where id = '92500000-4000-4000-8000-000000000003';

-- Une pièce rejetée après coup par un administrateur disparaît.
update public.information_agent_evidence_assets
   set review_status = 'rejected'
 where id in ('92500000-6000-4000-8000-000000000001', '92500000-6000-4000-8000-000000000002');
set local role authenticated;
select results_eq(
  $$select document_type from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')$$,
  $$values (null::text)$$,
  'a piece rejected by an administrator loses its mention'
);
reset role;
update public.information_agent_evidence_assets
   set review_status = 'pending'
 where id in ('92500000-6000-4000-8000-000000000001', '92500000-6000-4000-8000-000000000002');

-- Contact opposé (en dernier : une opposition ne se lève pas).
insert into public.information_agent_contacts (email, opposition_status)
values ('me-martin-925@example.test', 'opposed')
on conflict on constraint information_agent_contacts_identity_unique
do update set opposition_status = 'opposed';
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_pieces('92500000-1000-4000-8000-000000000001')),
  0,
  'an opposed contact removes the mention'
);
reset role;

-- Les pages des valeurs transmises dans une pièce ----------------------------------------------------------------
-- La mention de l'avocat (20261119100900) décide seule qu'une valeur vient encore de l'avocat ; elle demande ici
-- tout le circuit du registre (voir 900). Elle est remplacée, le temps du test (annulé par le rollback), par une
-- lecture qui attribue la surface, le terrain et le nombre de pièces à l'avocat, pour tester la pièce et la page.
create or replace function app_private.get_public_sale_lawyer_fact_sources(p_sale_id uuid)
returns table (fact_key text, received_on date, publication_mode text)
language sql
stable
security definer
set search_path = ''
as $function$
  select key, '2026-11-13'::date, 'auto'
  from unnest(array['surface_m2', 'land_surface_m2', 'rooms_count', 'sale_date']) key
  where p_sale_id = '92500000-1000-4000-8000-000000000001';
$function$;

-- Surface : tirée du cahier, page 12. Terrain : d'une pièce purgée depuis, page 3. Pièces : du corps du message.
-- Date de vente : une colonne que la mention « relevée dans » ne couvre pas.
update public.auction_sales
   set raw_payload = raw_payload || jsonb_build_object('information_agent_verified_facts', jsonb_build_object(
         'surface_m2', jsonb_build_object(
           'value', jsonb_build_object('value', '54'), 'display_value', '54 m² (Durand)',
           'evidence_asset_id', '92500000-6000-4000-8000-000000000001', 'source_page', 12,
           'publication_mode', 'auto', 'recipient_kind', 'source_lawyer'),
         'land_surface_m2', jsonb_build_object(
           'value', jsonb_build_object('value', '300'), 'evidence_asset_id', '92500000-6000-4000-8000-0000000000ff',
           'source_page', 3, 'publication_mode', 'auto', 'recipient_kind', 'source_lawyer'),
         'rooms_count', jsonb_build_object(
           'value', jsonb_build_object('value', '3'), 'evidence_asset_id', null, 'source_page', null,
           'publication_mode', 'auto', 'recipient_kind', 'source_lawyer'),
         'sale_date', jsonb_build_object(
           'value', jsonb_build_object('value', '2026-12-20'), 'evidence_asset_id',
           '92500000-6000-4000-8000-000000000001', 'source_page', 2, 'publication_mode', 'auto',
           'recipient_kind', 'source_lawyer')
       ))
 where id = '92500000-1000-4000-8000-000000000001';

set local role anon;
select throws_ok(
  $$select * from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001')$$,
  '42501',
  null,
  'a visitor cannot read the pages'
);
reset role;

select pg_temp.sign_in('92500000-0000-4000-8000-000000000002');
set local role authenticated;
select results_eq(
  $$select fact_key, document_type, page_number
      from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001')$$,
  $$values ('app_surface_m2', 'cahier_conditions_vente', 12), ('land_surface_m2', null::text, 3)$$,
  'an Analyse account gets the displayed column, the type of the piece and its page; a purged piece keeps its page without a type; a value of the message body and a column outside the mention give nothing'
);
select ok(
  not exists (
    select 1
    from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001') page
    where row_to_json(page)::text ~* 'durand|example\.test|92500000|54'
  ),
  'the pages answer carries neither a value, nor a name, nor a piece identifier'
);
reset role;

-- Compte gratuit qui n'a pas débloqué la vente : rien.
select pg_temp.sign_in('92500000-0000-4000-8000-000000000003');
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001')),
  0,
  'a free account that did not unlock the sale gets no page'
);
reset role;

-- Une page qui n'est pas un entier positif : rien.
select pg_temp.sign_in('92500000-0000-4000-8000-000000000002');
update public.auction_sales
   set raw_payload = jsonb_set(raw_payload, '{information_agent_verified_facts,surface_m2,source_page}', '"douze"')
 where id = '92500000-1000-4000-8000-000000000001';
set local role authenticated;
select is(
  (select array_agg(fact_key order by fact_key)
     from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001')),
  array['land_surface_m2'],
  'a page that is not a positive integer gives nothing'
);
reset role;

-- Une valeur que la mention de l'avocat n'attribue plus à l'avocat (opposition, retrait) : rien.
create or replace function app_private.get_public_sale_lawyer_fact_sources(p_sale_id uuid)
returns table (fact_key text, received_on date, publication_mode text)
language sql
stable
security definer
set search_path = ''
as $function$
  select null::text, null::date, null::text where false;
$function$;
set local role authenticated;
select is(
  (select count(*)::integer from public.get_sale_lawyer_fact_pages('92500000-1000-4000-8000-000000000001')),
  0,
  'a value no longer attributed to the lawyer gives nothing'
);
reset role;

select * from finish();
rollback;
