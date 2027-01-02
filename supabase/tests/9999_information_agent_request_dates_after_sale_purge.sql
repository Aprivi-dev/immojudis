-- Demandes de l'agent d'information à la purge d'une vente (20270107000200) : une demande envoyée, ou peut-être partie, reste 90 ou
-- 183 jours sans son contenu ; les autres partent avec la vente, et une opposition possible jamais relue est enregistrée,
-- avec une demande de droits. Le reste de la purge est couvert par 320, 389 et 972.
begin;

select plan(48);

create function pg_temp.id_9999(p_kind integer, p_n integer) returns uuid language sql immutable as
  $$ select ('99997000-' || p_kind || '000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.mission(p_n integer) returns public.information_agent_missions language sql stable as
  $$ select mission from public.information_agent_missions mission where mission.id = pg_temp.id_9999(2, p_n) $$;
create function pg_temp.counter(p_key text) returns integer language sql volatile as
  $$ select (public.information_agent_autopilot_stats(now()) ->> p_key)::integer $$;

insert into auth.users (id) values (pg_temp.id_9999(0, 1));
-- 1 : à purger. 2 : à venir.
insert into public.auction_sales (id, source_name, source_url, status, starting_price_eur, sale_date) values
  (pg_temp.id_9999(1, 1), 'request-dates', 'https://example.test/request-dates/1', 'upcoming', 10000, '2000-01-02 12:00Z'),
  (pg_temp.id_9999(1, 2), 'request-dates', 'https://example.test/request-dates/2', 'upcoming', 10000, now() + interval '30 days');

insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text, question_keys,
  missing_information, sent_at, replied_at
) values (
  pg_temp.id_9999(3, 1), pg_temp.id_9999(1, 1), pg_temp.id_9999(0, 1), 'replied', 'sent-9999@example.test',
  'sent-9999@example.test', 'Dossier de test', 'Merci de transmettre les informations du dossier.', array['documents'],
  array['documents'], now() - interval '20 days', now() - interval '10 days'
), (
  pg_temp.id_9999(3, 2), pg_temp.id_9999(1, 1), pg_temp.id_9999(0, 1), 'replied', 'awaiting-9999@example.test',
  'awaiting-9999@example.test', 'Dossier de test', 'Merci de transmettre les informations du dossier.', array['documents'],
  array['documents'], now() - interval '20 days', now() - interval '5 days'
);

-- 1 : envoyée, réponse. 2 : brouillon. 3 : échec certain. 4 : à vérifier. 5 : envoyée, adresse en rebond définitif ensuite.
-- 6 : jointe au dossier de la 1, jamais envoyée. 7 : simulation. 8 : envoyée, autre vente, opposé ensuite.
-- 9 : à vérifier, sans vente, avec son contenu. 10 : en cours d'envoi, sans résultat, adresse en rebond définitif ensuite.
-- 11 : envoyée, opposé ensuite. 12 : greffe. 13 à 15 et 17 à 19 : réponse à relire ; 14 : déjà opposé, demande
-- d'accès ouverte ; 15 : enregistrements refusés ; 17 : aucun message ; 18 : aucun message marqué ; 19 : demande d'effacement ouverte.
-- 16 : envoyée à l'adresse propre d'un cabinet.
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_kind, recipient_name, recipient_email, recipient_identity_keys, reply_to_email,
  subject, body_text, question_keys, missing_information, sale_snapshot, approved_message_sha256, privacy_version,
  provider_message_id, failure_reason, approved_at, sent_at, replied_at, metadata
)
select pg_temp.id_9999(2, n), pg_temp.id_9999(0, 1), pg_temp.id_9999(1, sale), case when n in (1, 6) then pg_temp.id_9999(3, 1) when n = 13 then pg_temp.id_9999(3, 2) end,
       status, 'source_lawyer', 'Me Exemple Test', case when n = 16 then 'contact@cabinet-9999.test' else address || '-9999@example.test' end,
       case when n in (4, 16) then '{}' else array['lawyer|ville|' || lower(address)] end,
       'dossier@example.test', 'Objet de la demande', 'Merci de transmettre les informations du dossier.', array['documents'],
       array['documents'], '{"city": "Ville"}', repeat('a', 64), 'pgtap-9999', case when sent is not null then 'message-9999-' || n end,
       'Motif', now() - approved, now() - sent, now() - replied, metadata
  from (values
    (1, 1, 'replied', 'sent', interval '20 days', interval '20 days', interval '12 days',
      '{"trigger": "autopilot", "inventory": [{"key": "documents"}], "announced_reply_pause_days": 7,
        "reply_pause_days": 90, "follows_silence": true}'::jsonb),
    (2, 1, 'draft', 'draft', null, null, null, '{}'),
    (3, 1, 'failed', 'failed', interval '20 days', null, null, '{}'),
    (4, 1, 'failed', 'unverified', interval '1 minute', null, null, '{"send_outcome": "unverified", "trigger": "manual"}'),
    (5, 1, 'sent', 'bounced', interval '30 days', interval '30 days', null, '{}'),
    (6, 1, 'replied', 'joined', null, null, interval '12 days', '{}'),
    (7, 1, 'draft', 'simulated', null, null, null, '{"trigger": "autopilot", "autopilot_simulated": true}'),
    (8, 2, 'sent', 'other', interval '30 days', interval '30 days', null, '{}'),
    (9, null, 'failed', 'merged', interval '200 days', null, null, '{"send_outcome": "unverified"}'),
    (10, 1, 'sending', 'sending', interval '2 hours', null, null, '{"trigger": "manual"}'),
    (11, 1, 'sent', 'opposed', interval '30 days', interval '30 days', null, '{}'),
    (12, 1, 'sent', 'court', interval '30 days', interval '30 days', null,
      '{"address_origin": "court_registry_fallback", "court_registry_fallback": {"court_code": "tj-9999"}}'),
    (13, 1, 'replied', 'Awaiting', interval '20 days', interval '20 days', interval '5 days', '{"reply_awaits_review": true}'),
    (14, 1, 'replied', 'known', interval '20 days', interval '20 days', interval '5 days', '{"reply_awaits_review": true}'),
    (15, 1, 'replied', 'refused', interval '20 days', interval '20 days', interval '5 days',
      '{"reply_awaits_review": true, "reply_pause_days": 90}'),
    (17, 1, 'replied', 'silent', interval '60 days', interval '60 days', interval '50 days', '{"reply_awaits_review": true}'),
    (18, 1, 'replied', 'unmarked', interval '20 days', interval '20 days', interval '5 days', '{"reply_awaits_review": true}'),
    (19, 1, 'replied', 'erasing', interval '20 days', interval '20 days', interval '5 days', '{"reply_awaits_review": true}'),
    (16, 1, 'sent', 'firm', interval '1 day', interval '1 day', null, '{}')
  ) as request(n, sale, status, address, approved, sent, replied, metadata);

insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text
)
select pg_temp.id_9999(4, n), pg_temp.id_9999(2, n), case when n = 1 then pg_temp.id_9999(3, 1) end, pg_temp.id_9999(0, 1),
       'inbound', 'reply', 'received', 'Re: demande', 'Texte de la réponse.'
  from unnest(array[1, 5]) as n;
insert into public.information_agent_messages (
  mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at, sent_at, metadata
)
select pg_temp.id_9999(2, n), case when n = 13 then pg_temp.id_9999(3, 2) end, pg_temp.id_9999(0, 1), direction, kind, status,
       'Re: demande', body, now() - received, now() - sent, metadata
  from (values
    (13, 'inbound', 'reply', 'received', 'Message déjà traité.', interval '8 days', null::interval,
      '{"inbound_processing": {"status": "review", "reason": "possible_opposition"}, "admin_handled_at": "2000-01-01T00:00:00Z"}'::jsonb),
    (13, 'inbound', 'reply', 'received', 'Supprimez mes données.', interval '6 days', null,
      '{"inbound_processing": {"status": "review", "reason": "possible_opposition"}}'),
    (13, 'inbound', 'reply', 'received', 'Ne m''écrivez plus.', interval '7 days', null,
      '{"inbound_processing": {"status": "review", "reason": "possible_opposition"}}'),
    (13, 'inbound', 'reply', 'received', 'Pièce à vérifier.', interval '5 days 1 hour', null,
      '{"inbound_processing": {"status": "review", "reason": "candidate_or_attachment_review"}}'),
    (13, 'inbound', 'reply', 'received', 'Bonne journée.', interval '5 days', null, '{"inbound_processing": {"status": "completed"}}'),
    (13, 'outbound', 'followup', 'sent', 'Message envoyé ensuite.', null, interval '4 days', '{}'),
    (14, 'inbound', 'reply', 'received', repeat('x', 5000), interval '6 days', null,
      '{"inbound_processing": {"status": "review", "reason": "possible_opposition"}}'),
    (14, 'inbound', 'reply', 'received', repeat('y', 5000), interval '5 days', null,
      '{"inbound_processing": {"status": "review", "reason": "possible_opposition"}}'),
    (18, 'inbound', 'reply', 'received', 'Premier message.', interval '6 days', null, '{}'),
    (18, 'inbound', 'reply', 'received', repeat('z', 5000), interval '5 days', null, '{}')
  ) as exchanged(n, direction, kind, status, body, received, sent, metadata);
insert into public.information_agent_case_subscribers (case_id, user_id, mission_id, requested_question_keys)
values (pg_temp.id_9999(3, 1), pg_temp.id_9999(0, 1), pg_temp.id_9999(2, 1), array['documents']);
insert into public.information_agent_evidence_assets (
  id, case_id, message_id, sale_id, storage_bucket, storage_path, original_filename, mime_type, size_bytes, sha256
) values (
  pg_temp.id_9999(5, 1), pg_temp.id_9999(3, 1), pg_temp.id_9999(4, 1), pg_temp.id_9999(1, 1), 'information-agent-evidence',
  'pgtap-9999/piece.pdf', 'piece.pdf', 'application/pdf', 10, repeat('b', 64)
);
-- Adresse relevée il y a plus de 21 jours, utilisée par la demande 1.
insert into public.information_agent_contacts (sale_id, scope_sale_id, email, created_at)
values (pg_temp.id_9999(1, 1), pg_temp.id_9999(1, 1), 'sent-9999@example.test', now() - interval '40 days');
insert into public.information_agent_contacts (email, opposition_status, opposed_at) values
  ('opposed-9999@example.test', 'opposed', now()), ('other-9999@example.test', 'opposed', now()),
  ('known-9999@example.test', 'opposed', now() - interval '400 days');
insert into public.information_agent_contacts (email, bounce_status) values
  ('bounced-9999@example.test', 'permanent'), ('sending-9999@example.test', 'permanent');
create function pg_temp.refuse_contact() returns trigger language plpgsql as
  $$ begin raise exception using errcode = '23514', message = 'Refused by the test.'; end $$;
create trigger refuse_contact_9999 before insert on public.information_agent_contacts
  for each row when (new.email = 'refused-9999@example.test') execute function pg_temp.refuse_contact();
create trigger refuse_request_9999 before insert on public.data_subject_requests
  for each row when (new.requester_email = 'refused-9999@example.test') execute function pg_temp.refuse_contact();
insert into public.data_subject_requests (requester_email, request_type, status, identity_status)
values
  ('Known-9999@example.test', 'access', 'in_review', 'verified'), ('Erasing-9999@example.test', 'erasure', 'in_review', 'verified');

select is(pg_temp.counter('unverified_open'), 2, 'before the purge, both unverified sends are open');
select is(pg_temp.counter('stuck_sending'), 1, 'and so is the send without a result');
create temp table sends_before as select pg_temp.counter('sent_last_hour_total') as n;

-- Mêmes verrous que la purge, pris en attendant : une tâche planifiée de la base de test ne la fait pas rendre « busy ».
select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1', 0));
lock table public.auction_sales in share row exclusive mode;
set local role service_role;
select is(
  public.purge_expired_auction_sales('2000-01-03 12:00Z', 25), '{"deleted": 1, "remaining": 0, "busy": false}'::jsonb,
  'the sale is purged by the service role, whatever the state of the recipients'
);
reset role;

-- Ce qui reste ------------------------------------------------------------------------------------------------------------
select is(
  (select array_agg(mission.id order by mission.id) from public.information_agent_missions mission where mission.user_id = pg_temp.id_9999(0, 1)),
  (select array_agg(pg_temp.id_9999(2, n) order by n) from unnest(array[1, 4, 5, 8, 9, 10, 15, 16]) as n),
  'sent, sending and unverified requests stay; drafts, failures, joined, court registry and opposed ones leave with the sale'
);
select is(
  (select to_jsonb(m) - array['id', 'user_id', 'created_at', 'updated_at', 'contribution_token_version', 'ai_disclosure_version']
     from pg_temp.mission(1) m),
  jsonb_build_object(
    'recipient_email', 'sent-9999@example.test', 'recipient_identity_keys', array['lawyer|ville|sent'],
    'recipient_kind', 'source_lawyer', 'status', 'replied', 'privacy_version', 'pgtap-9999',
    'approved_at', now() - interval '20 days', 'sent_at', now() - interval '20 days', 'replied_at', now() - interval '10 days',
    'metadata', '{"reply_pause_days": 90, "follows_silence": true}'::jsonb,
    'sale_id', null, 'case_id', null, 'recipient_name', null, 'reply_to_email', null, 'share_requester_email', false,
    'subject', 'Demande vidée', 'body_text', 'Contenu supprimé avec la vente.', 'question_keys', array['removed'],
    'missing_information', '{}'::text[], 'sale_snapshot', '{}'::jsonb, 'approved_message_sha256', null, 'followup_count', 0,
    'last_followup_at', null, 'completed_at', null, 'provider_message_id', null, 'failure_reason', null
  ),
  'a sent request keeps its recipient, its dates and the latest reply of its case, and nothing else'
);
select is(
  (select row(m.status, m.metadata, m.approved_at, m.sent_at)::text from pg_temp.mission(4) m),
  row('failed', '{"send_outcome": "unverified"}'::jsonb, now() - interval '1 minute', null::timestamptz)::text,
  'an unverified send keeps its mark'
);
select ok(
  (select bool_and(app_private.information_agent_mission_is_emptied(mission)) from public.information_agent_missions mission
    where mission.id in (pg_temp.id_9999(2, 1), pg_temp.id_9999(2, 4), pg_temp.id_9999(2, 5), pg_temp.id_9999(2, 10),
                         pg_temp.id_9999(2, 15), pg_temp.id_9999(2, 16))),
  'the kept requests are emptied, those of the bounced addresses too'
);
select ok(
  (select count(*) = 2 and bool_and(mission.subject = 'Objet de la demande') from public.information_agent_missions mission
    where mission.id in (pg_temp.id_9999(2, 8), pg_temp.id_9999(2, 9))
      and not app_private.information_agent_mission_is_emptied(mission)),
  'the request of another sale and the one that had no sale keep their content'
);
select is(
  (select count(*)::integer from public.information_agent_messages where user_id = pg_temp.id_9999(0, 1))
    + (select count(*)::integer from public.information_agent_cases where created_by = pg_temp.id_9999(0, 1))
    + (select count(*)::integer from public.information_agent_case_subscribers where user_id = pg_temp.id_9999(0, 1)),
  0, 'messages, case and subscription leave with the sale'
);

-- Réponse jamais relue : opposition enregistrée ----------------------------------------------------------------------------------
select is(
  (select row(contact.email, contact.opposed_at, contact.metadata, contact.identity_keys)::text from public.information_agent_contacts contact
    where contact.normalized_email = 'awaiting-9999@example.test' and contact.opposition_status = 'opposed'),
  row('Awaiting-9999@example.test', now() - interval '5 days', '{"opposition_reason": "unreviewed_reply_at_sale_purge"}'::jsonb,
      array['lawyer|ville|awaiting'])::text,
  'a possible objection nobody reviewed is recorded for the address, at the date of the reply, with its reason'
);
select ok(
  app_private.information_agent_identity_is_blocked(array['lawyer|ville|awaiting']), 'and for the identity of the recipient'
);
select is(
  (select row(contact.opposed_at, contact.metadata)::text from public.information_agent_contacts contact
    where contact.normalized_email = 'known-9999@example.test'),
  row(now() - interval '400 days', '{}'::jsonb)::text, 'an earlier objection keeps its date and its lack of reason'
);
select is(
  (pg_temp.mission(15)).metadata, '{"reply_pause_days": 90, "reply_awaits_review": true}'::jsonb,
  'an objection and a privacy request that cannot be recorded do not stop the purge: the emptied request still awaits its review'
);
select is(
  (select row(request.user_id, request.request_type, request.status, request.identity_status, request.submitted_at, request.due_at,
              request.metadata)::text
     from public.data_subject_requests request where request.requester_email = 'awaiting-9999@example.test'),
  row(null::uuid, 'objection', 'received', 'additional_verification_required', now() - interval '5 days',
      now() - interval '5 days' + interval '1 month',
      '{"source": "information_agent_professional_link", "origin": "unreviewed_reply_at_sale_purge"}'::jsonb)::text,
  'a privacy request is filed too, due one month after the reply'
);
select is(
  (select request.message from public.data_subject_requests request where request.requester_email = 'awaiting-9999@example.test'),
  E'Ne m''écrivez plus.\n\nSupprimez mes données.', 'with every message awaiting this review, oldest first, and not the later ordinary ones'
);
select is(
  (select request.message from public.data_subject_requests request where request.requester_email = 'unmarked-9999@example.test'),
  repeat('z', 4000), 'without any, with the last message received, cut at 4000 characters'
);
select is(
  (select array_agg(request.request_type || ':' || coalesce(request.message, '-') order by request.request_type)
     from public.data_subject_requests request where lower(request.requester_email) = 'known-9999@example.test'),
  array['access:-', 'objection:' || repeat('x', 1999) || E'\n\n' || repeat('y', 1999)],
  'an open access request does not prevent it, and two long messages share the 4000 characters'
);
select is(
  (select array_agg(request.request_type) from public.data_subject_requests request
    where lower(request.requester_email) = 'erasing-9999@example.test'),
  array['erasure'], 'an open erasure request does'
);
select ok(
  app_private.information_agent_recipient_is_opposed('erasing-9999@example.test', '{}'), 'but the objection is still recorded'
);
select is(
  (select array_agg(coalesce(request.message, '-')) from public.data_subject_requests request
    where request.requester_email = 'silent-9999@example.test'),
  array['-'], 'without a message, it is filed without a text'
);
select is(
  (select count(*)::integer from public.data_subject_requests where requester_email = 'refused-9999@example.test'), 0,
  'a refused one is not filed'
);
select ok(
  (public.evaluate_privacy_request_health(now()) ->> 'overdue')::integer >= 1, 'a reply older than a month counts as overdue'
);

-- Les autres effets de la purge ---------------------------------------------------------------------------------------------
select is(
  (select array_agg(source_url) from public.auction_sales where source_name = 'request-dates'),
  array['https://example.test/request-dates/2'], 'only the past sale is deleted'
);
select is(
  (select count(*)::integer from public.sale_retention_storage_queue where object_path = 'pgtap-9999/piece.pdf'),
  1, 'the received file is queued for deletion'
);
select is(
  (select sale_date from public.auction_sale_retention_tombstones where source_url = 'https://example.test/request-dates/1'),
  '2000-01-02 12:00Z'::timestamptz, 'the listing keeps its retention trace'
);
select is(
  (select count(*)::integer from public.auction_sale_outcome_bridges
    where source_url_snapshot = 'https://example.test/request-dates/1' and auction_sale_id is null),
  1, 'the statistical archive is kept'
);

-- Purge rejouée -------------------------------------------------------------------------------------------------------------
create temp table kept_before as select mission from public.information_agent_missions mission;
select is(
  public.purge_expired_auction_sales('2000-01-03 12:00Z', 25), '{"deleted": 0, "remaining": 0, "busy": false}'::jsonb,
  'a second pass deletes nothing'
);
select is_empty(
  'select mission from kept_before except select mission from public.information_agent_missions mission',
  'and leaves the emptied requests as they are'
);

-- Compteurs, alertes et garde -------------------------------------------------------------------------------------------------
select is(pg_temp.counter('unverified_open'), 1, 'an emptied request no longer stops the autopilot; the one without a sale still does');
select is(
  (select row(m.status, m.metadata, m.approved_at, m.sent_at)::text from pg_temp.mission(10) m),
  row('sending', '{}'::jsonb, now() - interval '2 hours', null::timestamptz)::text, 'a send without a result keeps its status and its date'
);
select is(
  array[
    pg_temp.counter('stuck_sending'),
    (public.evaluate_information_agent_health(now()) ->> 'stuck_missions')::integer,
    (public.evaluate_information_agent_health(now()) ->> 'unverified_sends')::integer
  ],
  array[0, 0, 1], 'nor does it keep the alerts open, unverified or stuck'
);
select is(pg_temp.counter('sent_last_hour_total'), (select n from sends_before), 'it still counts in the sending caps');
select throws_ok(
  $$ update public.information_agent_missions set sale_id = null where id = pg_temp.id_9999(2, 8) $$, '23514',
  'Information-agent contact is opposed or permanently bounced.', 'a request with its content keeps the contact guard'
);
select throws_ok(
  $$ update public.information_agent_missions set status = 'sending' where id = pg_temp.id_9999(2, 1);
     update public.information_agent_missions set status = 'draft' where id = pg_temp.id_9999(2, 5);
     update public.information_agent_missions set status = 'sending' where id = pg_temp.id_9999(2, 5) $$, '23514',
  'Information-agent contact is opposed or permanently bounced.', 'an emptied request cannot be sent to an opposed recipient'
);
select throws_ok(
  $$ update public.information_agent_missions set recipient_email = 'other-9999@example.test' where id = pg_temp.id_9999(2, 5) $$,
  '23514', 'Information-agent contact is opposed or permanently bounced.', 'nor change to another opposed recipient'
);

-- Durée ---------------------------------------------------------------------------------------------------------------------
-- La 1 compte depuis la réponse (10 jours), la 4 depuis l'approbation (1 minute), la 5 depuis l'envoi (30 jours).
create function pg_temp.left_after(p_age interval) returns integer[] language plpgsql as $$
begin
  perform app_private.purge_information_agent_data(now() + p_age);
  return (select coalesce(array_agg(n order by n), '{}') from unnest(array[1, 4, 5, 8]) as n where (pg_temp.mission(n)).id is null);
end $$;
select lives_ok($$ select app_private.purge_information_agent_data(now()) $$, 'the weekly purge runs');
select is(
  (select count(*)::integer from public.information_agent_contacts where scope_sale_id = pg_temp.id_9999(1, 1)),
  0, 'an emptied request does not keep the collected address of the sale'
);
select is(
  (pg_temp.mission(9)).id, pg_temp.id_9999(2, 9), 'approved 200 days ago, a request with its content does not follow these durations'
);
select is(pg_temp.left_after(interval '79 days'), '{}'::integer[], 'an answered request stays 89 days after the reply');
select is(pg_temp.left_after(interval '80 days'), array[1], 'and leaves at 90 days; one without a reply stays');
select is(pg_temp.left_after(interval '152 days'), array[1], 'a request without a reply stays 182 days after it was sent');
select is(
  pg_temp.left_after(interval '153 days'), array[1, 5],
  'and leaves at 183 days; one approved later stays, and one with its content keeps its twelve months'
);

-- Opposition après la purge ---------------------------------------------------------------------------------------------------
create function pg_temp.emptied_left() returns integer[] language sql volatile as $$
  select coalesce(array_agg(n order by n), '{}') from unnest(array[4, 8, 10, 16]) as n where (pg_temp.mission(n)).id is not null
$$;
select is(pg_temp.emptied_left(), array[4, 8, 10, 16], 'three emptied requests and one with its content are left');
insert into public.information_agent_contacts (email, opposition_status, opposed_at) values ('unverified-9999@example.test', 'opposed', now());
select is(pg_temp.emptied_left(), array[8, 10, 16], 'an objection by address deletes the emptied request');
insert into public.information_agent_identity_oppositions (identity_key) values ('lawyer|ville|sending');
select is(pg_temp.emptied_left(), array[8, 16], 'so does one by identity, and a request with its content stays');
insert into public.information_agent_identity_oppositions (identity_key) values ('structure|domain|cabinet-9999.test');
select is(pg_temp.emptied_left(), array[8], 'so does one by structure');

-- Droits --------------------------------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'app_private.retire_information_agent_missions_of_sale(uuid)', 'execute')
  and not has_function_privilege('anon', 'app_private.retire_information_agent_missions_of_sale(uuid)', 'execute')
  and has_function_privilege('service_role', 'app_private.retire_information_agent_missions_of_sale(uuid)', 'execute'),
  'only the service role can empty the requests of a sale'
);
select is(
  (select count(*)::integer from pg_proc
    where oid in (
      'app_private.information_agent_emptied_body()'::regprocedure,
      'app_private.information_agent_unreviewed_reply_text(uuid, uuid)'::regprocedure,
      'app_private.information_agent_mission_is_emptied(public.information_agent_missions)'::regprocedure,
      'app_private.information_agent_recipient_is_opposed(text, text[])'::regprocedure,
      'app_private.forget_emptied_information_agent_missions_of_opposed()'::regprocedure
    ) and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))),
  0, 'browser clients cannot call the helpers'
);

select * from finish();
rollback;
