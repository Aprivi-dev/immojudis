begin;

select plan(45);

-- 20270105001200 : la date d'une page de liste n'avance que si les ventes qu'elle montre changent. Lignes inventées,
-- annulées en fin de test.

-- Contrat et droits -----------------------------------------------------------------------------------------------

select is(
  pg_get_function_result('public.list_listing_page_changes()'::regprocedure),
  'TABLE(kind text, key text, changed_at timestamp with time zone)',
  'la lecture publique ne rend que le type, la clé et la date'
);
select ok(
  has_function_privilege('anon', 'public.list_listing_page_changes()', 'execute')
  and has_function_privilege('service_role', 'public.list_listing_page_changes()', 'execute'),
  'un visiteur lit les dates'
);
select ok(
  not has_function_privilege('anon', 'public.refresh_listing_page_changes()', 'execute')
  and not has_function_privilege('authenticated', 'public.refresh_listing_page_changes()', 'execute')
  and not has_function_privilege('anon', 'app_private.refresh_listing_page_changes()', 'execute')
  and not has_function_privilege('authenticated', 'app_private.refresh_listing_page_changes()', 'execute')
  and has_function_privilege('service_role', 'public.refresh_listing_page_changes()', 'execute'),
  'seul le serveur les met à jour'
);
select ok(
  not has_table_privilege('anon', 'app_private.listing_page_changes', 'select')
  and not has_table_privilege('authenticated', 'app_private.listing_page_changes', 'select')
  and has_table_privilege('service_role', 'app_private.listing_page_changes', 'select, insert, update, delete')
  and (select relrowsecurity from pg_class where oid = 'app_private.listing_page_changes'::regclass),
  'la table est fermée au navigateur'
);

-- Jeu d'essai -----------------------------------------------------------------------------------------------------

insert into public.tribunals (code, canonical_name, department, city)
values
  ('essai_998_a', 'TJ Essai A', '98', 'Essai A'),
  ('essai_998_b', 'TJ Essai B', '99', 'Essai B');

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, department, tribunal_code, sale_venue_type, property_type,
  starting_price_eur, app_surface_m2, raw_payload, first_seen_at, content_changed_at
)
values
  ('d9980000-0000-4000-8000-000000000001', 'licitor', 'https://example.test/998/01', 'upcoming',
    date_trunc('day', current_timestamp) + interval '10 days 13 hours', 'Essai A', 'Z8', 'essai_998_a', 'tribunal',
    'house', 90000, 80, '{"sale_date": "à 14h00"}', '2026-09-01 08:00+00', '2026-09-20 08:00+00'),
  ('d9980000-0000-4000-8000-000000000002', 'licitor', 'https://example.test/998/02', 'upcoming',
    date_trunc('day', current_timestamp) + interval '12 days 13 hours', 'Essai A', 'Z8', 'essai_998_a', 'tribunal',
    'house', 70000, 60, '{"sale_date": "à 14h00"}', '2026-09-10 08:00+00', null),
  ('d9980000-0000-4000-8000-000000000003', 'licitor', 'https://example.test/998/03', 'upcoming',
    date_trunc('day', current_timestamp) + interval '14 days 13 hours', 'Essai B', 'Z9', null, 'notary',
    'apartment', 60000, 40, '{}', '2026-09-15 08:00+00', null),
  -- En quarantaine : elle ne compte nulle part.
  ('d9980000-0000-4000-8000-000000000004', 'licitor', 'https://example.test/998/04', 'upcoming',
    date_trunc('day', current_timestamp) + interval '14 days 13 hours', 'Essai B', 'Z9', 'essai_998_b', 'tribunal',
    'apartment', 60000, 40, '{"publication_quarantine": "operator_hold"}', '2026-12-01 08:00+00', null);

delete from app_private.listing_page_changes;

create function pg_temp.changed_on(p_kind text, p_key text) returns timestamptz language sql as $$
  select changed_at from public.list_listing_page_changes() where kind = p_kind and key = p_key;
$$;

-- Applique une écriture, rafraîchit, et rend les pages d'essai dont la date vient d'avancer.
create function pg_temp.moved_by(p_statement text) returns text[] language plpgsql as $$
begin
  update app_private.listing_page_changes set changed_at = '2020-01-01 00:00+00';
  execute p_statement;
  perform public.refresh_listing_page_changes();
  return (
    select coalesce(array_agg(kind || ':' || key order by kind collate "C", key collate "C"), '{}')
    from public.list_listing_page_changes()
    where changed_at = now()
  );
end;
$$;
create function pg_temp.sale_one(p_assignments text) returns text[] language sql as $$
  select pg_temp.moved_by(
    'update public.auction_sales set ' || p_assignments || ' where id = ''d9980000-0000-4000-8000-000000000001'''
  );
$$;

-- Premier passage -------------------------------------------------------------------------------------------------

select is_empty('select * from public.refresh_listing_page_changes()', 'le premier passage n''annonce aucun changement');
select cmp_ok(
  (select count(*) from public.list_listing_page_changes()), '>=', 5::bigint, 'mais il enregistre chaque page'
);
select is(
  pg_temp.changed_on('tribunal', 'essai_998_a'), '2026-09-20 08:00+00'::timestamptz,
  'au départ, la date est la plus récente des ventes présentes'
);
select is(
  pg_temp.changed_on('department', 'Z9'), '2026-09-15 08:00+00'::timestamptz,
  'une vente en quarantaine ne donne pas sa date'
);
select is(pg_temp.changed_on('tribunal', 'essai_998_b'), null::timestamptz, 'un tribunal sans vente publique n''a pas de date');
select isnt(pg_temp.changed_on('hearings', ''), null::timestamptz, 'la page des audiences a une date');

-- Ce qui ne change rien -------------------------------------------------------------------------------------------

select is_empty('select * from public.refresh_listing_page_changes()', 'un second passage n''annonce rien');
select is(pg_temp.moved_by('select 1'), '{}'::text[], 'un simple recalcul n''avance aucune date');
select is(
  pg_temp.sale_one('last_seen_at = now(), updated_at = now(), description = ''Autre texte'', address = ''1 rue Essai'', postal_code = ''99000'''),
  '{}'::text[],
  'une relecture, un texte ou une adresse n''avancent aucune date'
);
select is(pg_temp.sale_one('starting_price_eur = 90000.00'), '{}'::text[], 'le même prix écrit autrement non plus');
select is(
  pg_temp.moved_by('set local timezone = ''Asia/Tokyo'''), '{}'::text[],
  'le fuseau de l''appelant n''y change rien'
);
set local timezone = 'UTC';

-- Ce qui change ---------------------------------------------------------------------------------------------------

select is(
  pg_temp.sale_one('starting_price_eur = 95000'),
  array['catalogue:', 'department:Z8', 'hearings:', 'tribunal:essai_998_a'],
  'un prix avance les seules pages qui montrent la vente'
);
update public.auction_sales set starting_price_eur = 95500 where id = 'd9980000-0000-4000-8000-000000000001';
select set_eq(
  'select kind || '':'' || key from public.refresh_listing_page_changes()',
  array['catalogue:', 'department:Z8', 'hearings:', 'tribunal:essai_998_a'],
  'le passage rend les pages qui viennent de changer'
);
select is(cardinality(pg_temp.sale_one('app_surface_m2 = 81')), 4, 'une surface les avance');
select is(cardinality(pg_temp.sale_one('property_type = ''land''')), 4, 'un type de bien les avance');
select is(cardinality(pg_temp.sale_one('sale_date = sale_date + interval ''1 hour''')), 4, 'une date les avance');
select is(
  pg_temp.sale_one('sale_verification_status = ''conflict'''), array['hearings:'],
  'une date en conflit retire la vente des seules audiences'
);
select is(
  pg_temp.sale_one('starting_price_eur = 96000'),
  array['catalogue:', 'department:Z8', 'tribunal:essai_998_a'],
  'qui ne suivent alors plus son prix'
);
select is(
  pg_temp.sale_one('sale_verification_status = ''verified'''), array['hearings:'],
  'une date confirmée l''y remet'
);
select is(
  pg_temp.moved_by($$ update public.auction_sales set starting_price_eur = 61000
    where id = 'd9980000-0000-4000-8000-000000000003' $$),
  array['catalogue:', 'department:Z9'],
  'une vente notariale n''avance aucun tribunal'
);
select is(
  pg_temp.sale_one('status = ''postponed'''),
  array['catalogue:', 'department:Z8', 'hearings:', 'tribunal:essai_998_a'],
  'une vente reportée avance ses pages et quitte les audiences'
);
select is(
  pg_temp.sale_one('raw_payload = raw_payload || ''{"sale_date_role": "new_hearing"}'''),
  array['catalogue:', 'department:Z8', 'tribunal:essai_998_a'],
  'sa nouvelle date aussi'
);

-- Une vente dont la date passe. L'heure est figée dans la transaction : on enregistre l'empreinte qu'avait la page selon
-- que la date était passée ou non.
create function pg_temp.recorded_with_past_date(p_past boolean) returns text[] language sql as $$
  select pg_temp.moved_by(format($sql$
    update app_private.listing_page_changes known
    set fingerprint = (
      select md5(
        jsonb_build_array(
          s.id, s.city, s.property_type, s.sale_venue_type, s.status, extract(epoch from s.sale_date), %L::boolean, null,
          trim_scale(s.starting_price_eur), trim_scale(s.app_surface_m2)
        )::text
      )
      from public.auction_sales s
      where s.id = 'd9980000-0000-4000-8000-000000000003'
    )
    where known.kind = 'department' and known.key = 'Z9'
  $sql$, p_past));
$$;
select is(pg_temp.recorded_with_past_date(false), '{}'::text[], 'une vente dont la date reste à venir ne change rien');
select is(
  pg_temp.recorded_with_past_date(true), array['department:Z9'],
  'une vente dont la date change de côté avance sa page'
);

-- Un jour seul est enregistré à minuit UTC : il n'est passé que le lendemain, à Paris, comme sur les pages.
update public.auction_sales
set sale_date = (current_timestamp at time zone 'Europe/Paris')::date::timestamp at time zone 'UTC',
    raw_payload = '{"date_precision": "day"}'
where id = 'd9980000-0000-4000-8000-000000000003';
do $$ begin perform public.refresh_listing_page_changes(); end $$;
select is(pg_temp.recorded_with_past_date(false), '{}'::text[], 'un jour seul n''est pas passé le jour même');

-- Une vente ouverte aux offres plusieurs jours suit sa clôture, comme les pages : ni son ouverture, ni l'heure qu'il est
-- entre les deux ne changent sa ligne.
create function pg_temp.open_between(p_opens interval, p_closes interval) returns text language sql as $$
  select format(
    $sql$
      update public.auction_sales
      set sale_date = current_timestamp + %L::interval,
          raw_payload = '{}',
          sale_procedure = jsonb_build_object('sale_window', jsonb_build_object(
            'opens_at', to_char((current_timestamp + %L::interval) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'),
            'closes_at', to_char((current_timestamp + %L::interval) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')
          ))
      where id = 'd9980000-0000-4000-8000-000000000003'
    $sql$, p_opens, p_opens, p_closes
  );
$$;
select is(
  pg_temp.moved_by(pg_temp.open_between('1 hour', '5 days')), array['catalogue:', 'department:Z9'],
  'une clôture publiée avance ses pages'
);
select is(
  pg_temp.moved_by(pg_temp.open_between('-1 hour', '5 days')), '{}'::text[], 'l''ouverture des offres n''en avance aucune'
);
select is(
  pg_temp.moved_by(pg_temp.open_between('-1 hour', '6 days')), array['catalogue:', 'department:Z9'],
  'une clôture déplacée les avance'
);

create function pg_temp.close_at(p_opens text, p_closes text, p_sale text, p_venue text default 'notary')
returns timestamptz language sql as $$
  select app_private.sale_offers_close_at(
    p_sale::timestamptz, p_venue,
    jsonb_build_object('sale_window', jsonb_build_object('opens_at', p_opens, 'closes_at', p_closes))
  );
$$;
select is(
  pg_temp.close_at('2027-01-08T08:00:00Z', '2027-01-14T13:00:00Z', '2027-01-08 08:00+00'), '2027-01-14 13:00+00'::timestamptz,
  'plusieurs jours : la clôture'
);
select is(
  pg_temp.close_at('2027-01-08T08:00:00Z', '2027-01-08T23:00:00Z', '2027-01-08 08:00+00'), null::timestamptz,
  'un seul jour, même jusqu''à minuit : la date de vente'
);
select is(
  pg_temp.close_at('2027-01-08T08:00:00Z', '2027-01-14T13:00:00Z', '2027-02-20 08:00+00'), null::timestamptz,
  'une vente d''une autre date n''a pas cette clôture'
);
select is(
  pg_temp.close_at('2027-01-08T08:00:00Z', '2027-01-14T13:00:00Z', '2027-01-08 08:00+00', 'tribunal'), null::timestamptz,
  'une audience au tribunal n''a pas de clôture'
);
select is(
  pg_temp.close_at('2027-01-08T08:00:00Z', '14 janvier', '2027-01-08 08:00+00'), null::timestamptz,
  'une clôture illisible laisse la date de vente'
);
select ok(
  not has_function_privilege('anon', 'app_private.sale_offers_close_at(timestamptz,text,jsonb)', 'execute'),
  'le calcul reste fermé au navigateur'
);

-- Une page qui se vide est rendue aussi (clé d'essai sans aucune vente).
insert into app_private.listing_page_changes (kind, key, fingerprint, changed_at)
values ('tribunal', 'essai_998_b', 'ancienne', '2020-01-01 00:00+00');
select set_eq(
  'select kind || '':'' || key from public.refresh_listing_page_changes()',
  array['tribunal:essai_998_b'], 'une page qui vient de se vider est rendue'
);

-- Retrait ---------------------------------------------------------------------------------------------------------

select is(
  pg_temp.moved_by($$ update public.auction_sales set status = 'cancelled'
    where id in ('d9980000-0000-4000-8000-000000000001', 'd9980000-0000-4000-8000-000000000002') $$),
  array['catalogue:', 'department:Z8', 'hearings:', 'tribunal:essai_998_a'],
  'des ventes retirées avancent leurs pages, vides ou non'
);
select is(pg_temp.moved_by('select 1'), '{}'::text[], 'une page vide n''avance qu''une fois');
select is(
  pg_temp.moved_by($$ update public.auction_sales set raw_payload = '{}'
    where id = 'd9980000-0000-4000-8000-000000000004' $$),
  array['catalogue:', 'department:Z9', 'hearings:', 'tribunal:essai_998_b'],
  'une vente qui redevient publique date sa page du jour, pas de sa collecte'
);

-- Rôles -----------------------------------------------------------------------------------------------------------

set local role anon;
select cmp_ok((select count(*) from public.list_listing_page_changes()), '>=', 5::bigint, 'le rôle anonyme lit les dates');
select throws_ok('select public.refresh_listing_page_changes()', '42501', null, 'et ne les met pas à jour');
reset role;
set local role service_role;
select lives_ok('select * from public.refresh_listing_page_changes()', 'le serveur rafraîchit');
reset role;

select * from finish();
rollback;
