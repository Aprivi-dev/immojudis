-- 20270101100000 : sonde automatique d'aller-retour, reprise des messages sans jeton, alertes de blocage et d'attente.
-- Une sonde n'est une preuve qu'une fois reçue, une seule fois, avant son échéance ; elle ouvre alors le mode réel.
-- Une réponse rattachée par l'adresse de son expéditeur ne prouve pas l'adresse à jeton. Les alertes ne portent que
-- des nombres, des dates et des codes.
begin;

select plan(53);

-- Droits -----------------------------------------------------------------------------------------------------------
select ok(
  not has_table_privilege('anon', 'public.information_agent_roundtrip_probes', 'select')
  and not has_table_privilege('authenticated', 'public.information_agent_roundtrip_probes', 'select')
  and has_table_privilege('service_role', 'public.information_agent_roundtrip_probes', 'select'),
  'only the server reads the probes'
);
select ok(
  not has_table_privilege('service_role', 'public.information_agent_roundtrip_probes', 'insert, update, delete'),
  'even the server cannot write a proof outside the functions'
);
select is(
  (select count(*) from unnest(array[
    'public.claim_information_agent_roundtrip_probe(timestamptz)',
    'public.prove_information_agent_roundtrip_probe(bigint, text, timestamptz)',
    'public.refuse_information_agent_roundtrip_probe(bigint, text)',
    'public.sync_information_agent_autopilot_blocked_alert(boolean, jsonb)',
    'public.information_agent_replies_waiting_review()',
    'public.evaluate_information_agent_followup_health(timestamptz)'
  ]) as fn
  where has_function_privilege('anon', fn, 'execute')
     or has_function_privilege('authenticated', fn, 'execute')
     or not has_function_privilege('service_role', fn, 'execute')),
  0::bigint,
  'the new functions are reachable by the server only'
);

-- Sonde ------------------------------------------------------------------------------------------------------------
update public.information_agent_operations
set inbound_roundtrip_verified_at = null, inbound_roundtrip_proved_at = null, inbound_roundtrip_proved_case_id = null
where singleton;
create temporary table claimed on commit drop as
select 'first'::text as label, probe.*
from public.claim_information_agent_roundtrip_probe(now() - interval '3 days') probe;

select is(
  (select expires_at from claimed), now() - interval '3 days' + interval '2 hours', 'a probe expires after two hours'
);
select is(
  (select count(*) from public.claim_information_agent_roundtrip_probe(now() - interval '3 days' + interval '23 hours')),
  0::bigint, 'no second probe within 24 hours'
);
select is(
  (select count(*) from public.information_agent_roundtrip_proof(now())), 0::bigint,
  'a probe sent and not received proves nothing'
);
select throws_ok(
  format('select public.prove_information_agent_roundtrip_probe(%s, %L, %L)', (select probe_id from claimed), ' ',
    now() - interval '3 days' + interval '1 minute'),
  '22023', null, 'no proof without a received message'
);
select is(
  public.prove_information_agent_roundtrip_probe(
    (select probe_id from claimed), 'probe-952-late', now() - interval '3 days' + interval '121 minutes'),
  false, 'a probe received after its deadline proves nothing'
);
select is(
  public.prove_information_agent_roundtrip_probe(-1, 'probe-952-unknown', now()), false,
  'an unknown probe proves nothing'
);
select throws_ok(
  format('select public.refuse_information_agent_roundtrip_probe(%s, %L)', (select probe_id from claimed), 'me@example.test'),
  '23514', null, 'a refusal is one of the known codes'
);
select public.refuse_information_agent_roundtrip_probe((select probe_id from claimed), 'sender_not_authenticated');

-- Alerte de la sonde non revenue.
update public.information_agent_autopilot_settings
set mode = 'simulation', simulation_started_at = now() - interval '8 days', auto_stopped_at = null, paused_until = null
where singleton;
delete from public.operational_alerts where alert_key like 'information_agent.%';
create function pg_temp.alert(p_key text) returns text language sql as $$
  select status || '/' || severity || '/' || (inactive_since is null)::text
  from public.operational_alerts where alert_key = p_key
$$;
select public.evaluate_information_agent_followup_health(now() - interval '3 days' + interval '119 minutes');
select is(
  pg_temp.alert('information_agent.roundtrip.missing'), null, 'no alert while the probe can still come back'
);
select public.evaluate_information_agent_followup_health(now() - interval '3 days' + interval '121 minutes');
select is(
  pg_temp.alert('information_agent.roundtrip.missing'), 'open/critical/true',
  'a probe not back within two hours opens a critical alert'
);
select is(
  (select details ->> 'reason' from public.operational_alerts where alert_key = 'information_agent.roundtrip.missing'),
  'sender_not_authenticated', 'the alert says why the probe was refused'
);
select ok(
  (select details ->> 'explanation' like '%authentification%' from public.operational_alerts
   where alert_key = 'information_agent.roundtrip.missing'),
  'and explains it in plain words'
);
select lives_ok(
  format('select public.refuse_information_agent_roundtrip_probe(%s, %L)', (select probe_id from claimed), 'sender_authentication_missing'),
  'a message without any authentication verdict has its own code'
);
select is(
  public.evaluate_information_agent_followup_health(now() + interval '4 days' - interval '1 minute') -> 'roundtrip_probe_missing',
  'true'::jsonb, 'the probe is still missing just before seven days'
);
select is(
  public.evaluate_information_agent_followup_health(now() + interval '4 days' + interval '1 minute') -> 'roundtrip_probe_missing',
  'false'::jsonb, 'without a new probe for seven days (sending closed on purpose), the old one says nothing'
);

insert into claimed
select 'second', probe.* from public.claim_information_agent_roundtrip_probe(now() - interval '1 day') probe;
select is((select count(*) from claimed), 2::bigint, 'a new probe leaves after 24 hours');
select public.evaluate_information_agent_followup_health(now() - interval '1 day' + interval '5 minutes');
select is(
  pg_temp.alert('information_agent.roundtrip.missing'), 'open/critical/true',
  'the next probe still in flight does not close the alert'
);
select is(
  public.prove_information_agent_roundtrip_probe(
    (select probe_id from claimed where label = 'second'), 'probe-952-ok', now() - interval '1 day' + interval '6 minutes'),
  true, 'a probe received in time is the proof'
);
select is(
  public.prove_information_agent_roundtrip_probe(
    (select probe_id from claimed where label = 'second'), 'probe-952-replay', now() - interval '1 day' + interval '7 minutes'),
  false, 'a replayed probe writes nothing'
);
select public.refuse_information_agent_roundtrip_probe((select probe_id from claimed where label = 'second'), 'expired');
select is(
  (select proven_email_id || '/' || coalesce(refusal_code, 'none') from public.information_agent_roundtrip_probes
   where id = (select probe_id from claimed where label = 'second')),
  'probe-952-ok/none', 'neither a replay nor a late refusal changes the proof'
);
select is(
  (select source from public.information_agent_roundtrip_proof(now())), 'probe', 'the received probe is the latest proof'
);
select public.evaluate_information_agent_followup_health(now());
select is(
  pg_temp.alert('information_agent.roundtrip.missing'), 'open/critical/false',
  'a proof makes the alert inactive (it resolves after two clear hours)'
);
update public.information_agent_autopilot_settings set mode = 'off', simulation_started_at = null where singleton;
update public.information_agent_roundtrip_probes set proven_at = null, proven_email_id = null;
select is(
  public.evaluate_information_agent_followup_health(now()) -> 'roundtrip_probe_missing', 'false'::jsonb,
  'a pilot switched off sends no probe: nothing is missing'
);
update public.information_agent_roundtrip_probes
set proven_at = now() - interval '1 day', proven_email_id = 'probe-952-ok'
where id = (select probe_id from claimed where label = 'second');

-- Conservation : 90 jours, par la purge hebdomadaire.
insert into public.information_agent_roundtrip_probes (sent_at, expires_at) values
  (now() - interval '91 days', now() - interval '91 days' + interval '2 hours'),
  (now() - interval '89 days', now() - interval '89 days' + interval '2 hours');
select public.purge_information_agent_autopilot(now());
select is(
  (select count(*) from public.information_agent_roundtrip_probes where sent_at < now() - interval '80 days'),
  1::bigint, 'the weekly purge removes the probes older than 90 days, only them'
);

-- Mode réel : la sonde reçue suffit au garde de la base ---------------------------------------------------------------
insert into auth.users (id) values ('95200000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('95200000-0000-4000-8000-0000000000a1', 'autopilot-952@example.test', 'admin')
on conflict (user_id) do update set user_role = excluded.user_role;
select set_config('request.jwt.claims', '{"sub":"95200000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}', true);
update public.information_agent_autopilot_settings
set mode = 'simulation', simulation_started_at = now() - interval '8 days' where singleton;
select public.attest_information_agent_aipd('AIPD-952', 'AIPD signée pour le test');
insert into public.email_send_log (resend_email_id, template_key, category, mode, to_address, status)
select '952-manual-' || n, 'agent_request', 'agent', 'manual', 'avocat' || n || '@cabinet-952.example', 'delivered'
from generate_series(1, 15) as n;
create temporary table before_probe on commit drop as
select public.information_agent_indicators(now() - interval '30 days', now()) as indicators,
       public.information_agent_autopilot_stats(now()) as stats;
insert into public.email_send_log (resend_email_id, template_key, category, mode, to_address, status)
values ('952-probe', 'agent_roundtrip_probe', 'agent', 'internal', 'enquete+sonde@reponses.example.test', 'delivered');
select ok(
  (select indicators = public.information_agent_indicators(now() - interval '30 days', now())
      and stats = public.information_agent_autopilot_stats(now()) from before_probe),
  'a probe counts neither in the indicators nor in the counters behind the caps'
);
select is(
  (select mode from public.set_information_agent_autopilot_mode('live', 'Passage en réel, sonde reçue')), 'live',
  'the real mode is accepted on a received probe'
);
select ok(
  exists (
    select 1 from public.information_agent_autopilot_events
    where kind = 'mode_changed' and after_values -> 'roundtrip_proof' ->> 'source' = 'probe'
  ),
  'the journal records that the probe was the proof'
);

-- Réponse rattachée par l'adresse de son expéditeur, et relectures en attente -------------------------------------------
insert into public.tribunals (code, canonical_name, department, city)
values ('T952', 'Tribunal de test 952', '33', 'Bordeaux');
insert into public.auction_sales (id, source_name, source_url, status, tribunal_code, sale_date) values
  ('95200000-1000-4000-8000-000000000001', 'followup-pgtap', 'https://example.test/952', 'upcoming', 'T952',
   now() + interval '30 days');
insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_email, normalized_recipient_email, subject, body_text, question_keys, missing_information, sent_at
) values (
  '95200000-3000-4000-8000-0000000000c1', '95200000-1000-4000-8000-000000000001', '95200000-0000-4000-8000-0000000000a1',
  'review', 'me.martin@cabinet-952.example', 'me.martin@cabinet-952.example', 'Demande de pièces',
  'Demande de pièces de plus de vingt caractères.', array['documents'], array['documents'], now() - interval '10 days'
);
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys, missing_information, privacy_version
) values (
  '95200000-3000-4000-8000-0000000000d1', '95200000-0000-4000-8000-0000000000a1', '95200000-1000-4000-8000-000000000001',
  '95200000-3000-4000-8000-0000000000c1', 'sent', 'me.martin@cabinet-952.example', 'Demande de pièces',
  'Demande de pièces de plus de vingt caractères.', array['documents'], array['documents'], '952-pgtap'
);
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at, provider_message_id, metadata
) values (
  '95200000-4000-4000-8000-000000000001', '95200000-3000-4000-8000-0000000000d1', '95200000-3000-4000-8000-0000000000c1',
  '95200000-0000-4000-8000-0000000000a1', 'inbound', 'reply', 'received', 'Re: Demande de pièces', 'Réponse de test.',
  now() - interval '47 hours', 'provider-952-1',
  '{"imported_manually": false, "channel": "email_without_token", "inbound_processing": {"status": "review", "reason": "candidate_or_attachment_review"}, "sender_authentication": {"status": "pass"}, "sender_matches_recipient": true}'
);
select is(
  (select count(*) from public.information_agent_roundtrip_reply_proofs(now())), 0::bigint,
  'a reply attached by its sender address does not prove the token address'
);
-- Attestation manuelle : mêmes conditions, plus ses exigences propres.
insert into public.information_agent_internal_domains (domain) values ('cabinet-952.example');
update public.information_agent_messages set received_at = now() - interval '1 hour'
where id = '95200000-4000-4000-8000-000000000001';
select throws_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000a1')$$,
  '55000', null, 'a reply without the token cannot be attested as a round trip'
);
update public.information_agent_messages set metadata = metadata - 'channel'
where id = '95200000-4000-4000-8000-000000000001';
select is(
  (select count(*) from public.information_agent_roundtrip_reply_proofs(now())), 1::bigint,
  'the same reply received on the token address does'
);
select lives_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000a1')$$,
  'and can be attested'
);
delete from public.information_agent_internal_domains where domain = 'cabinet-952.example';
select throws_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000a1')$$,
  '55000', null, 'the attestation still requires an internal domain'
);
insert into public.information_agent_internal_domains (domain) values ('cabinet-952.example');
update public.information_agent_messages set received_at = now() - interval '25 hours'
where id = '95200000-4000-4000-8000-000000000001';
select throws_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000a1')$$,
  '55000', null, 'the attestation still requires a reply of the last 24 hours'
);
update public.information_agent_messages set received_at = now() - interval '1 hour'
where id = '95200000-4000-4000-8000-000000000001';
insert into auth.users (id) values ('95200000-0000-4000-8000-0000000000a2');
update public.information_agent_cases set created_by = '95200000-0000-4000-8000-0000000000a2' where id = '95200000-3000-4000-8000-0000000000c1';
select throws_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000a1')$$,
  '55000', null, 'the attestation still requires a case of this administrator'
);
update public.information_agent_cases set created_by = '95200000-0000-4000-8000-0000000000a1'
where id = '95200000-3000-4000-8000-0000000000c1';
select throws_ok(
  $$select public.attest_information_agent_roundtrip('95200000-0000-4000-8000-0000000000ff')$$,
  '42501', null, 'the attestation still requires an administrator'
);
update public.information_agent_messages set received_at = now() - interval '47 hours'
where id = '95200000-4000-4000-8000-000000000001';

create function pg_temp.waiting() returns text language sql as $$
  select concat_ws('/', d ->> 'replies', d ->> 'facts', d ->> 'waiting_over_48h', d ->> 'sale_within_5_days', d ->> 'abandoned_readings')
  from public.evaluate_information_agent_followup_health(now()) d
$$;
select is(pg_temp.waiting(), '0/0/0/0/0', 'a reply waiting for less than 48 hours, sale far away: nothing to say');
select is(pg_temp.alert('information_agent.review.waiting'), null, 'and no alert');
update public.information_agent_messages set received_at = now() - interval '49 hours'
where id = '95200000-4000-4000-8000-000000000001';
select is(pg_temp.waiting(), '1/0/1/0/0', 'a reply waiting for more than 48 hours is counted');
select is(pg_temp.alert('information_agent.review.waiting'), 'open/warning/true', 'and opens the alert');
update public.information_agent_messages set received_at = now() - interval '1 hour'
where id = '95200000-4000-4000-8000-000000000001';
update public.auction_sales set sale_date = now() + interval '4 days'
where id = '95200000-1000-4000-8000-000000000001';
insert into public.information_agent_fact_candidates (
  case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status
) values (
  '95200000-3000-4000-8000-0000000000c1', '95200000-4000-4000-8000-000000000001', '95200000-1000-4000-8000-000000000001',
  'surface_m2', '50', '50 m²', 0.9, 'pending'
);
select is(pg_temp.waiting(), '1/1/0/2/0', 'a recent reply and its fact are counted when the sale is within 5 days');
-- La clôture du dossier rejette ses informations sans relecteur.
update public.information_agent_cases set status = 'completed' where id = '95200000-3000-4000-8000-0000000000c1';
select is(pg_temp.waiting(), '1/0/0/1/0', 'a reply whose fact was rejected automatically still waits');
-- Dossier rouvert : une information décidée par un administrateur, l'autre publiée automatiquement.
update public.information_agent_cases set status = 'review' where id = '95200000-3000-4000-8000-0000000000c1';
update public.information_agent_fact_candidates
set reviewed_by = '95200000-0000-4000-8000-0000000000a1', reviewed_at = now()
where case_id = '95200000-3000-4000-8000-0000000000c1';
insert into public.information_agent_fact_candidates (
  case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status, reviewed_at
) values (
  '95200000-3000-4000-8000-0000000000c1', '95200000-4000-4000-8000-000000000001', '95200000-1000-4000-8000-000000000001',
  'surface_m2', '51', '51 m²', 0.9, 'accepted', now()
);
select is(pg_temp.waiting(), '1/0/0/1/0', 'so does a reply with one fact published automatically');
update public.information_agent_fact_candidates set reviewed_by = '95200000-0000-4000-8000-0000000000a1'
where case_id = '95200000-3000-4000-8000-0000000000c1';
select is(pg_temp.waiting(), '0/0/0/0/0', 'a reply whose facts were all decided by an administrator no longer waits');
update public.information_agent_messages set metadata = metadata || '{"rejected_attachment_count": 1}'
where id = '95200000-4000-4000-8000-000000000001';
select is(pg_temp.waiting(), '1/0/0/1/0', 'unless one of its attachments was refused');
update public.information_agent_messages
set metadata = jsonb_set(metadata - 'rejected_attachment_count', '{inbound_processing,reason}', '"ambiguous_reply_review"')
where id = '95200000-4000-4000-8000-000000000001';
select is(pg_temp.waiting(), '1/0/0/1/0', 'or it waits for another reason');
update public.information_agent_messages
set metadata = jsonb_set(metadata, '{inbound_processing,status}', '"failed"')
where id = '95200000-4000-4000-8000-000000000001';
insert into public.information_agent_inbound_jobs (
  message_id, case_id, provider_email_id, status, attempts, attachment_link_expires_at, last_error
) values (
  '95200000-4000-4000-8000-000000000001', '95200000-3000-4000-8000-0000000000c1', 'provider-952-1', 'review', 10, now(),
  'Pièce illisible'
);
select is(pg_temp.waiting(), '0/0/0/0/1', 'a reading abandoned after ten attempts is counted');
update public.information_agent_messages set metadata = metadata || '{"admin_handled_at": "2027-01-01T00:00:00Z"}'
where id = '95200000-4000-4000-8000-000000000001';
select is(pg_temp.waiting(), '0/0/0/0/0', 'a message marked as handled no longer waits');
select is(
  pg_temp.alert('information_agent.review.waiting'), 'open/warning/false', 'and the alert becomes inactive'
);

-- Alerte de blocage du mode réel --------------------------------------------------------------------------------------
select public.sync_information_agent_autopilot_blocked_alert(false);
select is(pg_temp.alert('information_agent.autopilot.blocked'), null, 'a pilot able to send writes no alert');
select public.sync_information_agent_autopilot_blocked_alert(true, '{"since": "2026-12-10T09:00:00Z"}');
select is(
  pg_temp.alert('information_agent.autopilot.blocked'), 'open/critical/true', 'a blocked real mode opens a critical alert'
);
select ok(
  not exists (
    select 1 from public.operational_alerts
    where alert_key like 'information_agent.%' and (details::text like '%@%' or details::text like '%95200000-%')
  ),
  'no alert carries an address or an identifier'
);

select * from finish();
rollback;
