-- 20270105002900 : la réponse de tout professionnel au type établi se publie sans relecture, sous les contrôles de
-- l'avocat ; une visite datée aussi, à ses propres conditions, avec la seule forme reconstruite sur la fiche.
begin;

set local timezone = 'UTC';

select plan(75);

insert into auth.users (id) values ('99980000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('99980000-0000-4000-8000-0000000000a1', 'reply-recipients-9998@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;

create function pg_temp.id_9998(kind text, n integer) returns uuid language sql as $$
  select ('99980000-' || kind || '-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Une vente, un dossier envoyé, sa réponse et un fait du corps. mark : established_recipient_type du message envoyé.
create function pg_temp.reply_9998(
  n integer, recipient_kind text, mark text, fact_key text, proposed jsonb,
  sender jsonb default '{"sender_matches_recipient": true}', method text default null
) returns void language plpgsql as $$
begin
  insert into public.auction_sales (
    id, source_name, source_url, status, sale_date, city, property_type, raw_payload, sale_procedure,
    sale_venue_type, quality_flags
  ) values (
    pg_temp.id_9998('1000', n), 'licitor', 'https://example.test/9998/' || n, 'upcoming',
    current_timestamp + interval '30 days', 'Alphaville', 'apartment', '{}', '{}', 'tribunal', '[]'
  );
  insert into public.information_agent_cases (
    id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject, body_text,
    question_keys, missing_information, sent_at, replied_at
  ) values (
    pg_temp.id_9998('3000', n), pg_temp.id_9998('1000', n), '99980000-0000-4000-8000-0000000000a1', 'review',
    recipient_kind, 'contact-' || n || '@example.test', 'contact-' || n || '@example.test', 'Demande', 'Bonjour, merci de nous transmettre les informations.',
    array['surface'], array['surface'], now() - interval '3 days', now() - interval '2 days'
  );
  insert into public.information_agent_missions (
    id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys, missing_information,
    privacy_version, metadata
  ) values (
    pg_temp.id_9998('2000', n), '99980000-0000-4000-8000-0000000000a1', pg_temp.id_9998('1000', n),
    pg_temp.id_9998('3000', n), 'sent', 'contact-' || n || '@example.test', 'Demande', 'Bonjour, merci de nous transmettre les informations.', array['surface'],
    array['surface'], '9998-pgtap', jsonb_build_object('contact_discovery', jsonb_build_object('method', method))
  );
  update public.information_agent_cases set initiator_mission_id = pg_temp.id_9998('2000', n)
  where id = pg_temp.id_9998('3000', n);
  insert into public.information_agent_messages (
    id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, sent_at,
    received_at, provider_message_id, metadata
  ) values
    (pg_temp.id_9998('4100', n), pg_temp.id_9998('2000', n), pg_temp.id_9998('3000', n),
     '99980000-0000-4000-8000-0000000000a1', 'outbound', 'initial', 'sent', 'Demande', 'Bonjour, merci de nous transmettre les informations.',
     now() - interval '3 days', null, 'out-9998-' || n,
     jsonb_strip_nulls(jsonb_build_object('established_recipient_type', mark))),
    (pg_temp.id_9998('4000', n), pg_temp.id_9998('2000', n), pg_temp.id_9998('3000', n),
     '99980000-0000-4000-8000-0000000000a1', 'inbound', 'reply', 'received', 'Re: Demande', 'Voici la réponse.',
     null, now() - interval '2 days', 'in-9998-' || n,
     '{"imported_manually": false, "sender_authentication": {"status": "pass", "dkim": "pass", "dmarc": "pass"}, "inbound_processing": {"status": "review", "reason": "candidate_or_attachment_review"}}'::jsonb
       || sender);
  insert into public.information_agent_fact_candidates (
    id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
  ) values (
    pg_temp.id_9998('5000', n), pg_temp.id_9998('3000', n), pg_temp.id_9998('4000', n), pg_temp.id_9998('1000', n),
    fact_key, proposed, 'Phrase du message avec le 06 12 34 56 78', 'extrait', 0.9, 'pending'
  );
end;
$$;
create function pg_temp.blocks_9998(n integer) returns text[] language sql as $$
  select app_private.information_agent_auto_publication_source_blocks(pg_temp.id_9998('5000', n))
$$;
create function pg_temp.publish_9998(n integer) returns jsonb language plpgsql as $$
declare
  v_key text;
  v_value jsonb;
begin
  select fact.fact_key, app_private.information_agent_auto_publication_judged_value(fact.fact_key, fact.proposed_value)
  into v_key, v_value
  from public.information_agent_fact_candidates fact where fact.id = pg_temp.id_9998('5000', n);
  perform public.record_information_agent_auto_publication_arbitration(
    pg_temp.id_9998('5000', n), case when jsonb_typeof(v_value) = 'number' then (v_value #>> '{}')::numeric end,
    'completed', true, 'clear_statement', 0.9, 'claude-haiku-5-5', 'auto_publication_arbiter_v3', null,
    case when jsonb_typeof(v_value) = 'string' then v_value #>> '{}' end);
  return public.publish_information_agent_fact_auto(
    pg_temp.id_9998('5000', n), v_key, 'auto_publication_v3', 'auto_publication_arbiter_v3');
end;
$$;
create function pg_temp.slot_9998(days integer, hours text) returns text language sql as $$
  select to_char(current_date + days, 'YYYY-MM-DD') || ' ' || hours
$$;
create function pg_temp.visit_9998(variadic slots text[]) returns jsonb language sql as $$
  select jsonb_build_object('value', 'Visite', 'slots', to_jsonb(slots))
$$;

-- L'administrateur passe en automatique, avec son jeton.
select set_config('request.jwt.claims', '{"sub":"99980000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
select public.set_information_agent_auto_publication_mode('auto');
select set_config('request.jwt.claims', '', true);

-- 1. Type établi du destinataire --------------------------------------------------------------------------------------
select pg_temp.reply_9998(1, 'source_contact', 'notary', 'surface_m2', '{"value": 54}');
select pg_temp.reply_9998(2, 'source_contact', 'state_service', 'rooms_count', '{"value": 3}');
select pg_temp.reply_9998(3, 'source_contact', 'judicial_officer', 'occupancy_status', '{"value": "vacant"}');
select pg_temp.reply_9998(4, 'source_contact', 'sale_organizer', 'starting_price_eur', '{"value": 95000}');
select pg_temp.reply_9998(5, 'source_lawyer', null, 'surface_m2', '{"value": 61}');
-- Avocat dont l'agent a retrouvé l'adresse lui-même.
select pg_temp.reply_9998(6, 'source_lawyer', 'lawyer', 'surface_m2', '{"value": 54}',
  '{"sender_matches_recipient": true}', 'agent_search_firm_website');
-- Refusés : sans type établi, type inconnu, adresse saisie.
select pg_temp.reply_9998(11, 'source_contact', null, 'surface_m2', '{"value": 54}');
select pg_temp.reply_9998(12, 'source_contact', 'other', 'surface_m2', '{"value": 54}');
select pg_temp.reply_9998(13, 'manual_professional', 'notary', 'surface_m2', '{"value": 54}');

select is(
  (select array_agg(recipient_type order by case_id) from public.information_agent_case_recipients(
    array(select pg_temp.id_9998('3000', n) from unnest(array[1, 2, 3, 4, 5, 6, 11, 12, 13]) n))),
  array['notary', 'state_service', 'judicial_officer', 'sale_organizer', 'lawyer', 'lawyer', null, null, null],
  'only a type established when the message was sent counts'
);
select ok(
  has_function_privilege('service_role', 'public.information_agent_case_recipients(uuid[])', 'execute')
  and not has_function_privilege('authenticated', 'public.information_agent_case_recipients(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.information_agent_case_recipients(uuid[])', 'execute'),
  'the recipients are read by the server only'
);
select is(pg_temp.blocks_9998(n), '{}'::text[], 'no condition refuses the established recipient ' || n)
from unnest(array[1, 2, 3, 4, 5, 6]) n;
select is(pg_temp.blocks_9998(n), array['recipient_not_established'], 'recipient ' || n || ' waits for a review')
from unnest(array[11, 12, 13]) n;
select is(
  (select count(*)::integer from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v3', 50)
   where fact_id::text like '99980000-5000-%'),
  6,
  'the model judges the replies of the established recipients only'
);
select is(pg_temp.publish_9998(n) ->> 'status', 'published', 'the reply of the recipient ' || n || ' is published')
from unnest(array[1, 2, 3, 4, 5, 6]) n;
select is(
  pg_temp.publish_9998(11) -> 'reasons', '["recipient_not_established"]'::jsonb,
  'a contact whose role is not established is never published'
);
select is(
  (select array_agg(source.sender_type order by n)
   from unnest(array[1, 2, 3, 4, 5, 6]) n
   cross join lateral public.get_public_sale_reply_fact_sources(pg_temp.id_9998('1000', n)) source),
  array['notary', 'state_service', 'judicial_officer', 'sale_organizer', 'lawyer', 'lawyer'],
  'the public page names the quality of the professional'
);
select is(
  (select count(*)::integer from unnest(array[1, 2, 3, 4, 5, 6]) n
   cross join lateral public.get_public_sale_lawyer_fact_sources(pg_temp.id_9998('1000', n)) source),
  2,
  'the former read keeps the prosecuting lawyers only'
);
select is(
  (select array_agg(decision.recipient_kind || ' ' || decision.publication_mode || ' ' || decision.actor_kind order by n)
   from unnest(array[1, 5]) n
   join public.auction_fact_claim_decisions decision on decision.sale_id = pg_temp.id_9998('1000', n)),
  array['source_contact auto system', 'source_lawyer auto system'],
  'the registry keeps the recipient of the case with the automatic decision'
);

-- 2. Collègue de la même structure, ou tiers ----------------------------------------------------------------------------
select pg_temp.reply_9998(21, 'source_contact', 'notary', 'surface_m2', '{"value": 72}',
  '{"sender_matches_recipient": false, "sender_same_structure": true}');
select pg_temp.reply_9998(22, 'source_lawyer', 'lawyer', 'surface_m2', '{"value": 73}',
  '{"sender_matches_recipient": false}');
select is(pg_temp.publish_9998(21) ->> 'status', 'published', 'a colleague of the same structure is the recipient');
select is(
  pg_temp.publish_9998(22) -> 'reasons', '["sender_not_contacted_address"]'::jsonb, 'a third party is never published'
);
select is(
  (select count(*)::integer from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v3', 50)
   where fact_id = pg_temp.id_9998('5000', 22)),
  0,
  'the model judges nothing of a third party'
);

-- 3. Visites ------------------------------------------------------------------------------------------------------------
select pg_temp.reply_9998(31, 'source_lawyer', 'lawyer', 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00-16:30'), pg_temp.slot_9998(9, '10:00')));
update public.auction_sales set property_type = 'unknown' where id = pg_temp.id_9998('1000', 31);
select pg_temp.reply_9998(32, 'source_lawyer', null, 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00-16:00')));
select pg_temp.reply_9998(33, 'source_lawyer', 'lawyer', 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00'), pg_temp.slot_9998(31, '10:00')));
select pg_temp.reply_9998(34, 'source_lawyer', 'lawyer', 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(-1, '14:00')));
select pg_temp.reply_9998(35, 'source_lawyer', 'lawyer', 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00')));
update public.auction_sales set sale_date = null where id = pg_temp.id_9998('1000', 35);
select pg_temp.reply_9998(36, 'source_lawyer', 'lawyer', 'visit_information', '{"value": "Visite sur rendez-vous"}');
select pg_temp.reply_9998(37, 'source_lawyer', 'lawyer', 'visit_information',
  '{"value": "Visite", "slots": ["2031-02-30 14:00"]}');

select is(pg_temp.blocks_9998(31), '{}'::text[], 'a dated visit before the hearing has no refusal');
select is(pg_temp.blocks_9998(32), array['publication_not_announced'], 'the message sent must announce it');
select is(pg_temp.blocks_9998(33), array['visit_out_of_window'], 'one date after the hearing refuses all the dates');
select is(pg_temp.blocks_9998(34), array['visit_out_of_window'], 'a past date is refused');
select is(pg_temp.blocks_9998(35), array['visit_out_of_window'], 'an unknown hearing date refuses the visit');
select ok('implausible_value' = any(pg_temp.blocks_9998(36)), 'a visit without a clear date is never published');
select ok('implausible_value' = any(pg_temp.blocks_9998(37)), 'an impossible date is never published');
select is(
  (select value_text from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v3', 50)
   where fact_id = pg_temp.id_9998('5000', 31)),
  pg_temp.slot_9998(5, '14:00-16:30') || ', ' || pg_temp.slot_9998(9, '10:00'),
  'the model judges the slots'
);
select is(
  (select count(*)::integer from public.list_information_agent_facts_to_arbitrate('auto_publication_arbiter_v2', 50)
   where fact_key = 'visit_information'),
  0,
  'an older worker receives no visit'
);
select is(pg_temp.publish_9998(31), jsonb_build_object('status', 'published', 'fact_id', pg_temp.id_9998('5000', 31)),
  'the visit is published without a registry claim');
select ok(
  not exists (select 1 from public.auction_fact_claims where auction_sale_id = pg_temp.id_9998('1000', 31))
  and (select visit_dates from public.auction_sales where id = pg_temp.id_9998('1000', 31)) is not distinct from
    (select visit_dates from public.auction_sales where id = pg_temp.id_9998('1000', 32)),
  'the visits of the listing are left as they are'
);

-- La fiche ne montre que les créneaux, jamais la phrase du message, et seulement aux comptes qui voient déjà les visites.
select is(
  (select row(value, sender_type)::text from public.list_sale_accepted_reply_facts()
   where sale_id = pg_temp.id_9998('1000', 31)),
  row('le ' || to_char(current_date + 5, 'DD/MM/YYYY') || ' de 14 h à 16 h 30 ; le '
    || to_char(current_date + 9, 'DD/MM/YYYY') || ' à 10 h, à confirmer auprès du contact', 'lawyer')::text,
  'the page shows the rebuilt slots and the quality of the sender'
);
select is(
  (select count(*)::integer from public.get_sale_accepted_reply_facts(pg_temp.id_9998('1000', 31))),
  0,
  'a caller without the pieces of the sale reads no visit'
);
select ok(
  not has_function_privilege('anon', 'public.get_sale_accepted_reply_facts(uuid)', 'execute')
  and not has_function_privilege('anon', 'app_private.get_sale_accepted_reply_facts(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.get_sale_accepted_reply_facts(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.list_sale_accepted_reply_facts()', 'execute')
  and not has_function_privilege('authenticated', 'public.preview_information_agent_reply_facts(uuid[])', 'execute'),
  'the accesses are unchanged'
);

-- Tout message reçu depuis, dans tout dossier de la vente, retire la visite de la fiche.
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject, body_text,
  question_keys, missing_information, sent_at
) values (
  pg_temp.id_9998('3000', 131), pg_temp.id_9998('1000', 31), '99980000-0000-4000-8000-0000000000a1', 'sent',
  'source_contact', 'contact-131@example.test', 'contact-131@example.test', 'Demande', 'Bonjour, merci de nous transmettre les informations.', array['surface'], array['surface'],
  now() - interval '3 days'
);
create function pg_temp.later_9998(key integer, subject text, body text, case_key integer default 31) returns void
language sql as $$
  insert into public.information_agent_messages (
    id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at,
    provider_message_id, metadata
  ) values (
    pg_temp.id_9998('4000', key), pg_temp.id_9998('2000', 31), pg_temp.id_9998('3000', case_key),
    '99980000-0000-4000-8000-0000000000a1', 'inbound', 'reply', 'received', subject, body, now() - interval '1 day',
    'in-9998-' || key, '{}'
  )
$$;
create function pg_temp.shown_9998(n integer default 31) returns integer language sql as $$
  select count(*)::integer from public.list_sale_accepted_reply_facts() where sale_id = pg_temp.id_9998('1000', n)
$$;
-- Créneaux retirés que l'administration doit vérifier (migration 20270105003410) ; nul : rien à signaler.
create function pg_temp.withdrawn_9998(n integer default 31) returns text language sql as $$
  select value from public.list_information_agent_withdrawn_visits() where sale_id = pg_temp.id_9998('1000', n)
$$;
create function pg_temp.alert_9998() returns text language plpgsql as $$
declare
  v_evaluated jsonb := public.evaluate_information_agent_withdrawn_visits();
begin
  return (v_evaluated ->> 'count') || ' ' || coalesce((
    select alert.status || ' ' || alert.severity || ' ' || (alert.details ->> 'count') || ' ' ||
      (select string_agg(key, ',' order by key) from jsonb_object_keys(alert.details) key)
    from public.operational_alerts alert where alert.alert_key = 'information_agent.visit.withdrawn'), '-');
end;
$$;
select ok(
  has_function_privilege('service_role', fn, 'execute') and not has_function_privilege('authenticated', fn, 'execute')
    and not has_function_privilege('anon', fn, 'execute'), fn || ' is read by the server only')
from unnest(array['public.list_information_agent_withdrawn_visits()',
  'public.evaluate_information_agent_withdrawn_visits(timestamptz)']) fn;
select is(pg_temp.withdrawn_9998(), null, 'a displayed visit is not reported');
select is(pg_temp.alert_9998(), '0 -', 'no alert without a withdrawn visit');
select pg_temp.later_9998(132, 'Re: Demande', 'Bien reçu, merci.');
select is(pg_temp.shown_9998(), 0, 'any later message, even a thank-you, hides the visit published without review');
select is(
  pg_temp.withdrawn_9998(),
  'le ' || to_char(current_date + 5, 'DD/MM/YYYY') || ' de 14 h à 16 h 30 ; le '
    || to_char(current_date + 9, 'DD/MM/YYYY') || ' à 10 h, à confirmer auprès du contact',
  'the withdrawn visit is reported with its rebuilt slots only'
);
select is(pg_temp.alert_9998(), '1 open warning 1 count,oldest_published_at',
  'the alert opens with a number and a date only');
select is(
  (select count(*)::integer from public.preview_information_agent_reply_facts(array[pg_temp.id_9998('5000', 31)])),
  0,
  'the engine reads the same rule'
);
update public.information_agent_fact_candidates
set reviewed_by = '99980000-0000-4000-8000-0000000000a1', reviewed_at = now() where id = pg_temp.id_9998('5000', 31);
select is(pg_temp.shown_9998(), 1, 'a visit a person accepted is shown');
select is(pg_temp.withdrawn_9998(), null, 'a visit a person accepted is not reported');
update public.information_agent_fact_candidates
set reviewed_by = null, reviewed_at = null, message_id = pg_temp.id_9998('4000', 132)
where id = pg_temp.id_9998('5000', 31);
select is(pg_temp.shown_9998(), 1, 'the visit published from the latest message is shown');
update public.information_agent_fact_candidates set message_id = pg_temp.id_9998('4000', 31)
where id = pg_temp.id_9998('5000', 31);
delete from public.information_agent_messages where id = pg_temp.id_9998('4000', 132);
select pg_temp.later_9998(133, 'Re: Demande', 'Bien reçu, merci.', 131);
select is(pg_temp.shown_9998(), 0, 'a later message of another case of the sale counts');
update public.information_agent_messages set received_at = now() - interval '60 hours'
where id = pg_temp.id_9998('4000', 133);
select is(pg_temp.shown_9998(), 1, 'an earlier message leaves it');
delete from public.information_agent_messages where id = pg_temp.id_9998('4000', 133);

-- L'annonce modifiée depuis la publication l'emporte.
update public.auction_sales set visit_dates = '["Visite modifiée"]' where id = pg_temp.id_9998('1000', 31);
select is(pg_temp.shown_9998(), 0, 'new visits in the listing hide the one published without review');
select isnt(pg_temp.withdrawn_9998(), null, 'a visit withdrawn by the listing is reported');
update public.auction_sales set visit_dates = '[]' where id = pg_temp.id_9998('1000', 31);
select is(pg_temp.shown_9998(), 1, 'the same visits in the listing leave it');

-- Visite déjà publiée, puis nouvelle réponse : même table que auto-publication-visit.test.ts, qui lit ces lignes.
select pg_temp.reply_9998(39, 'source_lawyer', 'lawyer', 'visit_information',
  pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00')));
select is(pg_temp.publish_9998(39) ->> 'status', 'published', 'the first visit is published');
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at,
  provider_message_id, metadata
)
select pg_temp.id_9998('4000', 40), mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, 'Bien reçu.',
  now() - interval '1 day', 'in-9998-40', metadata
from public.information_agent_messages where id = pg_temp.id_9998('4000', 39);
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, evidence_excerpt, confidence, status
) values (
  pg_temp.id_9998('5000', 40), pg_temp.id_9998('3000', 39), pg_temp.id_9998('4000', 40), pg_temp.id_9998('1000', 39),
  'visit_information', '{}', 'x', 'x', 0.9, 'pending'
);
create function pg_temp.visit_case_9998(published text, displayed boolean, reply text) returns text[]
language plpgsql as $$
begin
  update public.information_agent_messages
  -- Reçu avant la visite publiée, le message la laisse sur la fiche.
  set received_at = now() - case when displayed then interval '60 hours' else interval '1 day' end
  where id = pg_temp.id_9998('4000', 40);
  update public.information_agent_fact_candidates fact
  set proposed_value = jsonb_build_object('value', 'Visite', 'slots', (
    select jsonb_agg(pg_temp.slot_9998(split_part(slot, ' ', 1)::integer, split_part(slot, ' ', 2)))
    from unnest(string_to_array(case fact.id when pg_temp.id_9998('5000', 39) then published else reply end, ', ')) slot))
  where fact.id in (pg_temp.id_9998('5000', 39), pg_temp.id_9998('5000', 40));
  return app_private.information_agent_auto_publication_visit_blocks(pg_temp.id_9998('5000', 40));
end;
$$;
create temporary table visit_cases_9998 (label text, published text, displayed boolean, reply text, reason text);
insert into visit_cases_9998 values
  ('the same slot, displayed', '5 14:00', true, '5 14:00', 'field_not_empty'),
  ('the same slots on two days, displayed', '5 14:00, 9 10:00', true, '5 14:00, 9 10:00', 'field_not_empty'),
  ('the same slot, no longer displayed', '5 14:00', false, '5 14:00', ''),
  ('another day', '5 14:00', true, '9 10:00', ''),
  ('a displayed slot and another day', '5 14:00', true, '5 14:00, 9 10:00', ''),
  ('another hour the same day', '5 14:00', true, '5 15:00', 'visit_conflict'),
  ('another hour the same day, no longer displayed', '5 14:00', false, '5 15:00', 'visit_conflict'),
  ('one of two slots of a day', '5 14:00, 5 16:00', true, '5 14:00, 9 10:00', 'visit_conflict'),
  ('an hour instead of a range', '5 14:00-16:00', true, '5 14:00', 'visit_conflict');
select is(pg_temp.visit_case_9998(published, displayed, reply), array_remove(array[reason], ''), label)
from visit_cases_9998;
select pg_temp.visit_case_9998('5 14:00', false, '5 14:00');
select is(pg_temp.shown_9998(39), 0, 'the confirmation hides the first visit');
select is(pg_temp.publish_9998(40) ->> 'status', 'published', 'the confirmed visit is published');
select is(pg_temp.shown_9998(39), 1, 'the page shows the confirmed visit once');
select is(pg_temp.withdrawn_9998(39), null, 'the same slots published again leave nothing to report');
update public.information_agent_fact_candidates
set proposed_value = pg_temp.visit_9998(pg_temp.slot_9998(5, '14:00'), pg_temp.slot_9998(9, '10:00'))
where id = pg_temp.id_9998('5000', 39);
select is(pg_temp.withdrawn_9998(39),
  'le ' || to_char(current_date + 9, 'DD/MM/YYYY') || ' à 10 h, à confirmer auprès du contact',
  'only the slots the page no longer shows are reported');
select public.withdraw_sale_accepted_reply_fact('99980000-0000-4000-8000-0000000000a1', pg_temp.id_9998('5000', 39));
select is(pg_temp.withdrawn_9998(39), null, 'a visit a person settled is no longer reported');
select is(pg_temp.shown_9998(39), 1, 'settling it leaves the newer visit on the page');

-- Passée, la visite quitte la fiche d'elle-même ; l'heure est celle du lieu de la vente.
update public.information_agent_fact_candidates
set proposed_value = pg_temp.visit_9998(pg_temp.slot_9998(-2, '14:00'), pg_temp.slot_9998(9, '10:00'))
where id = pg_temp.id_9998('5000', 31);
select is(
  (select value from public.list_sale_accepted_reply_facts() where sale_id = pg_temp.id_9998('1000', 31)),
  'le ' || to_char(current_date + 9, 'DD/MM/YYYY') || ' à 10 h, à confirmer auprès du contact',
  'a past slot is no longer shown'
);
update public.information_agent_fact_candidates
set proposed_value = pg_temp.visit_9998(pg_temp.slot_9998(-2, '14:00')) where id = pg_temp.id_9998('5000', 31);
select is(
  (select count(*)::integer from public.list_sale_accepted_reply_facts() where sale_id = pg_temp.id_9998('1000', 31)),
  0,
  'a visit whose slots are all past is no longer shown'
);
update public.information_agent_fact_candidates
set proposed_value = pg_temp.visit_9998(pg_temp.slot_9998(9, '10:00')) where id = pg_temp.id_9998('5000', 31);
select public.withdraw_sale_accepted_reply_fact('99980000-0000-4000-8000-0000000000a1', pg_temp.id_9998('5000', 31));
select is(
  (select count(*)::integer from public.list_sale_accepted_reply_facts() where sale_id = pg_temp.id_9998('1000', 31)),
  0,
  'an administrator withdraws a visit published without review'
);

select * from finish();
rollback;
