begin;

set local lock_timeout = '2s';

-- 20270105001400 : l'état d'un paiement d'abonnement est rattaché à l'abonnement qu'il a payé.
--
-- RÈGLE. Un litige ne touche que l'abonnement payé par la charge contestée. Un compte peut porter un abonnement en
-- cours et avoir payé un abonnement précédent : l'état du paiement de l'un ne ferme pas l'accès de l'autre et ne fait
-- pas refuser ses renouvellements.
--
-- CE QUI CHANGE. Chaque corps est recopié de sa dernière version, sauf les lignes dites ici.
-- 1. public.stripe_payment_lifecycle.stripe_subscription_id : facultatif. Vide, l'état vaut pour tout le compte.
-- 2. public.record_stripe_payment_state (20260727180623) : paramètre facultatif p_stripe_subscription_id, gardé avec
--    le paiement ; la ligne du compte n'est écrite que si elle porte cet abonnement, ou s'il n'est pas connu.
-- 3. public.apply_stripe_subscription_state (20270103100000) : « payment_reversed » ne regarde que les paiements de
--    l'abonnement reçu et ceux sans abonnement connu.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code en ligne avant elle reste compatible : il appelle
-- record_stripe_payment_state sans le nouveau paramètre.
-- VERROU : ajout d'une colonne sans valeur par défaut, aucune ligne réécrite ni relue. Au-delà de 2 s d'attente, la
-- migration échoue sans effet et se relance.
-- RETOUR ARRIÈRE : remettre d'abord le code précédent, puis reprendre les deux fonctions des migrations citées
-- (supprimer la signature à neuf paramètres). La colonne peut rester.

alter table public.stripe_payment_lifecycle
  add column if not exists stripe_subscription_id text;

comment on column public.stripe_payment_lifecycle.stripe_subscription_id is
  'Stripe subscription this payment paid; null when unknown: the state then concerns the whole account.';

-- Une seule signature : deux surcharges rendraient ambigu un appel sans le nouveau paramètre.
drop function if exists public.record_stripe_payment_state(
  text, uuid, text, text, text, bigint, text, boolean
);

create or replace function public.record_stripe_payment_state(
  p_payment_intent_id text,
  p_user_id uuid,
  p_state text,
  p_event_id text,
  p_event_type text,
  p_event_created bigint,
  p_entitlement_status text,
  p_revoke_immediately boolean default false,
  p_stripe_subscription_id text default null
)
returns table (recorded boolean, entitlement_updated boolean, effective_state text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  lifecycle public.stripe_payment_lifecycle%rowtype;
  apply_event boolean := false;
  updated_count integer := 0;
  paid_subscription text := nullif(pg_catalog.btrim(p_stripe_subscription_id), '');
begin
  if nullif(pg_catalog.btrim(p_payment_intent_id), '') is null
    or p_user_id is null
    or nullif(pg_catalog.btrim(p_event_id), '') is null then
    raise exception using errcode = '22023', message = 'Stripe payment identity is required.';
  end if;
  if p_state not in ('disputed', 'dispute_lost', 'cleared', 'refunded') then
    raise exception using errcode = '22023', message = 'Invalid Stripe payment state.';
  end if;
  if p_entitlement_status not in ('active', 'paused', 'cancelled', 'expired') then
    raise exception using errcode = '22023', message = 'Invalid entitlement reconciliation state.';
  end if;
  if coalesce(p_event_created, -1) < 0 then
    raise exception using errcode = '22023', message = 'Invalid Stripe event timestamp.';
  end if;

  insert into public.stripe_payment_lifecycle (
    payment_intent_id,
    user_id,
    state,
    last_event_id,
    last_event_type,
    last_event_created,
    stripe_subscription_id,
    metadata
  ) values (
    p_payment_intent_id,
    p_user_id,
    p_state,
    p_event_id,
    p_event_type,
    p_event_created,
    paid_subscription,
    pg_catalog.jsonb_build_object('recorded_at', statement_timestamp())
  )
  on conflict (payment_intent_id) do nothing;

  select payment.*
  into lifecycle
  from public.stripe_payment_lifecycle payment
  where payment.payment_intent_id = p_payment_intent_id
  for update;

  if lifecycle.user_id <> p_user_id then
    raise exception using errcode = '23514', message = 'Stripe payment user mismatch.';
  end if;

  apply_event := lifecycle.state <> 'refunded'
    and (
      p_state = 'refunded'
      or p_event_created > lifecycle.last_event_created
      or (
        p_event_created = lifecycle.last_event_created
        and case p_state
          when 'refunded' then 4
          when 'dispute_lost' then 3
          when 'disputed' then 2
          when 'cleared' then 1
          else 0
        end >= case lifecycle.state
          when 'refunded' then 4
          when 'dispute_lost' then 3
          when 'disputed' then 2
          when 'cleared' then 1
          else 0
        end
      )
    );

  paid_subscription := coalesce(lifecycle.stripe_subscription_id, paid_subscription);

  if apply_event then
    update public.stripe_payment_lifecycle payment
    set
      state = p_state,
      last_event_id = p_event_id,
      last_event_type = p_event_type,
      last_event_created = p_event_created,
      stripe_subscription_id = paid_subscription,
      metadata = coalesce(payment.metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
        'last_reconciled_at', statement_timestamp()
      )
    where payment.payment_intent_id = p_payment_intent_id;

    update public.user_subscriptions subscription
    set
      status = p_entitlement_status,
      current_period_end = case
        when p_revoke_immediately then statement_timestamp()
        else subscription.current_period_end
      end,
      metadata = coalesce(subscription.metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
        'last_reconciliation_event_id', p_event_id,
        'last_reconciliation_reason', p_event_type,
        'last_reconciled_at', statement_timestamp(),
        'payment_intent_id', p_payment_intent_id
      )
    where subscription.user_id = p_user_id
      and subscription.plan_code = 'analyse'
      -- Only the row of the subscription this payment paid; an unknown subscription concerns the account.
      and (paid_subscription is null or subscription.stripe_subscription_id = paid_subscription);
    get diagnostics updated_count = row_count;
  end if;

  select payment.state
  into effective_state
  from public.stripe_payment_lifecycle payment
  where payment.payment_intent_id = p_payment_intent_id;
  return query select true, updated_count = 1, effective_state;
end;
$$;

revoke all on function public.record_stripe_payment_state(
  text, uuid, text, text, text, bigint, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.record_stripe_payment_state(
  text, uuid, text, text, text, bigint, text, boolean, text
) to service_role;

create or replace function public.apply_stripe_subscription_state(
  p_user_id uuid,
  p_plan_code text,
  p_status text,
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_current_period_end timestamptz,
  p_event_created bigint,
  p_metadata jsonb default '{}'::jsonb
)
returns table(applied boolean, reason text)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  current_row public.user_subscriptions%rowtype;
  same_subscription boolean;
  other_subscription boolean;
begin
  if p_user_id is null
    or p_status not in ('trialing', 'active', 'past_due', 'paused', 'cancelled', 'expired')
    or p_plan_code not in ('decouverte', 'analyse')
    or coalesce(p_event_created, -1) < 0 then
    raise exception using errcode = '22023', message = 'Invalid Stripe subscription state.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('analyse-checkout:' || p_user_id::text, 0)
  );

  -- Account deleted: no row can carry its subscription. The key lock keeps the account until the end.
  perform 1 from auth.users account where account.id = p_user_id for key share;
  if not found then
    return query select false, 'account_deleted'::text;
    return;
  end if;

  select * into current_row
  from public.user_subscriptions
  where user_id = p_user_id
  for update;

  same_subscription := current_row.user_id is not null
    and current_row.stripe_subscription_id is not distinct from p_stripe_subscription_id;

  other_subscription := current_row.user_id is not null
    and current_row.stripe_subscription_id is not null
    and current_row.stripe_subscription_id is distinct from p_stripe_subscription_id;

  if same_subscription
    and current_row.stripe_event_created is not null
    and p_event_created < current_row.stripe_event_created then
    return query select false, 'stale_event'::text;
    return;
  end if;

  if same_subscription
    and p_status in ('trialing', 'active', 'past_due')
    and exists (
      select 1
      from public.stripe_payment_lifecycle lifecycle
      where lifecycle.user_id = p_user_id
        and lifecycle.state in ('refunded', 'dispute_lost')
        and lifecycle.last_event_created >= coalesce(current_row.stripe_event_created, 0)
        and (
          lifecycle.stripe_subscription_id is null
          or lifecycle.stripe_subscription_id = p_stripe_subscription_id
        )
    ) then
    return query select false, 'payment_reversed'::text;
    return;
  end if;

  if other_subscription
    and p_status not in ('trialing', 'active', 'past_due')
    and app_private.subscription_grants_access(
      current_row.status,
      current_row.current_period_end
    ) then
    return query select false, 'superseded_subscription'::text;
    return;
  end if;

  insert into public.user_subscriptions (
    user_id, plan_code, status, stripe_customer_id, stripe_subscription_id,
    current_period_end, metadata, stripe_event_created
  ) values (
    p_user_id, p_plan_code, p_status, p_stripe_customer_id, p_stripe_subscription_id,
    p_current_period_end, coalesce(p_metadata, '{}'::jsonb), p_event_created
  )
  on conflict (user_id) do update set
    plan_code = excluded.plan_code,
    status = excluded.status,
    stripe_customer_id = excluded.stripe_customer_id,
    stripe_subscription_id = excluded.stripe_subscription_id,
    current_period_end = excluded.current_period_end,
    metadata = coalesce(public.user_subscriptions.metadata, '{}'::jsonb) || excluded.metadata,
    stripe_event_created = excluded.stripe_event_created;

  return query select true, 'applied'::text;
end;
$function$;

revoke all on function public.apply_stripe_subscription_state(
  uuid, text, text, text, text, timestamptz, bigint, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.apply_stripe_subscription_state(
  uuid, text, text, text, text, timestamptz, bigint, jsonb
) to service_role;

notify pgrst, 'reload schema';

commit;
