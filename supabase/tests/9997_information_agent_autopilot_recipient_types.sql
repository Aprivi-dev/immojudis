-- 20270105002500 : types de destinataires du pilote. Par défaut, l'avocat poursuivant seul. Le réglage passe par la RPC
-- d'administration, journalisé, qui n'applique que les décisions demandées ; la base refuse une liste sans avocat, en
-- double, nulle ou inconnue, rôle non établi compris. La suspension de types (rôle de service) ne touche ni aux autres
-- types, ni au mode du pilote, rend les types retirés et journalise aussi un dossier dont le type est déjà fermé.
begin;

select plan(42);

select is(
  (select autopilot_recipient_types from public.information_agent_autopilot_settings where singleton),
  array['lawyer'],
  'by default only the prosecuting lawyer is open'
);
select col_not_null('public', 'information_agent_autopilot_settings', 'autopilot_recipient_types', 'the list is never null');

select throws_ok(
  format('update public.information_agent_autopilot_settings set autopilot_recipient_types = %L::text[] where singleton', value),
  '23514', null, 'refused: ' || label
)
from (values
  ('{}', 'empty list'),
  ('{notary}', 'list without the lawyer'),
  ('{lawyer,notary,notary}', 'duplicate'),
  ('{lawyer,NULL}', 'null element'),
  ('{lawyer,seller}', 'unknown type'),
  ('{lawyer,other}', 'contact without an established role')
) as refused(value, label);
select lives_ok(
  $$update public.information_agent_autopilot_settings
    set autopilot_recipient_types = '{lawyer,notary,state_service,judicial_officer,sale_organizer,court_registry}' where singleton$$,
  'the six known types are accepted'
);
update public.information_agent_autopilot_settings set autopilot_recipient_types = '{lawyer}', mode = 'simulation' where singleton;

-- RPC d'administration.
insert into auth.users (id) values ('99970000-0000-4000-8000-0000000000a1'), ('99970000-0000-4000-8000-0000000000b2');
insert into public.user_profiles (user_id, email, user_role) values
  ('99970000-0000-4000-8000-0000000000a1', 'autopilot-types-admin@example.test', 'admin'),
  ('99970000-0000-4000-8000-0000000000b2', 'autopilot-types-user@example.test', 'user')
on conflict (user_id) do update set user_role = excluded.user_role;

select set_config('request.jwt.claims', '{"sub":"99970000-0000-4000-8000-0000000000b2","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": {"notary": true}}', 'Ouverture des notaires')$$,
  '42501', null, 'a non-admin cannot change the types'
);
select set_config('request.jwt.claims', '{"sub":"99970000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}', true);
select is(
  (select autopilot_recipient_types
   from public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": {"state_service": true, "notary": true}}', 'Ouverture de deux types')),
  array['lawyer', 'notary', 'state_service'],
  'an admin opens types through the settings function'
);
select results_eq(
  $$select before_values -> 'autopilot_recipient_types', after_values -> 'autopilot_recipient_types', actor
    from public.information_agent_autopilot_events where reason = 'Ouverture de deux types'$$,
  $$values ('["lawyer"]'::jsonb, '["lawyer", "notary", "state_service"]'::jsonb, '99970000-0000-4000-8000-0000000000a1'::uuid)$$,
  'the change is logged with its author, before and after'
);
select is(
  (select autopilot_recipient_types
   from public.update_information_agent_autopilot_settings('{"cap_total_override": 7}', 'Plafond du jour abaissé')),
  array['lawyer', 'notary', 'state_service'],
  'another setting leaves the types unchanged'
);
select throws_ok(
  format('select public.update_information_agent_autopilot_settings(%L, %L)',
    '{"autopilot_recipient_types": ' || value || '}', 'Décision mal formée ici'),
  '22023', null, 'refused by the settings function: ' || label
)
from (values
  ('{"lawyer": false}', 'closing the lawyer'),
  ('{"other": true}', 'contact without an established role'),
  ('{"seller": true}', 'unknown type'),
  ('{"notary": null}', 'null decision'),
  ('{"notary": "true"}', 'decision that is not a boolean'),
  ('{}', 'no decision'),
  ('["lawyer", "notary"]', 'whole list'),
  ('null', 'null value')
) as refused(value, label);

-- Suspension de types : deux en un appel.
select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": {"sale_organizer": true, "court_registry": true}}', 'Ouverture de deux autres types');
select is(
  public.suspend_information_agent_autopilot_recipient_type(array['notary', 'sale_organizer'], 'wrong_recipient', '{"caseId": "case-9997", "source": "reply"}'),
  array['notary', 'sale_organizer'],
  'the service suspends the types of a case and returns them'
);
select is(
  (select autopilot_recipient_types || mode from public.information_agent_autopilot_settings where singleton),
  array['lawyer', 'state_service', 'court_registry', 'simulation'],
  'only these types are removed: the others and the mode are unchanged'
);
select results_eq(
  $$select kind, action, details ->> 'recipient_type', details ->> 'caseId', after_values -> 'autopilot_recipient_types'
    from public.information_agent_autopilot_events where reason = 'wrong_recipient' order by details ->> 'recipient_type'$$,
  $$values ('settings_changed', 'suspend_recipient_type', 'notary', 'case-9997', '["lawyer", "state_service", "court_registry"]'::jsonb),
           ('settings_changed', 'suspend_recipient_type', 'sale_organizer', 'case-9997', '["lawyer", "state_service", "court_registry"]'::jsonb)$$,
  'each suspension is logged with its type and its case'
);
select results_eq(
  $$select alert_key, status, severity, details ->> 'recipient_type', occurrence_count::integer from public.operational_alerts
    where alert_key like 'information_agent.autopilot.recipient_type_suspended%' order by alert_key$$,
  $$values ('information_agent.autopilot.recipient_type_suspended.notary', 'open', 'critical', 'notary', 1),
           ('information_agent.autopilot.recipient_type_suspended.sale_organizer', 'open', 'critical', 'sale_organizer', 1)$$,
  'one critical alert is opened per type'
);
select is(
  public.suspend_information_agent_autopilot_recipient_type(array['notary'], 'wrong_recipient', '{"caseId": "case-9997-b", "source": "reply"}'),
  array[]::text[], 'a second case whose type is already closed removes nothing'
);
select results_eq(
  $$select details ->> 'caseId', details ->> 'recipient_type', (details ->> 'removed')::boolean, before_values = after_values
    from public.information_agent_autopilot_events where reason = 'wrong_recipient' order by 1, 2$$,
  $$values ('case-9997', 'notary', true, false), ('case-9997', 'sale_organizer', true, false),
           ('case-9997-b', 'notary', false, true)$$,
  'the second case is logged all the same'
);
select is(
  (select sum(occurrence_count)::integer from public.operational_alerts
   where alert_key like 'information_agent.autopilot.recipient_type_suspended%'),
  2, 'a type already closed does not raise its alert again'
);
select is_empty(
  $$select 1 from public.operational_alerts
    where alert_key = 'information_agent.autopilot.auto_stop' and status = 'open'$$,
  'the pilot is not reported as stopped'
);
select throws_ok(
  format('select public.suspend_information_agent_autopilot_recipient_type(%L::text[], %L)', types, reason),
  '22023', null, 'suspension refused: ' || label
)
from (values
  ('{lawyer}', 'wrong_recipient', 'the lawyer'),
  ('{notary,lawyer}', 'wrong_recipient', 'the lawyer among others'),
  ('{other}', 'wrong_recipient', 'contact without an established role'),
  ('{}', 'wrong_recipient', 'no type'),
  ('{state_service}', 'Motif libre', 'the reason is a code')
) as refused(types, reason, label);

-- « Mauvais destinataire » d'un greffe : ce type seul se ferme.
select is(
  public.suspend_information_agent_autopilot_recipient_type(array['court_registry'], 'wrong_recipient_greffe', '{"caseId": "case-9997-c", "source": "reply"}'),
  array['court_registry'], 'the court registry type is suspended on its own'
);
select is(
  (select autopilot_recipient_types || mode from public.information_agent_autopilot_settings where singleton),
  array['lawyer', 'state_service', 'simulation'], 'the other types and the mode are unchanged'
);
delete from public.operational_alerts where alert_key = 'information_agent.autopilot.recipient_type_suspended.court_registry';

-- Une décision ne porte que sur les types cités : ni les autres types retirés, ni leurs alertes ne bougent.
select public.update_information_agent_autopilot_settings('{"cap_total_override": 8}', 'Autre réglage sans effet');
select is(
  (select count(*)::integer from public.operational_alerts
   where alert_key like 'information_agent.autopilot.recipient_type_suspended%' and status = 'open'),
  2, 'another setting closes no alert'
);
select is(
  (select autopilot_recipient_types
   from public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": {"judicial_officer": true, "notary": false}}', 'Décision sur deux types')),
  array['lawyer', 'state_service', 'judicial_officer'],
  'a decision does not reopen a type removed by the pilot'
);
select results_eq(
  $$select alert_key, status from public.operational_alerts
    where alert_key like 'information_agent.autopilot.recipient_type_suspended%' order by alert_key$$,
  $$values ('information_agent.autopilot.recipient_type_suspended.notary', 'resolved'),
           ('information_agent.autopilot.recipient_type_suspended.sale_organizer', 'open')$$,
  'only the alert of the decided type is closed'
);

-- Exclusion par adresse : la table des exclusions accepte la clé de l'adresse exacte.
select is(
  public.record_information_agent_autopilot_exclusions(array['address|Contact@exemple-fictif.test'], 'wrong_recipient'),
  1, 'an exact address can be excluded'
);

-- Droits.
select function_privs_are(
  'public', 'suspend_information_agent_autopilot_recipient_type', array['text[]', 'text', 'jsonb'], 'authenticated',
  array[]::text[], 'a signed-in user cannot suspend a type'
);
select function_privs_are(
  'public', 'suspend_information_agent_autopilot_recipient_type', array['text[]', 'text', 'jsonb'], 'service_role',
  array['EXECUTE'], 'the service role can suspend a type'
);

select * from finish();
rollback;
