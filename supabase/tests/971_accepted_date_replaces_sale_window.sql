-- 20270104155000 : une date acceptée par l'agent d'information remplace la fin de la vente (créneau et garde calculée), sauf
-- si elle tombe dans le créneau. La vente n'est jamais supprimée avant le jour accepté.
begin;

set local timezone = 'UTC';
select plan(13);

create function pg_temp.id(p_group integer, p_n integer) returns uuid language sql immutable as
  $$ select ('97100000-' || p_group || '000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.at(p_days integer) returns text language sql stable as
  $$ select to_char(date_trunc('day', now()) + make_interval(days => p_days, hours => 13), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $$;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data
) values (
  pg_temp.id(0, 1), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin-971@example.test', '',
  now(), now(), now(), '{}', '{}'
);
insert into public.user_profiles (user_id, user_role) values (pg_temp.id(0, 1), 'admin')
on conflict (user_id) do update set user_role = 'admin';

-- n, clôture du créneau (nulle : aucun), garde calculée, jour accepté, statut. Vente écrite comme la collecte le fait
-- (apply_sale_window, src/sale_procedure.py) : la procédure est aussi copiée dans raw_payload et dans source_blocks.
create temporary table cases on commit drop as
select * from (values
  (1, 20, 20, 40, 'upcoming', 'sale_window'),     -- repoussée après le créneau
  (2, 20, 20, 12, 'upcoming', 'sale_window'),     -- dans le créneau
  (3, null, 60, 9, 'upcoming', 'sale_window'),    -- sans créneau, avancée
  (4, 20, 20, 5, 'upcoming', 'sale_window'),      -- avancée avant le créneau
  (5, 20, 20, 40, 'upcoming', 'sale_session'),    -- repoussée, en salle et en ligne
  (6, null, 188, 40, 'postponed', 'sale_window')  -- reportée, sa nouvelle date est acceptée
) as listed(n, closes, kept, accepted, status, window_key);

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur, app_surface_m2,
  raw_payload, sale_procedure
)
select pg_temp.id(1, n), 'retention-971', 'https://example.test/971/' || n, status, pg_temp.at(8)::timestamptz, 'Villeneuve',
       'apartment', 90000, 50,
       jsonb_strip_nulls(jsonb_build_object(
         'status', status, 'sale_date', pg_temp.at(8), 'kept_until', pg_temp.at(kept), 'source_sale_schedule', schedule,
         'sale_procedure', procedure, 'source_blocks', jsonb_build_object('sale_procedure', procedure, 'other', 'kept')
       )),
       procedure
  from cases, lateral (
    select case when closes is not null then jsonb_build_object('opens_at', pg_temp.at(8), 'closes_at', pg_temp.at(closes)) end
  ) as window_of(schedule), lateral (
    select jsonb_strip_nulls(jsonb_build_object('venue_type', 'online', window_key, schedule))
  ) as procedure_of(procedure);

insert into public.information_agent_cases (
  id, sale_id, created_by, status, recipient_kind, recipient_email, normalized_recipient_email, subject, body_text,
  question_keys, missing_information, sent_at, replied_at
)
select pg_temp.id(3, n), pg_temp.id(1, n), pg_temp.id(0, 1), 'replied', 'source_lawyer', 'etude-971@example.test',
       'etude-971@example.test', 'Demande 971', 'Quelle est la date ?', array['sale_date'], array['sale_date'], now(), now()
  from cases;
insert into public.information_agent_missions (
  id, user_id, sale_id, case_id, status, recipient_email, subject, body_text, question_keys, missing_information, privacy_version
)
select pg_temp.id(2, n), pg_temp.id(0, 1), pg_temp.id(1, n), pg_temp.id(3, n), 'sent', 'etude-971@example.test', 'Demande 971',
       'Quelle est la date ?', array['sale_date'], array['sale_date'], '971-pgtap'
  from cases;
insert into public.information_agent_messages (
  id, mission_id, case_id, user_id, direction, message_kind, delivery_status, subject, body_text, received_at,
  provider_message_id, metadata
)
select pg_temp.id(4, n), pg_temp.id(2, n), pg_temp.id(3, n), pg_temp.id(0, 1), 'inbound', 'reply', 'received', 'Re: Demande 971', 'Le jour demandé.',
       now(), 'provider-971-' || n, '{"sender_matches_recipient": true}'
  from cases;
insert into public.information_agent_fact_candidates (
  id, case_id, message_id, sale_id, fact_key, proposed_value, display_value, confidence, status, reviewed_by, reviewed_at
)
select pg_temp.id(5, n), pg_temp.id(3, n), pg_temp.id(4, n), pg_temp.id(1, n), 'sale_date',
       jsonb_build_object('value', left(pg_temp.at(accepted), 10)), 'jour', 0.9, 'accepted', pg_temp.id(0, 1), now()
  from cases;

select lives_ok(
  $$ select app_private.apply_information_agent_fact(pg_temp.id(5, n), 'admin', pg_temp.id(0, 1), null) from cases $$,
  'the accepted dates are published'
);
select is(
  (select array_agg((sale.sale_date at time zone 'Europe/Paris')::date = left(pg_temp.at(accepted), 10)::date order by n)
     from cases join public.auction_sales sale on sale.id = pg_temp.id(1, n)),
  array_fill(true, array[6]), 'every sale takes the accepted day'
);
select is(
  (select array_agg(n order by n) from cases join public.auction_sales sale on sale.id = pg_temp.id(1, n)
    where sale.sale_procedure ? 'sale_window' and sale.raw_payload ?& array['source_sale_schedule', 'kept_until']),
  array[2], 'only a day inside the window keeps the window and the computed end'
);
select is(
  (select array_agg(n order by n) from cases join public.auction_sales sale on sale.id = pg_temp.id(1, n)
    where sale.sale_procedure::text || sale.raw_payload::text ~ 'closes_at|kept_until'),
  array[2], 'and no copy of them is left on the others'
);
select ok(
  (select bool_and(sale.raw_payload #>> '{source_blocks,other}' = 'kept' and sale.raw_payload #>> '{sale_procedure,venue_type}' = 'online'
                   and sale.raw_payload #>> '{source_blocks,sale_procedure,venue_type}' = 'online')
     from public.auction_sales sale where sale.source_name = 'retention-971'),
  'the rest of the copies is untouched'
);

create function pg_temp.due(p_n integer, p_days integer) returns boolean language sql as $$
  select exists (
    select 1 from app_private.sales_due_for_purge(date_trunc('day', now()) + make_interval(days => p_days, hours => 20)) as due(id)
     where due.id = pg_temp.id(1, p_n))
$$;
select ok(not pg_temp.due(1, 21) and not pg_temp.due(5, 21), 'a sale put back is not purged at the end of its former window');
-- 1 h du matin à Paris, le jour accepté : l'audience est encore à venir.
select ok(
  not exists (
    select 1 from app_private.sales_due_for_purge(date_trunc('day', now()) + interval '40 days 1 hour') as due(id)
     where due.id = pg_temp.id(1, 1)),
  'nor on the morning of its new day');
select ok(pg_temp.due(1, 41) and pg_temp.due(5, 41), 'but after it');
select ok(
  not pg_temp.due(6, 39) and pg_temp.due(6, 41),
  'the accepted date of a postponed sale is its new hearing: the 180 days do not start again'
);
select ok(not pg_temp.due(2, 19) and pg_temp.due(2, 21), 'a day inside the window changes nothing to the end');
select ok(not pg_temp.due(3, 8) and pg_temp.due(3, 10), 'a date brought forward is followed');

select ok(
  not app_private.sale_window_holds_day('{"opens_at": "?", "closes_at": "?"}', current_date)
  and not app_private.sale_window_holds_day('{"opens_at": "2027-01-01T00:00:00+99:00", "closes_at": "2027-01-02T00:00:00Z"}', '2027-01-01')
  and not app_private.sale_window_holds_day(null, current_date),
  'an unreadable window covers no day'
);
select is(
  app_private.sale_kept_until('upcoming', '{"kept_until": "2027-01-01T00:00:00+99:00"}'), null,
  'an impossible offset never fails the purge'
);

select * from finish();
rollback;
