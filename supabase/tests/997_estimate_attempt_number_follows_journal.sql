begin;

select plan(9);

-- 20270105001100 : le numéro d'un essai d'estimation suit la ligne d'attente et le journal. Lignes inventées, annulées en
-- fin de test.

insert into public.auction_sales (id, source_name, source_url, status, sale_date, city, property_type)
values
  ('d9970000-0000-4000-8000-000000000001', 'licitor', 'https://example.test/997/01', 'upcoming',
    current_timestamp + interval '30 days', 'Bordeaux', 'house'),
  ('d9970000-0000-4000-8000-000000000002', 'licitor', 'https://example.test/997/02', 'upcoming',
    current_timestamp + interval '30 days', 'Pau', 'house');

-- Les autres lignes d'attente éventuelles ne sont pas dues.
update public.auction_sale_market_estimates set next_refresh_at = statement_timestamp() + interval '1 year'
  where auction_sale_id::text not like 'd9970000-%';

create function pg_temp.journal(p_sale uuid, p_number integer) returns void language sql as $$
  insert into public.valuation_estimate_attempts
    (auction_sale_id, attempt_number, request_source, input_fingerprint, outcome, latency_ms)
  values (p_sale, p_number, 'worker', 'essai', 'ready', 10);
$$;

-- Réservation d'une vente -------------------------------------------------------------------------------------

select is(
  (select attempt_count from public.claim_auction_sale_market_estimate(
    'd9970000-0000-4000-8000-000000000001', statement_timestamp() + interval '1 minute', 90)),
  1,
  'le premier essai porte le numéro 1'
);
select pg_temp.journal('d9970000-0000-4000-8000-000000000001', 1);

update public.auction_sales set status = 'cancelled' where id = 'd9970000-0000-4000-8000-000000000001';
update public.auction_sales set status = 'upcoming' where id = 'd9970000-0000-4000-8000-000000000001';
select is(
  (select attempt_count from public.auction_sale_market_estimates
    where auction_sale_id = 'd9970000-0000-4000-8000-000000000001'),
  0,
  'une vente redevenue active a une ligne d''attente neuve'
);
select is(
  (select attempt_count from public.claim_auction_sale_market_estimate(
    'd9970000-0000-4000-8000-000000000001', statement_timestamp() + interval '1 minute', 90)),
  2,
  'son essai suivant prend le numéro qui suit le journal'
);
select lives_ok(
  $$ select pg_temp.journal('d9970000-0000-4000-8000-000000000001', 2) $$,
  'et le journal l''accepte'
);

-- Réservation par lot -----------------------------------------------------------------------------------------

select pg_temp.journal('d9970000-0000-4000-8000-000000000002', 7);
select results_eq(
  $$ select auction_sale_id, attempt_count
       from public.claim_auction_sale_market_estimates(10, statement_timestamp() + interval '1 minute', 300)
      order by auction_sale_id $$,
  $$ values ('d9970000-0000-4000-8000-000000000002'::uuid, 8) $$,
  'le lot suit le journal, et ne rend pas une vente déjà réservée'
);

-- Un essai sans ligne de journal compte quand même : le numéro ne recule jamais -------------------------------

select is(
  (select attempt_count from public.claim_auction_sale_market_estimate(
    'd9970000-0000-4000-8000-000000000002', statement_timestamp() + interval '1 hour', 90)),
  9,
  'un essai jamais journalisé fait avancer le numéro'
);
select results_eq(
  $$ select attempt_count
       from public.claim_auction_sale_market_estimates(10, statement_timestamp() + interval '2 hours', 300)
      order by attempt_count $$,
  $$ values (3), (10) $$,
  'le lot avance d''un essai pour chaque vente'
);

-- Droits ------------------------------------------------------------------------------------------------------

select ok(
  has_function_privilege('service_role', 'public.claim_auction_sale_market_estimate(uuid,timestamptz,integer)', 'execute')
  and has_function_privilege('service_role', 'public.claim_auction_sale_market_estimates(integer,timestamptz,integer)', 'execute')
  and has_table_privilege('service_role', 'public.valuation_estimate_attempts', 'select'),
  'le serveur réserve et lit le journal'
);
select ok(
  not has_function_privilege('anon', 'public.claim_auction_sale_market_estimate(uuid,timestamptz,integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_auction_sale_market_estimate(uuid,timestamptz,integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_auction_sale_market_estimates(integer,timestamptz,integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_auction_sale_market_estimates(integer,timestamptz,integer)', 'execute'),
  'les deux réservations restent fermées au navigateur'
);

select * from finish();
rollback;
