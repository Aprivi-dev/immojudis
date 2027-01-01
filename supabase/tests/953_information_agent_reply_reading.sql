-- 20270102100000 : lecture des réponses de l'agent d'information.
--   * accepter une date du même jour que la fiche garde l'heure d'audience ; un autre jour la remplace ;
--   * une pièce refusée, ou un dépôt du dossier non lu, rend la lecture du message incomplète ;
--   * un dépôt sur le lien du dossier n'arrête plus la réponse par e-mail, sans devenir publiable ;
--   * visite et DPE acceptés par une personne : lus par un compte qui reçoit les pièces de la vente, jamais par un
--     visiteur, sans adresse e-mail, lien ni numéro, et plus du tout après une opposition (adresse ou identité) ;
--   * une valeur lue dans une pièce : page rendue, visite seulement d'une pièce au type connu et hors des annexes ;
--   * un administrateur retire une visite ou un DPE de la fiche sans enregistrer d'opposition.
begin;

set local timezone = 'UTC';
update app_private.launch_offer set active = false where singleton;

select plan(67);

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur,
  raw_payload, sale_procedure, sale_venue_type, app_surface_m2, surface_m2, land_surface_m2, rooms_count
)
select
  fixture.id::uuid, 'licitor', fixture.source_url, 'upcoming', current_timestamp + interval '20 days',
  'Alphaville', 'apartment', 90000, fixture.raw_payload, '{}'::jsonb, 'tribunal', 54, 54, 300, 3
from (
  values
    ('95300000-1000-4000-8000-000000000001', 'https://example.test/953/01', '{}'::jsonb),
    ('95300000-1000-4000-8000-000000000002', 'https://example.test/953/02',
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
    ('95300000-0000-4000-8000-0000000000a1', 'pieces-admin-953@example.test'),
    ('95300000-0000-4000-8000-000000000001', 'pieces-free-953@example.test'),
    ('95300000-0000-4000-8000-000000000002', 'pieces-analysis-953@example.test'),
    ('95300000-0000-4000-8000-000000000003', 'pieces-free-locked-953@example.test')
) as fixture(id, email);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values
  ('95300000-0000-4000-8000-000000000001', 'decouverte', 'active', null),
  ('95300000-0000-4000-8000-000000000002', 'analyse', 'active', now() + interval '30 days'),
  ('95300000-0000-4000-8000-000000000003', 'decouverte', 'active', null);

-- Dossiers : 1 et 3 adressés à l'avocat poursuivant (ventes 1 et 2), 2 à un autre contact de la vente 1.
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject,
  body_text, question_keys, missing_information, sent_at, replied_at
)
select
  fixture.id::uuid, fixture.sale_id::uuid, '95300000-0000-4000-8000-0000000000a1', 'replied', fixture.kind,
  fixture.email, fixture.email, 'Demande d''informations 953', 'Merci de nous transmettre le cahier.',
  array['surface'], array['surface'], now() - interval '3 days', now() - interval '2 days'
from (
  values
    ('95300000-3000-4000-8000-000000000001', '95300000-1000-4000-8000-000000000001', 'source_lawyer',
      'me-martin-953@example.test'),
    ('95300000-3000-4000-8000-000000000002', '95300000-1000-4000-8000-000000000001', 'source_contact',
      'agence-953@example.test'),
    ('95300000-3000-4000-8000-000000000003', '95300000-1000-4000-8000-000000000002', 'source_lawyer',
      'me-martin-953@example.test')
) as fixture(id, sale_id, kind, email);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys,
  missing_information, privacy_version
)
select
  fixture.id::uuid, '95300000-0000-4000-8000-0000000000a1', case_row.sale_id, case_row.id, 'sent',
  case_row.recipient_email, case_row.subject, case_row.body_text, case_row.question_keys,
  case_row.missing_information, '953-pgtap'
from (
  values
    ('95300000-2000-4000-8000-000000000001', '95300000-3000-4000-8000-000000000001'),
    ('95300000-2000-4000-8000-000000000002', '95300000-3000-4000-8000-000000000002'),
    ('95300000-2000-4000-8000-000000000003', '95300000-3000-4000-8000-000000000003')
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
  fixture.id::uuid, mission.id, mission.case_id, '95300000-0000-4000-8000-0000000000a1', 'inbound', 'reply',
  'received', 'Re: Demande d''informations 953', 'Veuillez trouver le cahier ci-joint.',
  fixture.received_at::timestamptz, 'provider-953-' || fixture.id, fixture.metadata::jsonb
from (
  values
    ('95300000-4000-4000-8000-000000000001', '95300000-2000-4000-8000-000000000001', '2026-11-12 23:30:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('95300000-4000-4000-8000-000000000002', '95300000-2000-4000-8000-000000000001', '2026-11-14 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "fail", "dmarc": "pass"}}'),
    ('95300000-4000-4000-8000-000000000003', '95300000-2000-4000-8000-000000000001', '2026-11-15 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": false, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('95300000-4000-4000-8000-000000000004', '95300000-2000-4000-8000-000000000001', '2026-11-20 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('95300000-4000-4000-8000-000000000005', '95300000-2000-4000-8000-000000000002', '2026-11-16 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'),
    ('95300000-4000-4000-8000-000000000006', '95300000-2000-4000-8000-000000000003', '2026-11-16 10:00:00+00',
      '{"imported_manually": false, "sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}')
) as fixture(id, mission_id, received_at, metadata)
join public.information_agent_missions mission on mission.id = fixture.mission_id::uuid;


create function pg_temp.sign_in(p_user uuid) returns void
language sql as $function$
  select set_config(
    'request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$function$;


-- 1. Date acceptée ---------------------------------------------------------------------------------------------------
insert into public.user_profiles (user_id, user_role) values ('95300000-0000-4000-8000-0000000000a1', 'admin')
on conflict (user_id) do update set user_role = 'admin';
-- Jours calculés depuis la date du jour, pour que ce test ne se périme pas : 18 mars (heure d'hiver) et 15 juillet
-- (heure d'été) de l'an prochain.
create temporary table fixture_days on commit drop as
select
  (extract(year from current_date)::integer + 1 || '-03-18')::date as winter_day,
  (extract(year from current_date)::integer + 1 || '-07-15')::date as summer_day;
grant select on fixture_days to authenticated;
create function pg_temp.paris(p_day date, p_hour time) returns timestamptz language sql as
  $$select (p_day + p_hour) at time zone 'Europe/Paris'$$;
create function pg_temp.hearing() returns timestamptz language sql as
  $$select sale_date from public.auction_sales where id = '95300000-1000-4000-8000-000000000001'$$;
update public.auction_sales set sale_date = pg_temp.paris((select winter_day from fixture_days), '14:30')
 where id = '95300000-1000-4000-8000-000000000001';
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status, reviewed_by, reviewed_at
)
select fixture.id::uuid, '95300000-3000-4000-8000-000000000001', '95300000-4000-4000-8000-000000000001',
  '95300000-1000-4000-8000-000000000001', fixture.fact_key, jsonb_build_object('value', fixture.value), fixture.display, 0.9,
  fixture.status, case when fixture.status = 'accepted' then '95300000-0000-4000-8000-0000000000a1'::uuid end,
  case when fixture.status = 'accepted' then now() end
from (
  values
    ('95300000-5000-4000-8000-000000000001', 'sale_date', (select winter_day::text from fixture_days), 'jour', 'accepted'),
    ('95300000-5000-4000-8000-000000000002', 'sale_date', (select summer_day::text from fixture_days), 'autre jour', 'accepted'),
    ('95300000-5000-4000-8000-000000000009', 'sale_date', (select summer_day::text from fixture_days), 'autre jour, message 2', 'accepted'),
    ('95300000-5000-4000-8000-00000000000a', 'sale_date', (select summer_day::text from fixture_days), 'autre jour, message 3', 'accepted'),
    ('95300000-5000-4000-8000-00000000000b', 'sale_date', (select summer_day::text from fixture_days), 'autre jour, message 4', 'accepted'),
    ('95300000-5000-4000-8000-000000000003', 'visit_information', 'v',
      'le 06.10.2026 14h, sur rendez-vous au 05 00 00 00 00 ou etude@example.test', 'accepted'),
    ('95300000-5000-4000-8000-000000000004', 'energy_diagnostics', 'd', 'DPE D · GES C', 'accepted'),
    ('95300000-5000-4000-8000-000000000005', 'visit_information', 'w', 'le 09/10/2026', 'pending')
) as fixture(id, fact_key, value, display, status);

select lives_ok(
  $$select app_private.apply_information_agent_fact('95300000-5000-4000-8000-000000000001', 'admin',
      '95300000-0000-4000-8000-0000000000a1', null)$$,
  'a date of the same day is accepted'
);
select is(pg_temp.hearing(), pg_temp.paris((select winter_day from fixture_days), '14:30'),
  'the known hearing time is kept');
select lives_ok(
  $$select app_private.apply_information_agent_fact('95300000-5000-4000-8000-000000000009', 'admin',
      '95300000-0000-4000-8000-0000000000a1', null)$$,
  'another day is accepted'
);
select is((pg_temp.hearing() at time zone 'Europe/Paris')::date, (select summer_day from fixture_days),
  'another day replaces the date');
-- Le jour est celui de Paris : en été, 0 h 30 à Paris est encore la veille en temps universel, et 23 h 30 est le jour
-- même.
update public.auction_sales set sale_date = pg_temp.paris((select summer_day from fixture_days), '00:30')
 where id = '95300000-1000-4000-8000-000000000001';
select app_private.apply_information_agent_fact('95300000-5000-4000-8000-00000000000a', 'admin',
  '95300000-0000-4000-8000-0000000000a1', null);
select is(pg_temp.hearing(), pg_temp.paris((select summer_day from fixture_days), '00:30'),
  'summer time, just after midnight in Paris: same day, the hour is kept');
update public.auction_sales set sale_date = pg_temp.paris((select summer_day from fixture_days), '23:30')
 where id = '95300000-1000-4000-8000-000000000001';
select app_private.apply_information_agent_fact('95300000-5000-4000-8000-00000000000b', 'admin',
  '95300000-0000-4000-8000-0000000000a1', null);
select is(pg_temp.hearing(), pg_temp.paris((select summer_day from fixture_days), '23:30'),
  'summer time, just before midnight in Paris: same day, the hour is kept');
update public.auction_sales set sale_date = pg_temp.paris((select summer_day from fixture_days) + 1, '00:30')
 where id = '95300000-1000-4000-8000-000000000001';
select app_private.apply_information_agent_fact('95300000-5000-4000-8000-000000000002', 'admin',
  '95300000-0000-4000-8000-0000000000a1', null);
select is((pg_temp.hearing() at time zone 'Europe/Paris')::date, (select summer_day from fixture_days),
  'just after midnight the next day in Paris: another day, the date is replaced');

-- 2. Lecture du message ----------------------------------------------------------------------------------------------
create function pg_temp.state() returns text language sql as
  $$select app_private.information_agent_message_evidence_state('95300000-4000-4000-8000-000000000001')$$;
select is(pg_temp.state(), null, 'nothing left to read');
update public.information_agent_messages set metadata = metadata || '{"rejected_attachment_count": 1}'
 where id = '95300000-4000-4000-8000-000000000001';
select is(pg_temp.state(), 'unreadable', 'a refused attachment makes the message unreadable');
update public.information_agent_messages set metadata = metadata || '{"rejected_attachment_count": 0}'
 where id = '95300000-4000-4000-8000-000000000001';
select is(pg_temp.state(), null, 'no refused attachment');

update public.information_agent_messages set metadata = '{"channel": "portal"}'
 where id = '95300000-4000-4000-8000-000000000004';
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, provider_attachment_id, storage_path, original_filename, mime_type, size_bytes,
  sha256, rights_status
) values (
  '95300000-6000-4000-8000-000000000001', '95300000-3000-4000-8000-000000000001',
  '95300000-4000-4000-8000-000000000004', '95300000-1000-4000-8000-000000000001', 'portal:953', '953/piece.pdf', 'piece.pdf',
  'application/pdf', 4096, repeat('1', 64), 'unverified'
);
select is(pg_temp.state(), 'pending', 'a piece deposited on the link of the case is waited for');
update public.information_agent_evidence_extractions
   set status = 'completed', completed_at = now(), metadata = '{"reading": {"complete": true}}'
 where asset_id = '95300000-6000-4000-8000-000000000001';
select is(pg_temp.state(), null, 'the deposited piece is read');

-- 3. Dépôt sur le lien du dossier ------------------------------------------------------------------------------------
select is(app_private.information_agent_message_processed_for_publication('{"channel": "portal"}', false), true,
  'a deposit does not stop the e-mail reply of the case');
select is(app_private.information_agent_message_processed_for_publication('{"channel": "portal"}', true), false,
  'a deposit is not itself publishable');
select is(app_private.information_agent_message_processed_for_publication('{"channel": "email"}', false), false,
  'an e-mail not processed yet still stops the publication');
select is(
  app_private.information_agent_message_processed_for_publication(
    '{"inbound_processing": {"status": "review", "reason": "sale_status_change"}}', true),
  false, 'a reply that announces a postponement is never published without review');

-- 4. Visite et DPE acceptés ------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'public.get_sale_accepted_reply_facts(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.get_sale_accepted_reply_facts(uuid)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.get_sale_accepted_reply_facts(uuid)', 'EXECUTE'),
  'an account can call the function, a visitor cannot'
);
create function pg_temp.shown() returns table (
  fact_key text, value text, received_on date, from_lawyer boolean, document_type text, page_number integer,
  sender_type text
) language sql as $$select * from public.get_sale_accepted_reply_facts('95300000-1000-4000-8000-000000000001')$$;
grant execute on function pg_temp.shown(), pg_temp.sign_in(uuid) to authenticated;
create function pg_temp.visit() returns text language sql as
  $$select value from pg_temp.shown() where fact_key = 'visit_information'$$;

select pg_temp.sign_in('95300000-0000-4000-8000-000000000001');
set local role authenticated;
select is_empty('select * from pg_temp.shown()', 'a free account that did not unlock the sale gets nothing');
reset role;
insert into public.user_sale_unlocks (user_id, sale_id)
values ('95300000-0000-4000-8000-000000000001', '95300000-1000-4000-8000-000000000001');
set local role authenticated;
select is((select count(*) from pg_temp.shown()), 2::bigint, 'a free account that unlocked the sale gets them');
select pg_temp.sign_in('95300000-0000-4000-8000-000000000003');
select is_empty('select * from pg_temp.shown()', 'another free account still gets nothing');
select pg_temp.sign_in('95300000-0000-4000-8000-000000000002');
select results_eq(
  'select * from pg_temp.shown()',
  $$values ('energy_diagnostics', 'DPE D, GES C', '2026-11-13'::date, true, null::text, null::integer, 'lawyer'::text),
           ('visit_information', 'le 06.10.2026 14h, sur rendez-vous au (numéro masqué) ou (adresse masquée)',
            '2026-11-13'::date, true, null::text, null::integer, 'lawyer'::text)$$,
  'an Analyse account gets the accepted visit and class, without phone number nor address; never a pending value'
);
reset role;

-- 4 a. Texte affiché d'une visite.
select is_empty(
  $$select phone from unnest(array[
      '06 00 00 00 01', '06.00.00.00.01', '0600000001', '06-00-00-00-01', '+33 6 00 00 00 01', '+33 (0)6 00 00 00 01',
      '0033 6 00 00 00 01', '06/00/00/00/01', '06 00.00.00 01', '06 00  00 00 01', '06 000 000 01', '+33.6.00.00.00.01',
      '06,00,00,00,01', '06:12:34:56:78', '06 12/10/2034', U&'06\00A000\00A000\00A000\00A001', '6 00 00 00 01'
    ]) phone
    where app_private.information_agent_visit_display_text('Visite, tél. ' || phone) <> 'Visite, tél. (numéro masqué)'$$,
  'a phone number is masked, whatever its separators'
);
select is_empty(
  $$select link from unnest(array[
      'https://exemple.test/a?b=1', 'www.exemple.test', 'agenda.exemple.fr/visite', 'exemple.com'
    ]) link
    where app_private.information_agent_visit_display_text('Visite : ' || link) <> 'Visite : (lien masqué)'$$,
  'a link is masked'
);
select is_empty(
  $$select visit from unnest(array[
      'le 06/10/2026 14:00', 'le 06.10.2026 14h00 et le 08.10.2026 de 9h30 à 11h', 'du 06/10/2026 au 08/10/2026',
      '6, 7, 8, 9, 10, 13 et 14 octobre 2026', 'le mardi 6 octobre 2026 à 14 h 30, 12 rue des Lilas 33000 Alphaville'
    ]) visit
    where app_private.information_agent_visit_display_text(visit) <> visit$$,
  'dates, hours and addresses of the property are kept'
);
select is_empty(
  $$select shown.source, shown.expected, app_private.information_agent_visit_display_text(shown.source) from (values
      ('14h30 06 12 34 56 78', '14h30 (numéro masqué)'),
      ('14 h 30, 06.12.34.56.78', '14 h 30, (numéro masqué)'),
      ('14:30 +33 6 12 34 56 78', '14:30 (numéro masqué)'),
      ('06 12 34 56 78 14h30', '(numéro masqué) 14h30'),
      ('14h 06 12 34 56 78', '14h (numéro masqué)'),
      ('14h30-16h00 0612345678', '14h30-16h00 (numéro masqué)'),
      ('le 06/10/2026 14:00 06 12 34 56 78', 'le 06/10/2026 14:00 (numéro masqué)'),
      ('06/10/26 06 12 34 56 78', '06/10/26 (numéro masqué)'),
      ('06, 12, 34, 56, 78', '(numéro masqué)')
    ) shown(source, expected)
    where app_private.information_agent_visit_display_text(shown.source) <> shown.expected$$,
  'an hour or a date next to a phone number is kept, the number is masked'
);
select is_empty(
  $$select visit from unnest(array[
      'le 06/10/26 14:00', 'le 06.10.26 14h00', '06/10/26 14:00 et 07/10/26 15:00', '14:00, 15:00, 16:00',
      '6, 7, 8, 9, 10, 13, 14 octobre 2026', 'à 10h.Me Martin', 'à 14h30.Paris', 'dans la cour.Me Martin'
    ]) visit
    where app_private.information_agent_visit_display_text(visit) <> visit$$,
  'short dates, lists of hours or days and a point without space are kept'
);
select is_empty(
  $$select doubt from unnest(array[
      '14h06 12 34 56 78', '14h0612345678', '14:06 12 34 56 78', '14h30 12 34 56 78 90', '06 12 34 56 14h30',
      '06/12/25/12/34', '06.10.26.14.00', '06 10 2026 14h30'
    ]) doubt
    where app_private.information_agent_visit_display_text(doubt) <> '(numéro masqué)'$$,
  'in doubt the hour is masked with the number, never cut'
);
select is(
  app_private.information_agent_visit_display_text(repeat('abcdefghi ', 29) || 'à 14 h 30 puis à 15 h'),
  rtrim(repeat('abcdefghi ', 29)) || '…', 'a long text is cut between two words, never inside an hour'
);

-- 4 b. Auteur : l'avocat poursuivant authentifié, sinon la fiche ne nomme personne.
create function pg_temp.with_metadata(p_change jsonb) returns boolean language plpgsql as $$
declare
  v_before jsonb;
  v_from_lawyer boolean;
begin
  select metadata into v_before from public.information_agent_messages
   where id = '95300000-4000-4000-8000-000000000001';
  update public.information_agent_messages set metadata = v_before || p_change
   where id = '95300000-4000-4000-8000-000000000001';
  select bool_or(shown.from_lawyer) into v_from_lawyer from pg_temp.shown() shown;
  update public.information_agent_messages set metadata = v_before
   where id = '95300000-4000-4000-8000-000000000001';
  return v_from_lawyer;
end;
$$;
select is(pg_temp.with_metadata('{}'), true, 'the authenticated contacted lawyer is named as the source');
select is(pg_temp.with_metadata('{"sender_matches_recipient": false}'), false, 'another sender is not');
select is(pg_temp.with_metadata('{"sender_authentication": {"dkim": "fail", "dmarc": "pass"}}'), false,
  'a sender without DKIM is not');
select is(pg_temp.with_metadata('{"sender_authentication": {"dkim": "pass", "dmarc": "none"}}'), false,
  'a sender without DMARC is not');
select is(pg_temp.with_metadata('{"channel": "portal"}'), false, 'a deposit on the link of the case is not');

-- 4 c. DPE récent illisible.
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status, reviewed_by, reviewed_at
) values (
  '95300000-5000-4000-8000-000000000006', '95300000-3000-4000-8000-000000000002', '95300000-4000-4000-8000-000000000005',
  '95300000-1000-4000-8000-000000000001', 'energy_diagnostics', '{"value": "x"}', 'DPE A refaire', 0.9, 'accepted',
  '95300000-0000-4000-8000-0000000000a1', now()
);
select is((select value from pg_temp.shown() where fact_key = 'energy_diagnostics'), 'DPE D, GES C',
  'a recent unreadable class does not hide an older one');
update public.information_agent_fact_candidates set display_value = 'DPE : classe F'
 where id = '95300000-5000-4000-8000-000000000006';
select results_eq(
  $$select value, received_on, from_lawyer from pg_temp.shown() where fact_key = 'energy_diagnostics'$$,
  $$values ('DPE F', '2026-11-16'::date, false)$$, 'the latest readable class is shown, with its own source');

-- 4 d. Valeurs lues dans une pièce : la pièce du message 4, à la page 3.
update public.information_agent_messages
   set metadata = '{"sender_matches_recipient": true, "sender_authentication": {"dkim": "pass", "dmarc": "pass"}}'
 where id = '95300000-4000-4000-8000-000000000004';
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status, reviewed_by,
  reviewed_at, evidence_asset_id, source_page, evidence_excerpt
)
select fixture.id::uuid, '95300000-3000-4000-8000-000000000001', '95300000-4000-4000-8000-000000000004',
  '95300000-1000-4000-8000-000000000001', fixture.fact_key, '{"value": "p"}', fixture.display, 0.9, 'accepted',
  '95300000-0000-4000-8000-0000000000a1', now(), '95300000-6000-4000-8000-000000000001', 3, fixture.display
from (values
  ('95300000-5000-4000-8000-000000000007', 'visit_information', 'Visite le 20/10/2026'),
  ('95300000-5000-4000-8000-000000000008', 'energy_diagnostics', 'DPE G')
) as fixture(id, fact_key, display);
create function pg_temp.piece(p_kind text, p_annex integer) returns text language plpgsql as $$
begin
  update public.information_agent_evidence_extractions
     set document_kind = p_kind,
         metadata = jsonb_build_object('reading', jsonb_build_object(
           'complete', true, 'first_annex_page', p_annex, 'pv_or_lease_pages', '[]'::jsonb,
           'named_occupant_pages', '[]'::jsonb))
   where asset_id = '95300000-6000-4000-8000-000000000001';
  return pg_temp.visit();
end;
$$;
select is(pg_temp.piece('cahier_conditions_vente', null), 'Visite le 20/10/2026', 'a visit read in a known piece');
select results_eq(
  'select fact_key, from_lawyer, document_type, page_number from pg_temp.shown()',
  $$values ('energy_diagnostics', true, 'cahier_conditions_vente', 3),
           ('visit_information', true, 'cahier_conditions_vente', 3)$$,
  'a value read in a piece comes with the type of the piece and its page');
select is(pg_temp.piece('cahier_conditions_vente', 2) like 'le 06.10.2026%', true,
  'a visit read in the annexes is not shown: the older one stays');
select is(pg_temp.piece('pv_huissier', null) like 'le 06.10.2026%', true, 'nor in a descriptive report');
select is(pg_temp.piece('bail', null) like 'le 06.10.2026%', true, 'nor in a lease');
select is(pg_temp.piece(null, null) like 'le 06.10.2026%', true, 'nor in a piece of unknown type');
select is(pg_temp.piece('cahier_conditions_vente', null), 'Visite le 20/10/2026', 'shown again in a known piece');
update public.information_agent_fact_candidates set source_page = null
 where id in ('95300000-5000-4000-8000-000000000007', '95300000-5000-4000-8000-000000000008');
select is((select count(*) from pg_temp.shown() where page_number is not null or value in ('DPE G', 'Visite le 20/10/2026')),
  0::bigint, 'a value read in a piece without a known page is not shown');
update public.information_agent_evidence_assets set metadata = '{"evidence_kind": "email_body"}'
 where id = '95300000-6000-4000-8000-000000000001';
select results_eq(
  $$select value, document_type, page_number from pg_temp.shown() where fact_key = 'visit_information'$$,
  $$values ('Visite le 20/10/2026', null::text, null::integer)$$, 'the body of the message is not a piece');

-- 4 e. Aperçu avant acceptation, et trace sans texte.
select results_eq(
  $$select value, from_lawyer from public.preview_information_agent_reply_facts(
      array['95300000-5000-4000-8000-000000000005']::uuid[])$$,
  $$values ('le 09/10/2026', true)$$, 'the preview gives the exact text of a visit to review');
select app_private.apply_information_agent_fact('95300000-5000-4000-8000-000000000003', 'admin',
  '95300000-0000-4000-8000-0000000000a1', null);
select ok(
  (select trace ? 'fact_id' and not trace ? 'value' and not trace ? 'display_value'
   from (select raw_payload #> '{information_agent_verified_facts,visit_information}' as trace
         from public.auction_sales where id = '95300000-1000-4000-8000-000000000001') sale),
  'the trace of an accepted visit keeps identifiers only');

-- 4 f. Oppositions.
create function pg_temp.visits() returns bigint language sql as
  $$select count(*) from pg_temp.shown() where fact_key = 'visit_information'$$;
create function pg_temp.pieces() returns bigint language sql as
  $$select count(*) from public.get_sale_lawyer_pieces('95300000-1000-4000-8000-000000000001')$$;
insert into public.information_agent_fact_candidates (
  case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, evidence_asset_id
) values (
  '95300000-3000-4000-8000-000000000001', '95300000-4000-4000-8000-000000000004', '95300000-1000-4000-8000-000000000001',
  'document', '{"value": "p"}', 'piece.pdf', 1, '95300000-6000-4000-8000-000000000001'
);
update public.information_agent_missions set recipient_identity_keys = '{nom:me-martin-953}'
 where id = '95300000-2000-4000-8000-000000000001';
insert into public.information_agent_identity_oppositions (identity_key) values ('nom:autre-953');
select ok(pg_temp.visits() = 1 and pg_temp.pieces() = 1, 'another identity does not hide the values nor the piece');
insert into public.information_agent_identity_oppositions (identity_key) values ('nom:me-martin-953');
select is(pg_temp.visits(), 0::bigint, 'an opposition by identity removes the values');
select is(pg_temp.pieces(), 0::bigint, 'and the mention of the piece');
delete from public.information_agent_identity_oppositions where identity_key = 'nom:me-martin-953';
-- Règle commune des destinataires opposés et des ventes exclues de la lecture des pièces (20270104230000).
insert into public.information_agent_identity_oppositions (identity_key) values ('structure|domain|example.test');
select ok(pg_temp.visits() = 0 and pg_temp.pieces() = 0, 'the opposition of a structure removes the values and the piece');
delete from public.information_agent_identity_oppositions where identity_key = 'structure|domain|example.test';
insert into public.document_reading_exclusions (source_url, reason) values ('https://example.test/953/01', 'correction');
select ok(
  pg_temp.visits() = 1 and pg_temp.pieces() = 0,
  'a sale excluded from the reading of its pieces mentions none; a value accepted by a person stays'
);
delete from public.document_reading_exclusions where source_url = 'https://example.test/953/01';
select ok(pg_temp.visits() = 1 and pg_temp.pieces() = 1, 'both are shown again without opposition nor exclusion');
create function pg_temp.with_case(p_change jsonb) returns bigint language sql as $$
  update public.information_agent_cases set metadata = metadata || p_change
   where id = '95300000-3000-4000-8000-000000000001';
  select pg_temp.visits();
$$;
select is(pg_temp.with_case('{"last_inbound_contact_opposed": true}'), 0::bigint, 'an opposition removes the values');
select is(pg_temp.with_case('{"last_inbound_contact_opposed": false}'), 1::bigint, 'shown again');
select is_empty($$select * from public.get_sale_accepted_reply_facts('95300000-1000-4000-8000-000000000002')$$,
  'a sale outside the public catalogue gives nothing');

-- 4 g. Retrait par un administrateur.
select ok(
  not exists (
    select 1 from unnest(array['anon', 'authenticated']) as caller(name)
    cross join unnest(array['public.withdraw_sale_accepted_reply_fact(uuid, uuid)',
      'public.list_sale_accepted_reply_facts()', 'public.preview_information_agent_reply_facts(uuid[])']) as fn(name)
    where has_function_privilege(caller.name, fn.name, 'EXECUTE')),
  'no account calls the administration functions'
);
select throws_ok(
  $$select public.withdraw_sale_accepted_reply_fact('95300000-0000-4000-8000-000000000002',
      '95300000-5000-4000-8000-000000000003')$$, '42501', null, 'only an administrator withdraws a value');
select is(
  (select count(*) from public.list_sale_accepted_reply_facts() where sale_id = '95300000-1000-4000-8000-000000000001'),
  2::bigint, 'the administrator sees one displayed value per field');
create function pg_temp.accepted_visits() returns text language sql as $$
  select string_agg(right(id::text, 1), ',' order by id) from public.information_agent_fact_candidates
  where sale_id = '95300000-1000-4000-8000-000000000001' and fact_key = 'visit_information' and status = 'accepted'
$$;
update public.information_agent_fact_candidates set status = 'rejected' where id = '95300000-5000-4000-8000-000000000003';
select throws_ok(
  $$select public.withdraw_sale_accepted_reply_fact('95300000-0000-4000-8000-0000000000a1',
      '95300000-5000-4000-8000-000000000003')$$, '55000', null, 'a value no longer accepted is not withdrawn');
select is(pg_temp.accepted_visits(), '7', 'and the newer one stays');
update public.information_agent_fact_candidates set status = 'accepted' where id = '95300000-5000-4000-8000-000000000003';
savepoint older;
select is(
  public.withdraw_sale_accepted_reply_fact('95300000-0000-4000-8000-0000000000a1', '95300000-5000-4000-8000-000000000003')
    ->> 'withdrawn', '1', 'an older value is withdrawn alone');
select is(pg_temp.accepted_visits(), '7', 'the newer accepted value is not touched');
rollback to savepoint older;
select is(
  public.withdraw_sale_accepted_reply_fact('95300000-0000-4000-8000-0000000000a1', '95300000-5000-4000-8000-000000000007')
    ->> 'withdrawn', '2', 'the older accepted visit goes with it');
select is(pg_temp.visit(), null, 'the visit leaves the listing at once');
select ok(
  (select count(*) = 2 and bool_and(reviewed_by = '95300000-0000-4000-8000-0000000000a1' and reviewed_at is not null
     and metadata ? 'withdrawn_from_sale_at')
   from public.information_agent_fact_candidates
   where sale_id = '95300000-1000-4000-8000-000000000001' and fact_key = 'visit_information' and status = 'rejected')
  and not exists (select 1 from public.information_agent_contacts where opposition_status = 'opposed'
    and normalized_email = 'me-martin-953@example.test')
  and (select raw_payload #> '{information_agent_verified_facts,visit_information}' is null
       from public.auction_sales where id = '95300000-1000-4000-8000-000000000001'),
  'the withdrawal keeps who and when, records no opposition and removes the trace');
select throws_ok(
  $$select public.withdraw_sale_accepted_reply_fact('95300000-0000-4000-8000-0000000000a1',
      '95300000-5000-4000-8000-000000000007')$$, '55000', null, 'a value is withdrawn once');

-- 4 h. Dossier supprimé.
delete from public.information_agent_cases where sale_id = '95300000-1000-4000-8000-000000000001';
select is_empty('select * from pg_temp.shown()', 'a deleted case takes its values with it');

select * from finish();
rollback;
