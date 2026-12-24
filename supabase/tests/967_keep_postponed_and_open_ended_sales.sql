-- Ventes gardées après leur date (20270104130000) : reportée sans nouvelle date (180 jours), en ligne dont seule l'ouverture est
-- connue (30 jours). Masquées comme avant, hors de la file de purge et de l'alerte de retard tant qu'elles sont gardées.
begin;

select plan(13);

select ok(
  not has_function_privilege('anon', 'app_private.sales_due_for_purge(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.sales_due_for_purge(timestamptz)', 'execute')
  and has_function_privilege('service_role', 'app_private.sales_due_for_purge(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.purge_expired_auction_sales(timestamptz, integer)', 'execute')
  and has_function_privilege('service_role', 'public.purge_expired_auction_sales(timestamptz, integer)', 'execute'),
  'only the service role reads the queue and purges'
);

create function pg_temp.sale(p_n integer) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8967-' || lpad(p_n::text, 12, '0'))::uuid $$;

insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, raw_payload, sale_procedure,
  address, city, department, property_type, starting_price_eur, app_surface_m2, latitude, longitude
)
select pg_temp.sale(f.n), 'retention-967', 'https://example.test/r967/' || f.n, 'Sale ' || f.n, f.status,
       now() + make_interval(hours => f.days * 24 - 1), f.raw::jsonb, '{}',
       '1 rue Haute', 'Villeneuve', '33', 'apartment', 60000, 50, 44.837812, -0.579234
  from (values
    -- Gardées : dans la marge.
    (1, 'postponed', -1, '{}'),
    (2, 'postponed', -179, '{}'),
    (3, 'upcoming', -10, '{"status": "Vente reportée"}'),
    (4, 'upcoming', -1, '{"sale_date_role": "opening"}'),
    (5, 'unknown', -29, '{"sale_date_role": "opening"}'),
    -- À supprimer : marge écoulée, ou rien n'est à attendre.
    (6, 'postponed', -180, '{}'),
    (7, 'postponed', 0, '{"sale_date_role": "new_hearing"}'),
    (8, 'upcoming', -30, '{"sale_date_role": "opening"}'),
    (9, 'upcoming', 0, '{}'),
    (10, 'past', 0, '{"sale_date_role": "opening"}'),
    -- Date à venir.
    (11, 'postponed', 5, '{}'),
    (12, 'upcoming', 5, '{"sale_date_role": "opening"}')
  ) as f(n, status, days, raw);

create function pg_temp.numbers(p_ids uuid[]) returns text language sql as
  $$ select string_agg(right(id::text, 2)::integer::text, ' ' order by id) from unnest(p_ids) as listed(id) $$;

select is(
  (select pg_temp.numbers(array_agg(sale.id)) from public.auction_sales sale
    where sale.source_name = 'retention-967' and app_private.auction_sale_is_publicly_visible(sale.id)),
  '11 12',
  'a kept sale leaves the catalogue at its date, as before'
);
select is(
  (select pg_temp.numbers(array_agg(due.id)) from app_private.sales_due_for_purge(now()) as due(id)
    where due.id in (select id from public.auction_sales where source_name = 'retention-967')),
  '6 7 8 9 10',
  'only the sales whose margin is over are due'
);
select is(
  (select count(*) from public.auction_sales
    where source_name = 'retention-967' and right(id::text, 2)::integer <= 5
      and (catalogue_expiry_deadline is not null or retention_deadline < now() + interval '24 hours')),
  0::bigint,
  'a kept sale has no elapsed deadline, so it is never counted as overdue nor marked past'
);

select public.mark_elapsed_auction_sales();
select is(
  (select pg_temp.numbers(array_agg(id)) from public.auction_sales
    where source_name = 'retention-967' and status = 'past' and right(id::text, 2)::integer <= 5),
  null,
  'marking elapsed sales leaves the kept ones alone'
);

-- Les ventes gardées sont plus anciennes que les ventes dues : elles ne prennent pas leur place.
do $$ begin
  for i in 1..12 loop perform public.purge_expired_auction_sales(now(), 1); end loop;
end $$;
select is(
  (select pg_temp.numbers(array_agg(id)) from public.auction_sales where source_name = 'retention-967'),
  '1 2 3 4 5 11 12',
  'the purge deletes the due sales and keeps the others'
);
select is(
  (public.purge_expired_auction_sales(now(), 1)->>'remaining')::integer,
  0,
  'a kept sale does not count as remaining'
);

-- Un créneau enfin lisible remplace la marge ; une nouvelle date reprend la règle ordinaire.
update public.auction_sales
   set raw_payload = raw_payload || jsonb_build_object('source_sale_schedule', jsonb_build_object(
         'opens_at', to_char(sale_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'closes_at', to_char((now() + interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
       ))
 where id = pg_temp.sale(4);
select is(
  (select catalogue_expiry_deadline from public.auction_sales where id = pg_temp.sale(4)),
  date_trunc('second', now() + interval '2 days'),
  'a readable window decides again'
);
update public.auction_sales set status = 'upcoming', sale_date = now() + interval '9 days' where id = pg_temp.sale(1);
select is(
  (select catalogue_expiry_deadline from public.auction_sales where id = pg_temp.sale(1)),
  now() + interval '9 days',
  'a new date follows the ordinary rule'
);
select is(
  (select count(*) from app_private.sales_due_for_purge(now() + interval '10 days') as due(id) where due.id = pg_temp.sale(1)),
  1::bigint,
  'and is purged after that date'
);

-- L'instant calculé par la collecte sur toutes les sources repousse la suppression, sauf si le sort de la vente est connu.
create function pg_temp.due_in(p_days integer) returns bigint language sql as
  $$ select count(*) from app_private.sales_due_for_purge(now() + make_interval(days => p_days)) as due(id)
      where due.id = pg_temp.sale(5) $$;
update public.auction_sales
   set raw_payload = jsonb_build_object(
         'kept_until', to_char((now() + interval '3 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')
       )
 where id = pg_temp.sale(5);
select is(
  array[pg_temp.due_in(2), pg_temp.due_in(4)], array[0, 1]::bigint[], 'kept until the latest end its sources announce'
);
select is(
  (select catalogue_expiry_deadline from public.auction_sales where id = pg_temp.sale(5)), null,
  'and never counted as overdue meanwhile'
);
update public.auction_sales set status = 'adjudicated' where id = pg_temp.sale(5);
select is(pg_temp.due_in(0), 1::bigint, 'an adjudicated sale does not wait');

select * from finish();
rollback;
