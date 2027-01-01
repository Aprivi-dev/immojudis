-- 20270105002500 : types de destinataires du pilote. Par défaut, l'avocat poursuivant seul. Le réglage passe par la RPC
-- d'administration, journalisé ; la base refuse une liste sans avocat, en double, nulle ou inconnue. La suspension d'un
-- type (rôle de service) ne touche ni aux autres types, ni au mode du pilote.
begin;

select plan(27);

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
  ('{lawyer,seller}', 'unknown type')
) as refused(value, label);
select lives_ok(
  $$update public.information_agent_autopilot_settings
    set autopilot_recipient_types = '{lawyer,notary,state_service,judicial_officer,sale_organizer,other}' where singleton$$,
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
  $$select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": ["lawyer", "notary"]}', 'Ouverture des notaires')$$,
  '42501', null, 'a non-admin cannot change the types'
);
select set_config('request.jwt.claims', '{"sub":"99970000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}', true);
select is(
  (select autopilot_recipient_types
   from public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": ["lawyer", "notary", "state_service"]}', 'Ouverture de deux types')),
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
  $$select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": ["notary"]}', 'Liste sans les avocats')$$,
  '23514', null, 'the settings function cannot remove the lawyer'
);
select throws_ok(
  $$select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": "lawyer"}', 'Liste mal formée ici')$$,
  '22023', null, 'the value must be a list'
);
select throws_ok(
  $$select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": null}', 'Liste nulle refusée')$$,
  '22023', null, 'a null list is refused'
);

-- Suspension d'un type.
select lives_ok(
  $$select public.suspend_information_agent_autopilot_recipient_type('notary', 'wrong_recipient', '{"caseId": "case-9997", "source": "reply"}')$$,
  'the service suspends a type'
);
select is(
  (select autopilot_recipient_types || mode from public.information_agent_autopilot_settings where singleton),
  array['lawyer', 'state_service', 'simulation'],
  'only this type is removed: the others and the mode are unchanged'
);
select results_eq(
  $$select kind, action, details ->> 'recipient_type', details ->> 'caseId', after_values -> 'autopilot_recipient_types'
    from public.information_agent_autopilot_events where reason = 'wrong_recipient'$$,
  $$values ('settings_changed', 'suspend_recipient_type', 'notary', 'case-9997', '["lawyer", "state_service"]'::jsonb)$$,
  'the suspension is logged with its type and its case'
);
select results_eq(
  $$select status, severity, details ->> 'recipient_type' from public.operational_alerts
    where alert_key = 'information_agent.autopilot.recipient_type_suspended'$$,
  $$values ('open', 'critical', 'notary')$$,
  'a critical alert is opened'
);
select is_empty(
  $$select 1 from public.operational_alerts
    where alert_key = 'information_agent.autopilot.auto_stop' and status = 'open'$$,
  'the pilot is not reported as stopped'
);
select throws_ok(
  $$select public.suspend_information_agent_autopilot_recipient_type('lawyer', 'wrong_recipient')$$,
  '22023', null, 'the lawyer cannot be suspended'
);
select throws_ok(
  $$select public.suspend_information_agent_autopilot_recipient_type('notary', 'Motif libre')$$,
  '22023', null, 'the reason is a code'
);
select public.update_information_agent_autopilot_settings('{"cap_total_override": 8}', 'Autre réglage sans effet');
select is(
  (select status from public.operational_alerts where alert_key = 'information_agent.autopilot.recipient_type_suspended'),
  'open', 'another setting does not close the alert'
);
select public.update_information_agent_autopilot_settings('{"autopilot_recipient_types": ["lawyer"]}', 'Types revus par un administrateur');
select is(
  (select status from public.operational_alerts where alert_key = 'information_agent.autopilot.recipient_type_suspended'),
  'resolved', 'an admin decision on the types closes the alert'
);

-- Exclusion par adresse : la table des exclusions accepte la clé de l'adresse exacte.
select is(
  public.record_information_agent_autopilot_exclusions(array['address|Contact@exemple-fictif.test'], 'wrong_recipient'),
  1, 'an exact address can be excluded'
);

-- Droits.
select function_privs_are(
  'public', 'suspend_information_agent_autopilot_recipient_type', array['text', 'text', 'jsonb'], 'authenticated',
  array[]::text[], 'a signed-in user cannot suspend a type'
);
select function_privs_are(
  'public', 'suspend_information_agent_autopilot_recipient_type', array['text', 'text', 'jsonb'], 'service_role',
  array['EXECUTE'], 'the service role can suspend a type'
);

select * from finish();
rollback;
