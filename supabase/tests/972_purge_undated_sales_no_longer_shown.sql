-- Ventes masquées sans date exploitable (20270104190000) : la purge ordinaire supprime celles de la liste, avec les vrais
-- déclencheurs, et rend leurs déblocages, sauf vente reportée ou adjugée. Les contrôles de la liste sont dans 970_undated_sales_no_longer_shown.sql.
begin;

select plan(17);

create function pg_temp.sale(p_n integer) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8972-' || lpad(p_n::text, 12, '0'))::uuid $$;

create function pg_temp.account(p_n integer) returns uuid language sql immutable as
  $$ select ('c9720000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.purchase(p_n integer) returns uuid language sql immutable as
  $$ select ('c9720000-3000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;

-- Archives refusées : les adresses des ventes 0 (sans date) et 13 (datée, passée) ont été archivées sous un autre nom de source.
insert into public.auction_sales (id, source_name, source_url, title)
select pg_temp.sale(n), 'former-972', 'https://example.test/r972/' || n, 'Former sale ' || n from unnest(array[0, 13]) as n;
do $$ begin perform public.bridge_auction_sales_to_outcome_graph(); end $$;
delete from public.auction_sales where source_name = 'former-972';

-- 1 : à supprimer. 2 : disparue depuis moins de 30 jours. 3 : encore affichée. 4 : au catalogue (fiche de l'État revue
-- aujourd'hui). 5 : reportée, une source donne une date de moins de 180 jours. 6 : dates en désaccord, l'une à venir.
-- 7 : reportée sans aucune date, à supprimer. 8 et 9 : à supprimer, leur adresse a déjà une trace. 11 : adjugée, à supprimer.
-- 12 : à supprimer, son annonce est reprise par la 4. 0 : à supprimer, mais son archive statistique est refusée. Toutes sans
-- date de vente.
insert into public.auction_sales (
  id, source_name, source_url, title, status, sale_date, raw_payload, sale_procedure, last_seen_at, observations,
  address, city, department, property_type, starting_price_eur, app_surface_m2, latitude, longitude
)
select pg_temp.sale(n), 'retention-972', 'https://example.test/r972/' || n, 'Sale ' || n, status, null, raw, '{}',
       now() - interval '60 days', observations, '1 rue Haute', 'Villeneuve', '33', 'apartment', 60000, 50, 44.837812, -0.579234
  from (values
    (1, 'withdrawn', '{}'::jsonb, '[]'::jsonb),
    (2, 'withdrawn', '{}', '[]'),
    (3, 'withdrawn', '{}', '[]'),
    (4, 'upcoming', jsonb_build_object('source_name', 'cessions_etat', 'state_listing', jsonb_build_object(
       'active', true, 'observed_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))), '[]'),
    (5, 'postponed', '{}', jsonb_build_array(jsonb_build_object(
       'source_name', 'retention-972', 'sale_date', to_char(now() - interval '100 days', 'YYYY-MM-DD')))),
    (6, 'unknown', jsonb_build_object('source_conflicts', jsonb_build_array(jsonb_build_object(
       'field', 'sale_date', 'selected', null, 'alternative', to_char(now() + interval '40 days', 'YYYY-MM-DD')))), '[]'),
    (7, 'postponed', '{}', '[]'),
    (8, 'withdrawn', '{}', '[]'),
    (9, 'unknown', '{}', '[]'),
    (11, 'adjudicated', '{}', '[]'),
    (12, 'unknown', '{}', '[]'),
    (0, 'unknown', '{}', '[]')
  ) as sale(n, status, raw, observations);
update public.auction_sales set source_urls = '["https://example.test/r972/12"]' where id = pg_temp.sale(4);

insert into app_private.auction_sale_source_presence (
  sale_id, source_name, availability, state, absent_inventories, absent_since, checked_at
)
select pg_temp.sale(n), 'retention-972', 'available', case when n = 3 then 'present' else 'absent' end,
       case when n = 3 then 0 else 2 end,
       case n when 3 then null when 2 then now() - interval '29 days' else now() - interval '31 days' end, now()
  from generate_series(0, 12) as n where n <> 10
on conflict (sale_id, source_name) do update
  set state = excluded.state, absent_inventories = excluded.absent_inventories, absent_since = excluded.absent_since,
      checked_at = excluded.checked_at;

insert into public.auction_sale_retention_tombstones (source_url, sale_date) values
  ('https://example.test/r972/8', now() + interval '90 days'), ('https://example.test/r972/9', null);

-- 10 : vente datée, passée, au même compte que la 9 : la règle ordinaire ne rend rien.
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values (pg_temp.sale(10), 'retention-972', 'https://example.test/r972/10', 'Sale 10', 'past', now() - interval '3 days'),
       (pg_temp.sale(13), 'retention-972', 'https://example.test/r972/13', 'Sale 13', 'past', now() - interval '4 days');

-- Le compte 1 suit la vente 1 (retirée) et l'a achetée ; le compte 2 a acheté la vente 7 (reportée) ; le compte 3 a débloqué
-- gratuitement la vente 9 (statut inconnu), le compte 4 la vente 10, le compte 5 la vente 11 et le compte 6 la vente 12.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select pg_temp.account(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'undated-' || n || '@retention972.example.test', '', now(), now(), now(), '{}', '{}'
  from generate_series(1, 6) as n;
insert into public.user_favorites (user_id, sale_id) values (pg_temp.account(1), pg_temp.sale(1));
insert into public.sale_unlock_purchases (id, user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at)
select pg_temp.purchase(n), pg_temp.account(n), pg_temp.sale(sale), 'pi_972_' || n, 1900, 'eur', 'paid', 'unlocked',
       now() - interval '60 days'
  from (values (1, 1), (2, 7)) as bought(n, sale);
insert into public.user_sale_unlocks (user_id, sale_id, source, purchase_id) values
  (pg_temp.account(1), pg_temp.sale(1), 'purchase', pg_temp.purchase(1)),
  (pg_temp.account(2), pg_temp.sale(7), 'purchase', pg_temp.purchase(2)),
  (pg_temp.account(3), pg_temp.sale(9), 'free', null),
  (pg_temp.account(4), pg_temp.sale(10), 'free', null),
  (pg_temp.account(5), pg_temp.sale(11), 'free', null),
  (pg_temp.account(6), pg_temp.sale(12), 'free', null);

select ok(app_private.auction_sale_is_publicly_visible(pg_temp.sale(4)), 'sale 4 is in the catalogue');

select is(
  (select array_agg(due.id order by due.id) from app_private.sales_due_for_purge(now()) as due(id, undated)
    where due.undated),
  (select array_agg(pg_temp.sale(n) order by n) from unnest(array[0, 1, 7, 8, 9, 11, 12]) as n),
  'only the hidden sales no longer shown for thirty days are due'
);

select throws_ok(
  $$ select public.purge_expired_auction_sales(now(), 25) $$, '23514',
  'An existing Outcome bridge conflicts with the catalogue source identity.',
  'the refused archive of a dated sale still stops the purge'
);
update public.auction_sales set status = 'upcoming', sale_date = now() + interval '20 days' where id = pg_temp.sale(13);
select is(
  public.purge_expired_auction_sales(now(), 25), '{"deleted": 1, "remaining": 7, "busy": false}'::jsonb,
  'one sale per call, and the others are left to purge'
);
do $$ begin
  for i in 1..10 loop perform public.purge_expired_auction_sales(now(), 1); end loop;
end $$;
select is(
  (select array_agg(id order by id) from public.auction_sales where source_name = 'retention-972'),
  (select array_agg(pg_temp.sale(n) order by n) from unnest(array[0, 2, 3, 4, 5, 6, 13]) as n),
  'the ordinary purge deletes them, and keeps the others and the one whose archive is refused'
);
select is(
  public.purge_expired_auction_sales(now(), 25), '{"deleted": 0, "remaining": 1, "busy": false}'::jsonb,
  'the sale whose archive is refused stays counted'
);
select results_eq(
  $$ select right(source_url, 1), sale_date from public.auction_sale_retention_tombstones
      where source_url like 'https://example.test/r972/_' order by source_url $$,
  $$ values ('1', now()), ('7', now()), ('8', now() + interval '90 days'), ('9', null::timestamptz) $$,
  'the trace carries the purge time, and an earlier trace is neither moved back nor opened'
);

-- L'annonce 1 republiée à la même adresse.
prepare republish(timestamptz) as
  insert into public.auction_sales (source_name, source_url, title, status, sale_date)
  values ('retention-972', 'https://example.test/r972/1', 'Sale 1', 'upcoming', $1);
select throws_ok($$ execute republish(null) $$, '23505', 'This auction sale date was retired by retention.', 'refused without a date');
select throws_ok(
  $$ execute republish(now() - interval '1 day') $$, '23505', 'This auction sale date was retired by retention.',
  'refused with a past date'
);
select lives_ok($$ execute republish(now() + interval '20 days') $$, 'accepted with a date to come');
select is(
  (select count(*)::integer from public.auction_sales
    where source_url = 'https://example.test/r972/1' and id in (select due.sale_id from app_private.sales_due_for_purge(now()) due)),
  0, 'the sale that came back is not due'
);
select is(
  array[app_private.sale_unlock_credits_available(pg_temp.account(1)), app_private.sale_unlock_credits_available(pg_temp.account(2))],
  array[1, 0], 'a bought sale is given back as a credit, unless it is postponed'
);
select is(
  (select array_agg(app_private.sale_unlocks_used(pg_temp.account(n)) order by n) from generate_series(3, 5) as n),
  array[0, 1, 1], 'a free unlock is given back too, but not the one of a dated or adjudicated sale'
);
select is(
  (select sale_id from public.user_sale_unlocks where user_id = pg_temp.account(6)),
  pg_temp.sale(4), 'an unlock carried to the sale that took over the listing is kept'
);
select is(
  (select count(*)::integer from public.user_sale_unlocks where user_id = pg_temp.account(2) and sale_id is null),
  1, 'the unlock of the postponed sale is detached and still counts'
);
select is(
  (select count(*)::integer from public.user_favorites where user_id = pg_temp.account(1)),
  0, 'the favorite leaves with the sale'
);
select is(
  (select count(*)::integer from public.user_followed_sale_snapshots where user_id = pg_temp.account(1)),
  0, 'without a past date, the favorite leaves no snapshot'
);

select * from finish();
rollback;
