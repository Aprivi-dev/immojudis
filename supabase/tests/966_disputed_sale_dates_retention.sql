-- Dates de vente en désaccord (20270104100000) : une vente à venir est close 30 jours après la plus tardive. Les cas de la
-- règle sont dans services/data-pipeline/tests/test_disputed_sale_dates_retention.py. Ici : les droits, l'affichage
-- inchangé, et la suite (statut, purge), avec les vrais déclencheurs.
begin;

select plan(8);

select ok(
  not has_function_privilege('anon', 'app_private.latest_disputed_date(jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.latest_disputed_date(jsonb)', 'execute')
  and has_function_privilege('service_role', 'app_private.latest_disputed_date(jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.unknown_end_margin()', 'execute')
  and has_function_privilege('service_role', 'app_private.unknown_end_margin()', 'execute')
  and not has_function_privilege('authenticated', 'public.mark_elapsed_auction_sales()', 'execute')
  and has_function_privilege('service_role', 'public.mark_elapsed_auction_sales()', 'execute'),
  'only the service role runs these functions'
);

create function pg_temp.sale(n integer) returns uuid language sql immutable as
  $$ select ('c9660000-1000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.written(p_days integer) returns text language sql stable as
  $$ select to_char((now() + make_interval(days => p_days)) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') || '+00:00' $$;

insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, raw_payload, sale_procedure,
  address, city, department, property_type, starting_price_eur, app_surface_m2, latitude, longitude
)
select pg_temp.sale(f.n), 'retention-966', 'https://example.test/r966/' || f.n, 'Sale ' || f.n, 'upcoming',
       now() + make_interval(days => f.kept),
       jsonb_build_object('source_conflicts', jsonb_build_array(jsonb_build_object(
         'field', 'sale_date', 'selected', pg_temp.written(f.kept), 'alternative', f.other
       ))), '{}',
       '1 rue Haute', 'Villeneuve', '33', 'apartment', 60000, 50, 44.837812, -0.579234
  from (values
    (1, -50, pg_temp.written(-31)),  -- toutes les dates passées, marge écoulée
    (2, -50, pg_temp.written(-29)),  -- toutes passées, dans la marge
    (3, -50, 'illisible'),
    (4, -50, pg_temp.written(-31)),  -- marge écoulée, ligne d'avant la migration
    (5, 20, pg_temp.written(3)),     -- date retenue à venir
    (6, -20, pg_temp.written(3))     -- date retenue passée, l'autre à venir
  ) as f(n, kept, other);

select is(
  (select array_agg(sale.id order by sale.id)
     from public.auction_sales sale
    where sale.source_url like 'https://example.test/r966/%'
      and app_private.sale_catalogue_projection_is_live(
            sale.catalogue_expiry_materialized, sale.catalogue_expiry_deadline, sale.sale_date,
            sale.catalogue_expiry_fallback, sale.catalogue_state_observed_at, sale.catalogue_state_end_estimate
          )),
  array[pg_temp.sale(5)],
  'only the kept date decides whether the catalogue shows a sale, as before'
);
select is(
  (select count(*) from public.auction_sales
    where source_url like 'https://example.test/r966/%' and catalogue_expiry_deadline is not null),
  0::bigint,
  'no catalogue cutoff is written while the dates are disputed'
);

-- La ligne 4 est dans l'état d'avant la migration : aucune échéance enregistrée.
do $$
declare
  v_suspended name[] := app_private.suspend_ordinary_sale_triggers();
begin
  update public.auction_sales set retention_deadline = null where id = pg_temp.sale(4);
  perform app_private.resume_ordinary_sale_triggers(v_suspended);
end;
$$;

set local role service_role;
select is(public.mark_elapsed_auction_sales(), 1, 'one sale is marked as past');
reset role;
select is(
  (select array_agg(status order by id) from public.auction_sales where source_url like 'https://example.test/r966/%'),
  array['past', 'upcoming', 'upcoming', 'upcoming', 'upcoming', 'upcoming'],
  'the one whose margin is over; a stored row without deadline waits for the repair'
);

select count(*) from public.bridge_auction_sales_to_outcome_graph();
set local role service_role;
select is(
  (public.purge_expired_auction_sales(now(), 25) ->> 'deleted')::integer, 1, 'the ordinary purge deletes it'
);
select is(
  (public.purge_expired_auction_sales(now(), 25) ->> 'deleted')::integer, 0, 'and nothing else'
);
reset role;
select is(
  (select array_agg(id order by id) from public.auction_sales where source_url like 'https://example.test/r966/%'),
  array[pg_temp.sale(2), pg_temp.sale(3), pg_temp.sale(4), pg_temp.sale(5), pg_temp.sale(6)],
  'the five other sales are kept'
);

select * from finish();
rollback;
