-- 20270105003300 : adresses que le pilote retrouve lui-même. Réglage fermé par défaut, changé par un administrateur,
-- refermé seul (sans toucher au mode ni aux types) après un signalement ou un rebond ; une adresse retrouvée pour une
-- vente n'a pas été collectée avec cette vente.
begin;

set local timezone = 'UTC';

select plan(24);

create function pg_temp.searched_open() returns boolean language sql as $$
  select allow_searched_addresses from public.information_agent_autopilot_settings where singleton
$$;
create function pg_temp.open_alerts() returns integer language sql as $$
  select count(*)::integer from public.operational_alerts
  where alert_key = 'information_agent.autopilot.searched_addresses_closed' and status <> 'resolved'
$$;
create function pg_temp.id_9999(n integer) returns uuid language sql as $$
  select ('99990000-1000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

select is(pg_temp.searched_open(), false, 'closed by default');
select col_not_null('public', 'information_agent_autopilot_settings', 'allow_searched_addresses', 'the setting is never null');

-- Décision d'un administrateur ------------------------------------------------------------------------------------------
insert into auth.users (id) values ('99990000-0000-4000-8000-0000000000a1'), ('99990000-0000-4000-8000-0000000000b2');
insert into public.user_profiles (user_id, email, user_role) values
  ('99990000-0000-4000-8000-0000000000a1', 'searched-admin@example.test', 'admin'),
  ('99990000-0000-4000-8000-0000000000b2', 'searched-user@example.test', 'user')
on conflict (user_id) do update set user_role = excluded.user_role;

select set_config('request.jwt.claims', '{"sub":"99990000-0000-4000-8000-0000000000b2","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$select public.update_information_agent_autopilot_settings('{"allow_searched_addresses": true}', 'Ouverture de la recherche')$$,
  '42501', null, 'a non-admin cannot open it'
);
select set_config('request.jwt.claims', '{"sub":"99990000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2"}', true);
select is(
  (select allow_searched_addresses from public.update_information_agent_autopilot_settings(
    '{"allow_searched_addresses": true}', 'Ouverture de la recherche')),
  true, 'an admin opens it'
);
select results_eq(
  $$select before_values -> 'allow_searched_addresses', after_values -> 'allow_searched_addresses', actor
    from public.information_agent_autopilot_events where reason = 'Ouverture de la recherche'$$,
  $$values ('false'::jsonb, 'true'::jsonb, '99990000-0000-4000-8000-0000000000a1'::uuid)$$,
  'the decision is logged with its author, before and after'
);
select is(
  (select allow_searched_addresses from public.update_information_agent_autopilot_settings(
    '{"cap_total_override": 7}', 'Plafond du jour abaissé')),
  true, 'another setting leaves it unchanged'
);

-- Fermeture après un signalement ou un rebond -----------------------------------------------------------------------------
update public.information_agent_autopilot_settings
set mode = 'simulation', autopilot_recipient_types = '{lawyer,notary}' where singleton;

select is(
  public.close_information_agent_autopilot_searched_addresses('wrong_recipient', pg_temp.id_9999(81), 'reply'),
  true, 'a report closes it'
);
select is(pg_temp.searched_open(), false, 'the setting is closed');
select results_eq(
  $$select mode, autopilot_recipient_types from public.information_agent_autopilot_settings where singleton$$,
  $$values ('simulation', array['lawyer', 'notary'])$$,
  'neither the mode nor the recipient types change'
);
select is(pg_temp.open_alerts(), 1, 'the team is alerted');
select results_eq(
  $$select reason, details ->> 'caseId', details -> 'removed' from public.information_agent_autopilot_events
    where action = 'close_searched_addresses'$$,
  $$values ('wrong_recipient', pg_temp.id_9999(81)::text, 'true'::jsonb)$$,
  'the closing is logged with its case'
);
select public.update_information_agent_autopilot_settings('{"allow_searched_addresses": true}', 'Réouverture décidée');
select is(pg_temp.open_alerts(), 0, 'the decision of an admin closes the alert');
select is(
  public.close_information_agent_autopilot_searched_addresses('wrong_recipient', pg_temp.id_9999(81), 'reply'),
  false, 'the same report closes nothing twice'
);
select is(pg_temp.searched_open(), true, 'the decision of the admin stays');
select is(
  public.close_information_agent_autopilot_searched_addresses('searched_address_bounced', pg_temp.id_9999(81), 'bounce'),
  true, 'another reason on the same case closes it'
);
select throws_ok(
  $$select public.close_information_agent_autopilot_searched_addresses('Motif Libre', pg_temp.id_9999(82), 'reply')$$,
  '22023', null, 'the reason is a code'
);
select throws_ok(
  $$select public.close_information_agent_autopilot_searched_addresses('wrong_recipient', null, 'reply')$$,
  '22023', null, 'a case is required'
);
select ok(
  has_function_privilege('service_role', signature, 'execute')
  and not has_function_privilege('authenticated', signature, 'execute')
  and not has_function_privilege('anon', signature, 'execute'),
  'server only: ' || signature
)
from unnest(array[
  'public.close_information_agent_autopilot_searched_addresses(text, uuid, text)',
  'app_private.information_agent_searched_address(text, uuid)'
]) as signature;

-- Journal des recherches --------------------------------------------------------------------------------------------------
select lives_ok(
  $$select public.record_information_agent_autopilot_event('address_search', null, '{"saleId": "x", "code": "none"}')$$,
  'a search is logged'
);

-- Première collecte -------------------------------------------------------------------------------------------------------
insert into public.auction_sales (
  id, source_name, source_url, title, status, first_seen_at, created_at, lawyer_contact, raw_payload
)
select pg_temp.id_9999(n), 'test', 'https://example.test/9999/' || n, 'Vente ' || n, 'upcoming',
       now() - make_interval(days => days), now() - make_interval(days => days), contact, '{}'
from (values (1, 90, null), (2, 60, 'Tél. 01 | reprise@cabinet-9999.test'), (3, 90, null)) as sale(n, days, contact);
insert into public.information_agent_contacts (
  email, observed_at, observed_by, scope_sale_id, sale_id, source_kind, source_url, created_at
)
select email, now() - interval '2 days', 'agent', pg_temp.id_9999(n), pg_temp.id_9999(n), kind,
       'https://example.test/origine', now() - interval '2 days'
from (values
  ('site@cabinet-9999.test', 1, 'firm_website'),
  ('reprise@cabinet-9999.test', 1, 'other_listing'),
  ('saisie@cabinet-9999.test', 3, 'admin_entry')
) as contact(email, n, kind);
create function pg_temp.days_9999(p_email text, p_n integer) returns integer[] language sql as $$
  select array[
    extract(day from now() - public.information_agent_first_collected_at(p_email, pg_temp.id_9999(p_n)))::integer,
    extract(day from now() - (public.information_agent_known_first_collections(
      array[p_email], array[pg_temp.id_9999(p_n)]) ->> p_email)::timestamptz)::integer
  ]
$$;
select is(pg_temp.days_9999('site@cabinet-9999.test', 1), array[2, 2], 'an address of the website dates from the search');
select is(
  (pg_temp.days_9999('reprise@cabinet-9999.test', 1))[1], 60,
  'an address of another listing dates from that listing'
);
select is(
  pg_temp.days_9999('saisie@cabinet-9999.test', 3), array[90, 90], 'any other origin dates from the sale'
);
select is(
  public.information_agent_first_collected_at('site@cabinet-9999.test', '99990000-9999-4000-8000-000000000000'), null,
  'a sale that is gone leaves the date unknown'
);

select * from finish();
rollback;
