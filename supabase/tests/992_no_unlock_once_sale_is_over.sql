-- Un déblocage ne s'ouvre plus une fois la vente passée (migration 20270105000500) :
--   * au minuit du lieu pour une vente d'outre-mer, à la clôture pour un calendrier d'offres qui s'applique ;
--   * déblocage gratuit, crédit et achat à l'unité refusent alors, et l'état du déblocage le dit ;
--   * une vente déjà débloquée reste lisible, et un achat payé donne toujours la vente ou un crédit.
begin;

select plan(17);

-- La règle, à des instants choisis -------------------------------------------------------------------------
create function pg_temp.over_at(p_venue text, p_date text, p_procedure text, p_now text, p_status text default 'upcoming')
returns boolean language plpgsql as $$
declare v_over boolean;
begin
  execute 'select app_private.sale_is_over_at($1, $2, $3, $4, $5)' into v_over
    using p_status, p_date::timestamptz, p_venue, p_procedure::jsonb, p_now::timestamptz;
  return v_over;
exception when undefined_function then return null;
end $$;

select is(
  array[
    pg_temp.over_at('tribunal', '2099-02-10T00:00Z', '{"sale_timezone":"Indian/Reunion"}', '2099-02-10T19:59Z'),
    pg_temp.over_at('tribunal', '2099-02-10T00:00Z', '{"sale_timezone":"Indian/Reunion"}', '2099-02-10T20:00Z'),
    pg_temp.over_at('tribunal', '2099-02-10T00:00Z', '{"sale_timezone":"America/Martinique"}', '2099-02-11T03:59Z'),
    pg_temp.over_at('tribunal', '2099-02-10T00:00Z', '{"sale_timezone":"America/Martinique"}', '2099-02-11T04:00Z')
  ],
  array[false, true, false, true],
  'a day without a time ends at the midnight of the place of the sale'
);
select is(
  array[
    pg_temp.over_at('tribunal', '2099-02-10T00:00Z', '{}', '2099-02-10T22:59Z'),
    pg_temp.over_at('tribunal', '2099-02-10T13:00Z', '{"sale_timezone":"No/Where"}', '2099-02-10T22:59Z'),
    pg_temp.over_at('tribunal', '2099-02-10T13:00Z', '{}', '2099-02-10T23:00Z')
  ],
  array[false, false, true],
  'without a known time zone the day ends at midnight in Paris'
);
select is(
  array[
    pg_temp.over_at('online', '2099-02-08T08:00Z', '{"sale_window":{"opens_at":"2099-02-08T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-12T15:59Z'),
    pg_temp.over_at('online', '2099-02-08T08:00Z', '{"sale_window":{"opens_at":"2099-02-08T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-12T16:00Z')
  ],
  array[false, true],
  'a sale open for several days ends at its closing time'
);
select is(
  array[
    pg_temp.over_at('online', '2099-02-10T00:00Z', '{"sale_window":{"opens_at":"2099-02-08T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-10T22:59Z'),
    pg_temp.over_at('online', '2099-02-10T00:00Z', '{"sale_window":{"opens_at":"2099-02-08T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-10T23:00Z'),
    pg_temp.over_at('tribunal', '2099-02-10T13:00Z', '{"sale_window":{"opens_at":"2099-02-10T14:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-10T23:00Z')
  ],
  array[false, true, true],
  'a schedule that does not apply leaves the day of the sale'
);
select is(
  array[
    pg_temp.over_at('tribunal', '2099-02-10T13:00Z', '{}', '2099-03-01T00:00Z', 'postponed'),
    pg_temp.over_at('state', null, '{}', '2099-03-01T00:00Z')
  ],
  array[false, false],
  'a postponed or undated sale is not over by its date'
);
-- Minuit UTC : une ouverture écrite en UTC est un jour sans heure ; écrite à l'heure du lieu, elle a cette heure-là.
select is(
  array[
    pg_temp.over_at('online', '2099-03-28T05:00Z', '{"sale_timezone":"America/Martinique","sale_window":{"opens_at":"2099-03-28T00:00:00Z","closes_at":"2099-03-29T17:00:00Z"}}', '2099-03-29T16:00Z'),
    pg_temp.over_at('online', '2099-03-28T05:00Z', '{"sale_timezone":"America/Martinique","sale_window":{"opens_at":"2099-03-28T00:00:00Z","closes_at":"2099-03-29T17:00:00Z"}}', '2099-03-29T17:00Z'),
    pg_temp.over_at('online', '2099-03-28T05:00Z', '{"sale_timezone":"America/Martinique","sale_window":{"opens_at":"2099-03-27T20:00:00-04:00","closes_at":"2099-03-29T17:00:00Z"}}', '2099-03-29T16:00Z')
  ],
  array[false, true, true],
  'offers opening on a day without a time open on that day, wherever the sale is'
);
select is(
  array[
    pg_temp.over_at('online', '2099-03-30T00:00Z', '{"sale_timezone":"America/Martinique","sale_window":{"opens_at":"2099-03-26T12:00:00Z","closes_at":"2099-03-30T00:00:00Z"}}', '2099-03-29T23:59Z'),
    pg_temp.over_at('online', '2099-03-30T00:00Z', '{"sale_timezone":"America/Martinique","sale_window":{"opens_at":"2099-03-26T12:00:00Z","closes_at":"2099-03-30T00:00:00Z"}}', '2099-03-30T00:00Z')
  ],
  array[false, true],
  'a sale dated at its closing time ends then, even at midnight UTC'
);
-- Un calendrier illisible ne compte pas, le minuit du lieu décide.
select is(
  array(
    select pg_temp.over_at('online', '2099-02-10T13:00Z', unreadable.procedure, instant.now)
    from (values
      (1, '{"sale_window":{"opens_at":"2099-02-10T09:00:00+01:00","closes_at":"2099-02-30T17:00:00+01:00"}}'),
      (2, '{"sale_window":{"opens_at":"2099-02-10T09:00:00+99:00","closes_at":"2099-02-12T17:00:00+01:00"}}'),
      (3, '{"sale_window":"du 10 au 12 février"}'),
      (4, '{"sale_window":["2099-02-10T09:00:00+01:00","2099-02-12T17:00:00+01:00"]}'),
      (5, null)
    ) unreadable(rank, procedure)
    cross join (values ('2099-02-10T22:59Z'), ('2099-02-10T23:00Z')) instant(now)
    order by unreadable.rank, instant.now
  ),
  array[false, true, false, true, false, true, false, true, false, true],
  'an unreadable schedule or an absent procedure leaves the day of the sale, without an error'
);
select is(
  pg_temp.over_at('online', '2099-02-10T13:00Z', '{"sale_window":{"opens_at":"2099-02-30T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"},"sale_session":{"opens_at":"2099-02-10T09:00:00+01:00","closes_at":"2099-02-12T17:00:00+01:00"}}', '2099-02-11T12:00Z'),
  false,
  'a readable schedule still applies after an unreadable one'
);
select is(
  array(
    select format('%s %s', browser.role, rule.signature)
    from (values ('anon'), ('authenticated')) browser(role)
    cross join (values
      ('app_private.sale_is_over(uuid)'),
      ('app_private.sale_is_over_at(text,timestamptz,text,jsonb,timestamptz)')
    ) rule(signature)
    where has_function_privilege(browser.role, rule.signature, 'execute')
  ),
  array[]::text[],
  'the browser roles cannot execute the rule itself'
);

-- Les déblocages -------------------------------------------------------------------------------------------
-- Ventes 1 et 2 : jour de vente d'avant-hier au milieu d'offres qui courent encore, donc toujours en ligne. Vente 3 : à venir.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
select ('c9920000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'over-' || i || '@example.test', '{}', '{}', now(), now(), now()
from generate_series(1, 3) i;
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, sale_venue_type, sale_procedure)
select ('c9920000-1000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'sale-over-test', 'https://example.test/over/' || i,
  'Vente ' || i, 'upcoming',
  case when i = 3 then now() + interval '30 days' else now() - interval '2 days' end, 'online',
  case when i = 3 then '{}'::jsonb else jsonb_build_object('sale_window', jsonb_build_object(
    'opens_at', to_char((now() - interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'closes_at', to_char((now() + interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) end
from generate_series(1, 3) i;
-- Compte 2 : déblocage gratuit utilisé sur la vente 2, avant sa date. Compte 3 : utilisé, et un crédit.
insert into public.user_sale_unlocks (user_id, sale_id) values
  ('c9920000-0000-4000-8000-000000000002', 'c9920000-1000-4000-8000-000000000002'),
  ('c9920000-0000-4000-8000-000000000003', 'c9920000-1000-4000-8000-000000000003');
insert into public.sale_unlock_purchases (id, user_id, amount_cents, currency, state, outcome, paid_at, checkout_session_id, payment_intent_id)
values ('c9920000-2000-4000-8000-000000000003', 'c9920000-0000-4000-8000-000000000003', 1900, 'eur', 'paid', 'credit', now(), 'cs_992_credit', 'pi_992_credit');

create function pg_temp.act_as(p_account integer) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', 'c9920000-0000-4000-8000-' || lpad(p_account::text, 12, '0'), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.answer(p_sql text) returns text language plpgsql as $$
declare v_detail text;
begin
  execute p_sql;
  return 'accepted';
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return coalesce(nullif(v_detail, ''), sqlstate);
end $$;

select pg_temp.act_as(1);
select is(
  array[
    public.get_sale_unlock_status('c9920000-1000-4000-8000-000000000001')->>'unlockable',
    public.get_sale_unlock_status('c9920000-1000-4000-8000-000000000003')->>'unlockable'
  ],
  array['false', 'true'],
  'the unlock status says a sale that is over can no longer be unlocked'
);
select is(
  pg_temp.answer($$select public.unlock_sale('c9920000-1000-4000-8000-000000000001')$$), 'P0002',
  'the free unlock is not used on a sale that is over'
);
select is(
  pg_temp.answer($$select public.unlock_sale('c9920000-1000-4000-8000-000000000003')$$), 'accepted',
  'the free unlock still opens a coming sale'
);
select pg_temp.act_as(3);
select is(
  pg_temp.answer($$select public.redeem_sale_unlock_credit('c9920000-1000-4000-8000-000000000001')$$), 'P0002',
  'a credit is not used on a sale that is over'
);
select is(
  pg_temp.answer($$select public.reserve_sale_unlock_purchase('c9920000-0000-4000-8000-000000000002', 'c9920000-1000-4000-8000-000000000001')$$),
  'sale_not_unlockable',
  'no purchase starts for a sale that is over'
);

-- Déjà débloquée, déjà payée ------------------------------------------------------------------------------
select pg_temp.act_as(2);
select is(
  array[
    public.get_sale_unlock_status('c9920000-1000-4000-8000-000000000002')->>'unlocked',
    public.unlock_sale('c9920000-1000-4000-8000-000000000002')->>'already_unlocked',
    (select count(*)::text from public.v_auction_sales_unlocked)
  ],
  array['true', 'true', '1'],
  'a sale unlocked before its date stays readable'
);
insert into public.sale_unlock_purchases (id, user_id, sale_id, amount_cents, currency, state)
values ('c9920000-2000-4000-8000-000000000002', 'c9920000-0000-4000-8000-000000000003', 'c9920000-1000-4000-8000-000000000002', 1900, 'eur', 'pending');
select is(
  (select row(granted, outcome)::text from public.grant_purchased_sale_unlock(
    'c9920000-2000-4000-8000-000000000002', 'c9920000-0000-4000-8000-000000000003', 'c9920000-1000-4000-8000-000000000002',
    'cs_992_paid', 'pi_992_paid', 1900, 'eur', 'evt_992', now())),
  '(t,unlocked)',
  'a payment received after the date is still granted'
);

select * from finish();
rollback;
