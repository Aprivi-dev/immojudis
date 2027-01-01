-- 20270105002800 et 20270105003420 : plafonds des demandes aux greffes, garantis par la garde des missions. Un message
-- par tribunal et par 7 jours glissants, manuel ou automatique ; trois demandes automatiques par jour.
begin;

select plan(14);

insert into auth.users (id) values ('99980000-0000-4000-8000-0000000000a1');
insert into public.auction_sales (id, source_name, source_url, status)
select ('99980000-1000-4000-8000-00000000000' || n)::uuid, 'court-registry-pgtap', 'https://example.test/9998/' || n, 'upcoming'
from generate_series(1, 9) as n;

/* Une demande au greffe du tribunal `court`, en brouillon. */
create function pg_temp.court_draft(n integer, court text, sender text) returns uuid language sql as $$
  insert into public.information_agent_missions (
    id, user_id, sale_id, status, recipient_kind, recipient_email, subject, body_text, question_keys,
    missing_information, privacy_version, metadata
  ) values (
    ('99980000-3000-4000-8000-00000000000' || n)::uuid, '99980000-0000-4000-8000-0000000000a1',
    ('99980000-1000-4000-8000-00000000000' || n)::uuid, 'draft', 'source_contact', 'greffe' || n || '@example.test',
    'Objet de test', 'Corps de test de plus de vingt caractères.', array['documents'], array['documents'], '9998-pgtap',
    jsonb_build_object('trigger', sender, 'address_origin', 'court_registry_fallback',
      'court_registry_fallback', jsonb_build_object('court_code', court, 'court_name', 'Tribunal'))
  ) returning id;
$$;
create function pg_temp.send(n integer) returns void language sql as $$
  update public.information_agent_missions set status = 'sending', approved_at = now()
  where id = ('99980000-3000-4000-8000-00000000000' || n)::uuid;
$$;
create function pg_temp.sent_at(n integer, at timestamptz) returns void language sql as $$
  update public.information_agent_missions set status = 'sent', approved_at = at
  where id = ('99980000-3000-4000-8000-00000000000' || n)::uuid;
$$;

select pg_temp.court_draft(1, 'tj-a', 'manual'), pg_temp.court_draft(2, 'tj-a', 'manual'),
  pg_temp.court_draft(3, 'tj-a', 'autopilot'), pg_temp.court_draft(4, 'tj-b', 'autopilot'),
  pg_temp.court_draft(5, 'tj-b', 'manual'), pg_temp.court_draft(6, 'tj-c', 'autopilot'),
  pg_temp.court_draft(7, 'tj-d', 'autopilot'), pg_temp.court_draft(8, null, 'autopilot'),
  pg_temp.court_draft(9, 'tj-e', 'autopilot');

update public.information_agent_autopilot_settings set mode = 'simulation' where singleton;
select throws_ok('select pg_temp.send(4)', '23514',
  'Autopilot send refused: the autopilot is not in live mode.', 'outside the real mode, nothing is sent');
update public.information_agent_autopilot_settings set mode = 'live' where singleton;

select lives_ok('select pg_temp.send(1)', 'a manual request passes');
select throws_ok('select pg_temp.send(2)', '23514',
  'Court registry send refused: this court was already contacted within 7 days.',
  'two manual requests to one court wait seven days');
select throws_ok('select pg_temp.send(3)', '23514',
  'Court registry send refused: this court was already contacted within 7 days.',
  'a manual request counts against the automatic one');
select pg_temp.sent_at(1, now() - interval '8 days'), pg_temp.sent_at(2, now() - interval '6 days 23 hours');
select throws_ok('select pg_temp.send(3)', '23514', null, 'the seven days are rolling');
update public.information_agent_missions set status = 'failed', metadata = metadata || '{"send_outcome": "unverified"}'
where id = '99980000-3000-4000-8000-000000000002';
select throws_ok('select pg_temp.send(3)', '23514', null, 'a send to be checked counts');
update public.information_agent_missions set metadata = metadata - 'send_outcome'
where id = '99980000-3000-4000-8000-000000000002';
select lives_ok('select pg_temp.send(3)', 'a failed send does not count, and the older one has expired');

select lives_ok('select pg_temp.send(4)', 'another court can be contacted the same day');
select throws_ok('select pg_temp.send(5)', '23514', null, 'after an automatic request, a manual one waits seven days');
select throws_ok('select pg_temp.send(8)', '23514', 'Court registry send refused: unknown court.',
  'an automatic request without its court is refused');
select lives_ok('select pg_temp.send(6)', 'third request of the day');
select throws_ok('select pg_temp.send(7)', '23514', 'Court registry send refused: daily limit reached.',
  'at most three automatic requests a day');
select pg_temp.sent_at(6, now() - interval '2 days');
select lives_ok('select pg_temp.send(7)', 'yesterday''s requests do not count for the day');

-- Une demande qui n'est pas adressée à un greffe n'est pas concernée.
update public.information_agent_missions
set metadata = '{"trigger": "autopilot"}', recipient_email = 'avocat@example.test'
where id = '99980000-3000-4000-8000-000000000009';
select lives_ok('select pg_temp.send(9)', 'another recipient is not limited by these caps');

select * from finish();
rollback;
