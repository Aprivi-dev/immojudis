-- 20270105003000 : pause technique du pilote et reprise automatique.
--   * cause technique : pause, mode et simulation gardés ; toute autre cause, même inconnue : arrêt complet ;
--   * reprise seulement cause disparue et date atteinte, une fois par 7 jours ; arrêt complet après 72 heures ;
--   * un changement de mode, par un administrateur ou par un arrêt, efface la pause.
begin;

select plan(30);

select set_config('app.autopilot_purge', 'on', true);
delete from public.information_agent_autopilot_events;
select set_config('app.autopilot_purge', 'off', true);
delete from public.information_agent_roundtrip_probes;

insert into auth.users (id) values ('99980000-0000-4000-8000-0000000000a1');
insert into public.user_profiles (user_id, email, user_role) values
  ('99980000-0000-4000-8000-0000000000a1', 'admin-9998@example.test', 'admin')
  on conflict (user_id) do update set user_role = 'admin';

-- Pilote en marche, sans pause ni arrêt.
create function pg_temp.run_in(p_mode text) returns void language sql as $$
  update public.information_agent_autopilot_settings
  set mode = 'off', auto_stopped_at = null, auto_stop_reason = null, paused_until = null where singleton;
  update public.information_agent_autopilot_settings
  set mode = p_mode, simulation_started_at = now() - interval '20 days' where singleton;
$$;
create function pg_temp.state() returns text language sql as $$
  select mode || '/' || coalesce(technical_pause_reason, '-') || '/' || coalesce(auto_stop_reason, '-')
  from public.information_agent_autopilot_settings where singleton
$$;
-- La pause a commencé il y a p_age ; sa date de reprise est passée.
create function pg_temp.age_pause(p_age interval) returns void language sql as $$
  update public.information_agent_autopilot_settings
  set technical_pause_at = now() - p_age, paused_until = now() - interval '1 minute' where singleton;
$$;
create function pg_temp.halt(p_reason text) returns void language sql as $$
  select public.halt_information_agent_autopilot(p_reason, '{}', now() + interval '1 day')
$$;
create function pg_temp.events(p_kind text) returns bigint language sql as $$
  select count(*) from public.information_agent_autopilot_events where kind = p_kind
$$;

select ok(
  not has_function_privilege('anon', 'public.halt_information_agent_autopilot(text, jsonb, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.halt_information_agent_autopilot(text, jsonb, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.review_information_agent_autopilot_technical_pause()', 'execute')
  and not has_function_privilege('authenticated', 'public.review_information_agent_autopilot_technical_pause()', 'execute')
  and has_function_privilege('service_role', 'public.review_information_agent_autopilot_technical_pause()', 'execute'),
  'only the server can pause or resume the autopilot'
);

-- Causes qui demandent un humain.
select pg_temp.run_in('live');
select pg_temp.halt('complaint');
select is(pg_temp.state(), 'off/-/complaint', 'a complaint is a full stop');
select pg_temp.run_in('live');
select pg_temp.halt('some_new_cause');
select is(pg_temp.state(), 'off/-/some_new_cause', 'an unknown cause is a full stop');
select is(public.review_information_agent_autopilot_technical_pause(), 'none', 'a full stop is never reviewed');
select is(pg_temp.state(), 'off/-/some_new_cause', 'nor lifted');

-- Pause technique.
select pg_temp.run_in('live');
select pg_temp.halt('email_failed');
select is(pg_temp.state(), 'live/email_failed/-', 'a technical cause pauses without changing the mode');
select ok(
  (select paused_until > now() and simulation_started_at < now() - interval '19 days'
   from public.information_agent_autopilot_settings),
  'the resume date is set and the simulation clock is kept'
);
select is(
  (select actor is null and reason = 'email_failed' and after_values ? 'paused_until'
   from public.information_agent_autopilot_events where kind = 'auto_pause'),
  true, 'the pause is journalled, without a human author'
);
select pg_temp.halt('unverified_send');
select is(
  pg_temp.state() || '/' || pg_temp.events('auto_pause'), 'live/email_failed/-/1',
  'a second pass on the same outage changes nothing'
);
select is(public.review_information_agent_autopilot_technical_pause(), 'paused', 'no resume before the date');

-- En réel : il faut une sonde partie et revenue depuis la panne.
select pg_temp.age_pause(interval '20 hours');
select is(public.review_information_agent_autopilot_technical_pause(), 'paused', 'no resume without a probe');
select ok(
  (select paused_until > now() from public.information_agent_autopilot_settings),
  'the pause goes on, with a new date'
);
insert into public.information_agent_roundtrip_probes (sent_at, expires_at, proven_at, proven_email_id) values
  (now() - interval '21 hours', now() - interval '19 hours', now() - interval '19 hours', 'probe-before');
select pg_temp.age_pause(interval '20 hours');
select is(
  public.review_information_agent_autopilot_technical_pause(), 'paused', 'a probe sent before the outage proves nothing'
);
insert into public.information_agent_roundtrip_probes (sent_at, expires_at, proven_at, proven_email_id) values
  (now() - interval '2 hours', now(), now() - interval '1 hour', 'probe-after');

-- Envoi au résultat inconnu : jamais de reprise, même avec une sonde revenue.
insert into public.tribunals (code, canonical_name, department, city)
values ('tj-9998', 'Tribunal judiciaire (9998)', '33', 'Bordeaux');
insert into public.auction_sales (id, source_name, source_url, status, tribunal_code)
values ('99980000-0000-4000-8000-000000000001', 'licitor', 'https://example.test/9998', 'upcoming', 'tj-9998');
insert into public.information_agent_missions (
  id, user_id, sale_id, recipient_kind, recipient_email, subject, body_text, question_keys, missing_information,
  privacy_version, status, metadata
) values (
  '99980000-0000-4000-8000-0000000000b1', '99980000-0000-4000-8000-0000000000a1',
  '99980000-0000-4000-8000-000000000001', 'source_lawyer', 'avocat-9998@example.test', 'Message de test',
  'Message de test de plus de vingt caractères.', array['documents'], array['documents'], 'technical-pause', 'failed',
  '{"send_outcome": "unverified"}'
);
select pg_temp.age_pause(interval '20 hours');
select is(
  public.review_information_agent_autopilot_technical_pause(), 'paused', 'no resume while a send outcome is unknown'
);
update public.information_agent_missions set metadata = '{}' where id = '99980000-0000-4000-8000-0000000000b1';

-- Signaux d'avant la reprise : un échec d'envoi, trois erreurs d'API et deux rejets.
insert into public.email_send_log (resend_email_id, template_key, category, mode, to_address, status, created_at, last_event_at)
values ('re-9998-old', 'agent_request', 'agent', 'autopilot', 'avocat-9998@example.test', 'failed',
  now() - interval '21 hours', now() - interval '21 hours');
insert into public.information_agent_autopilot_events (at, kind, details) values
  (now() - interval '21 hours', 'send_error', '{"status": 500}'),
  (now() - interval '21 hours', 'send_error', '{"status": 500}'),
  (now() - interval '21 hours', 'send_error', '{"status": 500}'),
  (now() - interval '21 hours', 'skip', '{"code": "policy_rejected"}');
select pg_temp.age_pause(interval '20 hours');
select is(public.review_information_agent_autopilot_technical_pause(), 'resumed', 'cause gone and date reached: resume');
select is(pg_temp.state(), 'live/-/-', 'in the same mode');
select is(
  (select actor is null and reason = 'email_failed' from public.information_agent_autopilot_events where kind = 'auto_resume'),
  true, 'the resume is journalled, without a human author'
);
select is(public.review_information_agent_autopilot_technical_pause(), 'none', 'a concurrent pass resumes nothing more');
select is(
  (select (s ->> 'last24h_failed') || '/' || (s ->> 'consecutive_api_errors') || '/' || (s ->> 'rejected_7d')
     || '/' || (s ->> 'last24h_sent')
   from public.information_agent_autopilot_stats(now()) s),
  '0/0/1/1', 'technical signals count again from the resume; the others keep their history'
);
update public.email_send_log set last_event_at = now() + interval '1 minute' where resend_email_id = 're-9998-old';
select is(
  (public.information_agent_autopilot_stats(now()) ->> 'last24h_failed')::integer, 1,
  'a failure learnt after the resume counts'
);

-- Une reprise par 7 jours glissants.
select pg_temp.halt('api_errors');
select is(pg_temp.state(), 'off/-/api_errors', 'a second technical cause within 7 days is a full stop');
select ok(
  exists (select 1 from public.operational_alerts
    where alert_key = 'information_agent.autopilot.auto_stop' and status = 'open' and severity = 'critical'),
  'with the critical alert'
);
select set_config('app.autopilot_purge', 'on', true);
delete from public.information_agent_autopilot_events where kind = 'auto_resume';
select set_config('app.autopilot_purge', 'off', true);
insert into public.information_agent_autopilot_events (at, kind) values (now() - interval '7 days 1 minute', 'auto_resume');
select pg_temp.run_in('simulation');
create temporary table anomalies on commit drop as
select public.information_agent_autopilot_stats(now()) ->> 'anomalies_since_simulation' as before_pause;
select pg_temp.halt('unverified_send');
select is(pg_temp.state(), 'simulation/unverified_send/-', 'after 7 days the pause is possible again, in simulation too');
select is(
  public.information_agent_autopilot_stats(now()) ->> 'anomalies_since_simulation',
  (select before_pause from anomalies), 'the pause is not an anomaly of the simulation'
);

-- Panne de plus de 72 heures.
delete from public.information_agent_roundtrip_probes;
select pg_temp.age_pause(interval '73 hours');
select is(
  public.review_information_agent_autopilot_technical_pause(), 'resumed',
  'a long weekend is not an outage: the cause is gone (simulation needs no probe)'
);
select set_config('app.autopilot_purge', 'on', true);
delete from public.information_agent_autopilot_events where kind = 'auto_resume';
select set_config('app.autopilot_purge', 'off', true);
select pg_temp.run_in('live');
select pg_temp.halt('api_errors');
select pg_temp.age_pause(interval '72 hours');
select is(public.review_information_agent_autopilot_technical_pause(), 'stopped', 'after 72 hours the outage is a full stop');
select is(pg_temp.state(), 'off/-/api_errors', 'with its cause');

-- Un administrateur l'emporte toujours.
select pg_temp.run_in('live');
select pg_temp.halt('api_errors');
select set_config('request.jwt.claims', '{"sub": "99980000-0000-4000-8000-0000000000a1", "role": "authenticated"}', true);
select public.stop_information_agent_autopilot('Arrêt pendant la pause');
select is(pg_temp.state(), 'off/-/-', 'an administrator stop ends the technical pause');
select is(public.review_information_agent_autopilot_technical_pause(), 'none', 'and is never lifted');
select pg_temp.halt('api_errors');
select is(pg_temp.state(), 'off/-/api_errors', 'a technical cause never pauses a stopped autopilot');

select * from finish();
rollback;
