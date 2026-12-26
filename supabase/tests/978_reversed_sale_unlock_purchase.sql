-- Achat à l'unité dont le paiement est déjà remboursé en totalité ou contesté quand il est enregistré (20270104235000) :
-- ni vente ouverte, ni crédit, mêmes contrôles que l'accord du paiement ; contestation gagnée, l'accès s'ouvre.
begin;

select plan(30);

-- Fixtures : 01 compte gratuit ; 02 abonné Analyse (son paiement donnerait un crédit).
insert into auth.users (id, email)
values
  ('c9780000-0000-4000-8000-000000000001', 'free@refunded978.example.test'),
  ('c9780000-0000-4000-8000-000000000002', 'analyse@refunded978.example.test');
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('c9780000-0000-4000-8000-000000000002', 'analyse', 'active', now() + interval '30 days');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select ('c9780000-1000-4000-8000-00000000000' || n)::uuid, 'refunded-purchase-test',
  'https://example.test/refunded-purchase/' || n, 'Refunded purchase ' || n, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 8) n;

-- Achats : 1 en attente, 2 expiré, 3 en attente (abonné), 4 en attente (sera accordé d'abord) ; contestés : 5 (gagné),
-- 6 (perdu), 7 (abonné, gagné), 8 (déjà perdu).
insert into public.sale_unlock_purchases (id, user_id, sale_id, checkout_session_id, amount_cents, currency, state)
select ('c9780000-3000-4000-8000-00000000000' || n)::uuid,
  ('c9780000-0000-4000-8000-00000000000' || case when n in (3, 7) then 2 else 1 end)::uuid,
  ('c9780000-1000-4000-8000-00000000000' || n)::uuid,
  'cs_978_' || n, 1900, 'eur', case n when 2 then 'expired' else 'pending' end
from generate_series(1, 8) n;

create function pg_temp.reversed(n integer, state text default 'refunded', amount integer default 1900)
returns boolean
language sql
as $$
  select public.record_reversed_sale_unlock_purchase(
    ('c9780000-3000-4000-8000-00000000000' || n)::uuid,
    ('c9780000-0000-4000-8000-00000000000' || case when n in (3, 7) then 2 else 1 end)::uuid,
    ('c9780000-1000-4000-8000-00000000000' || n)::uuid,
    'cs_978_' || n, 'pi_978_' || n, amount, 'eur', 'evt_978_' || n, '2027-01-02T10:00:00Z', state
  );
$$;
create function pg_temp.granted(n integer)
returns boolean
language sql
as $$
  select granted from public.grant_purchased_sale_unlock(
    ('c9780000-3000-4000-8000-00000000000' || n)::uuid, 'c9780000-0000-4000-8000-000000000001',
    ('c9780000-1000-4000-8000-00000000000' || n)::uuid,
    'cs_978_' || n, 'pi_978_' || n, 1900, 'eur', 'evt_978_grant_' || n, '2027-01-02T09:00:00Z'
  );
$$;

select ok(
  not has_function_privilege('anon', 'public.record_reversed_sale_unlock_purchase(uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.record_reversed_sale_unlock_purchase(uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.record_reversed_sale_unlock_purchase(uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text)', 'EXECUTE'),
  'only the service role records a reversed purchase'
);

select throws_ok(
  $$select pg_temp.reversed(1, 'refunded', 1800)$$, '23514', 'Sale unlock purchase amount or currency mismatch.',
  'a payment that does not match the purchase is refused, as for a grant'
);
select is(
  (select state from public.sale_unlock_purchases where checkout_session_id = 'cs_978_1'), 'pending',
  'the refused payment changes nothing'
);

select is(pg_temp.reversed(1), true, 'a pending purchase is recorded as refunded');
select is(pg_temp.reversed(2), true, 'an expired purchase is recorded as refunded');
select is(pg_temp.reversed(3), true, 'a purchase that would give a credit is recorded as refunded');
select results_eq(
  $$select checkout_session_id, state, payment_intent_id, last_event_id, last_event_created, paid_at
      from public.sale_unlock_purchases where checkout_session_id in ('cs_978_1', 'cs_978_2', 'cs_978_3') order by 1$$,
  $$select 'cs_978_' || n, 'refunded', 'pi_978_' || n, 'evt_978_' || n,
           extract(epoch from '2027-01-02T10:00:00Z'::timestamptz)::bigint, '2027-01-02T10:00:00Z'::timestamptz
      from generate_series(1, 3) n$$,
  'the payment is kept with its refund'
);
select is(
  (select count(*)::integer from public.user_sale_unlocks where user_id::text like 'c9780000-%'), 0,
  'no sale is unlocked'
);
select is(
  app_private.sale_unlock_credits_available('c9780000-0000-4000-8000-000000000001')
    + app_private.sale_unlock_credits_available('c9780000-0000-4000-8000-000000000002'),
  0,
  'no credit is left'
);
select is(pg_temp.reversed(1), false, 'the same event replayed changes nothing');
select is(pg_temp.granted(1), false, 'a later grant of the refunded purchase opens nothing');

-- Achat déjà accordé, dont le remboursement n'est pas encore connu de la base.
select pg_temp.granted(4);
select is(pg_temp.reversed(4), true, 'a purchase granted earlier becomes refunded');
select is(
  (select count(*)::integer from public.user_sale_unlocks where user_id::text like 'c9780000-%'), 0,
  'and its unlock is removed'
);

-- Paiement contesté.
create function pg_temp.settled(n integer, state text)
returns boolean
language sql
as $$
  select public.record_sale_unlock_payment_state(
    'pi_978_' || n, state, 'evt_978_closed_' || n, extract(epoch from '2027-01-09T10:00:00Z'::timestamptz)::bigint
  );
$$;
-- La vente est-elle ouverte au compte ?
create function pg_temp.sale_open(n integer)
returns boolean
language plpgsql
as $$
declare
  v_open boolean;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"c9780000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  v_open := app_private.current_user_unlocked_sale(('c9780000-1000-4000-8000-00000000000' || n)::uuid);
  perform set_config('request.jwt.claims', '', true);
  return v_open;
end;
$$;

select throws_ok(
  $$select pg_temp.reversed(5, 'paid')$$, '22023', 'Invalid reversed sale unlock payment state.',
  'a payment that is not reversed goes through the grant'
);
select is(pg_temp.reversed(5, 'disputed'), true, 'a purchase already under dispute is recorded as disputed');
select is(
  (select state from public.sale_unlock_purchases where checkout_session_id = 'cs_978_5'), 'disputed',
  'the purchase carries the dispute'
);
select is(pg_temp.sale_open(5), false, 'the sale stays closed while the dispute lasts');
select is(pg_temp.granted(5), false, 'a later grant of the disputed purchase opens nothing');
select is(pg_temp.settled(5, 'paid'), true, 'the dispute is won');
select is(pg_temp.sale_open(5), true, 'and the sale opens');
select is(pg_temp.reversed(5, 'disputed'), false, 'the older payment event replayed does not close it again');
select is(pg_temp.sale_open(5), true, 'and the sale is still open');

select is(pg_temp.reversed(6, 'disputed'), true, 'another disputed purchase is recorded');
select is(pg_temp.settled(6, 'dispute_lost'), true, 'the dispute is lost');
select is(
  (select count(*)::integer from public.user_sale_unlocks
    where sale_id = 'c9780000-1000-4000-8000-000000000006'), 0,
  'and no unlock is left'
);

select pg_temp.reversed(7, 'disputed');
select is(
  app_private.sale_unlock_credits_available('c9780000-0000-4000-8000-000000000002'), 0,
  'a disputed purchase gives no credit'
);
select pg_temp.settled(7, 'paid');
select is(
  app_private.sale_unlock_credits_available('c9780000-0000-4000-8000-000000000002'), 1,
  'the credit is given once the dispute is won'
);

select is(pg_temp.reversed(8, 'dispute_lost'), true, 'a dispute already lost is recorded as such');
select is(
  (select count(*)::integer from public.user_sale_unlocks
    where sale_id = 'c9780000-1000-4000-8000-000000000008'), 0,
  'without any unlock'
);
select is(pg_temp.settled(8, 'paid'), false, 'and stays final');

select * from finish();
rollback;
