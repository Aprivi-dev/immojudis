-- 20270103170000 : la fin d'une pépite est celle de sa vente au catalogue, ou l'expiration de son évaluation si elle
-- vient avant. Lignes annulées en fin de test.
begin;

select plan(6);

update app_private.sale_pepite_settings set mode = 'on' where singleton;

-- Le jour d'aujourd'hui à Paris, sans heure : commencé, pas fini, quelle que soit l'heure du test.
create temporary table paris_today as
  select date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris' as starts_at;

-- 1 : aujourd'hui sans heure ; 2 : heure passée ; 3 : hier sans heure ; 4 : aujourd'hui sans heure, évaluée trop tôt ;
-- 5 : en ligne, ouverte il y a trois jours et pas encore close, plus évaluée depuis ;
-- 6 : outre-mer, séance dans une heure (l'instant enregistré est celui du lieu) ; 7 : outre-mer, séance passée ;
-- 8 : sans date ; 9 : outre-mer, hier sans heure (à l'heure de Paris, ce jour est fini).
insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, starting_price_eur, sale_venue_type,
  raw_payload, sale_procedure
)
select
  ('c9600000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
  'pepites-end-test', 'https://example.test/960/' || i, 'Pepite end ' || i, 'upcoming',
  case i
    when 2 then now() - interval '1 hour'
    when 3 then starts_at - interval '1 day'
    when 5 then now() - interval '3 days'
    when 6 then now() + interval '1 hour'
    when 7 then now() - interval '1 hour'
    when 8 then null
    when 9 then starts_at - interval '1 day'
    else starts_at
  end,
  100000, 'tribunal',
  case when i in (1, 3, 4, 9) then '{"date_precision": "day"}'::jsonb else '{}'::jsonb end,
  case
    when i = 5 then jsonb_build_object('sale_window', jsonb_build_object(
      'opens_at', to_char((now() - interval '3 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'closes_at', to_char((now() + interval '3 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ))
    when i in (6, 7, 9) then '{"sale_timezone": "America/Martinique"}'::jsonb
    else '{}'::jsonb
  end
from generate_series(1, 9) i cross join paris_today;

update public.auction_sale_market_estimates
   set status = 'ready', estimate = '{}'::jsonb, value_p10_eur = 150000, value_p50_eur = 200000,
       value_p90_eur = 260000, actionable = true, comparable_count = 12, confidence_score = 70,
       engine_kind = 'comparable_ensemble', model_version = 'pgtap-960-v1',
       computed_at = '2026-11-01 08:00:00Z'
 where auction_sale_id::text like 'c9600000-%';

insert into public.auction_sale_pepites (
  sale_id, rule_version, engine_version, regime_version, status, is_pepite, favorable_streak,
  reason_codes, details, input_starting_price_eur, input_estimate_computed_at, evaluated_at
)
select sale.id, 'pepite-v1', 'pgtap', 'pgtap', 'pepite', true, 2, array['pass:test_c_cost'], '{}'::jsonb,
  100000, '2026-11-01 08:00:00Z',
  least(now(), coalesce(sale.sale_date, now()))
    - case when sale.source_url like '%/4' then interval '37 hours' else interval '30 hours' end
from public.auction_sales sale
where sale.id::text like 'c9600000-%';

create temporary table visible as
  select right(sale.id::text, 1)::int as i, public.get_public_sale_pepite(sale.id) as pepite,
    exists (select 1 from public.get_public_sale_summary(sale.id)) as in_catalogue
  from public.auction_sales sale
  where sale.id::text like 'c9600000-%';

select is(
  (select array_agg(i order by i) from visible where in_catalogue), array[1, 4, 5, 6],
  'le catalogue montre les ventes dont la fin n''est pas passée'
);
select is(
  (select array_agg(i order by i) from visible where pepite), array[1, 6],
  'la pépite du jour reste, celle dont la vente est finie sort'
);
select ok(
  not (select pepite from visible where i = 4),
  'une évaluation de plus de 36 heures à la date de la vente ne publie rien'
);
select ok(
  not (select pepite from visible where i = 5),
  'une évaluation faite il y a plus de 60 heures ne publie plus rien : la pépite sort avant la clôture des offres'
);
select ok(
  not (select pepite from visible where i = 8) and not (select pepite from visible where i = 9),
  'ni une vente sans date, ni une vente d''outre-mer sans heure dont le jour est fini à Paris'
);

set local role anon;
select results_eq(
  $$ select id from public.list_public_pepite_sale_ids() as id where id::text like 'c9600000-%' order by id $$,
  $$ values ('c9600000-0000-4000-8000-000000000001'::uuid), ('c9600000-0000-4000-8000-000000000006'::uuid) $$,
  'la liste publique suit la même règle'
);
reset role;

select * from finish();
rollback;
