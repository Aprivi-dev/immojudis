-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
-- ATTENTION : il remet un corps d'apply_stripe_subscription_state antérieur à la migration 20270105001400. Rejouer après
-- lui, en entier, supabase/migrations/20270105001400_payment_state_follows_its_subscription.sql (rejouable).
--
-- Retour arrière de la migration 20270103100000_billing_proofs_survive_account_erasure.sql : la suppression d'un
-- compte supprime de nouveau ses achats, paiements et accès payés (clés en « on delete cascade »). Les preuves
-- des comptes supprimés APRÈS ce script ne sont donc plus gardées.
--
-- Ordre :
--   1. corps exacts d'avant de public.apply_stripe_subscription_state (20261021100000),
--      public.grant_purchased_sale_unlock et public.record_sale_unlock_payment_state (20261122100000) ; leurs
--      droits ne changent pas ;
--   2. déclencheur sale_unlock_purchases_updated_at de 20261122100000 ;
--   3. clés des trois tables vers auth.users en « on delete cascade ».
--
-- Volontairement gardés, pour ne perdre aucune preuve déjà détachée :
--   - les lignes détachées, donc user_id facultatif, et sale_unlock_purchases.paid_after_detachment. Un achat
--     détaché ne reçoit plus les remboursements ni les litiges : les relever dans Stripe ;
--   - app_private.protect_commercial_acceptance, qui permet de détacher une acceptation à la suppression du compte ;
--   - public.purge_expired_billing_proofs, que le code d'avant n'appelle pas : tant qu'il est en ligne, les lignes
--     détachées ne sont pas purgées ;
--   - l'index sale_unlock_purchases_user_idx.
-- Avant de lancer, relever les achats à rembourser, que le rapprochement d'avant ne signale pas :
--   select checkout_session_id from public.sale_unlock_purchases where paid_after_detachment and state = 'paid';
--
-- Prérequis : déployer d'abord le code d'avant (RETAINED_PROOF_TABLES absente de src/lib/privacy-requests.ts).
--
-- Retour de secours seulement : 20270103100000 reste notée appliquée, et `npm run check:schema-drift` signalera les
-- clés, les fonctions et le déclencheur comme des écarts avec supabase/migrations. Un retour durable passe par une
-- nouvelle migration.
--
-- Verrous : à lancer à un moment calme. ACCESS EXCLUSIVE sur les trois tables, puis sur auth.users, jusqu'à la
-- validation : connexions, inscriptions et paiements attendent un court instant. lock_timeout (2 s) fait échouer la
-- transaction sans effet si un verrou n'est pas obtenu ; elle se relance.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20270103100000_restore_billing_proofs_cascade.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '2s';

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

create or replace function public.grant_purchased_sale_unlock(
  p_purchase_id uuid,
  p_user_id uuid,
  p_sale_id uuid,
  p_checkout_session_id text,
  p_payment_intent_id text,
  p_amount_cents integer,
  p_currency text,
  p_event_id text,
  p_paid_at timestamptz
)
returns table (granted boolean, outcome text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_owner uuid;
  v_purchase public.sale_unlock_purchases%rowtype;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_outcome text;
begin
  if p_purchase_id is null
    or p_user_id is null
    or nullif(pg_catalog.btrim(p_checkout_session_id), '') is null
    or nullif(pg_catalog.btrim(p_payment_intent_id), '') is null
    or p_amount_cents is null
    or nullif(pg_catalog.btrim(p_currency), '') is null
    or nullif(pg_catalog.btrim(p_event_id), '') is null
    or p_paid_at is null then
    raise exception using errcode = '22023', message = 'Invalid sale unlock payment.';
  end if;

  select purchase.user_id into v_owner
  from public.sale_unlock_purchases purchase
  where purchase.id = p_purchase_id;
  if v_owner is null then
    raise exception using errcode = 'P0002', message = 'Sale unlock purchase not found.';
  end if;
  if v_owner <> p_user_id then
    raise exception using
      errcode = '23514',
      message = 'Sale unlock purchase user mismatch.',
      detail = 'sale_unlock_purchase_mismatch';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || p_user_id::text, 0)
  );

  if exists (
    select 1
    from public.sale_unlock_purchases other
    where other.id <> p_purchase_id
      and (
        other.checkout_session_id = p_checkout_session_id
        or other.payment_intent_id = p_payment_intent_id
      )
  ) then
    raise exception using
      errcode = '23514',
      message = 'Stripe payment already recorded for another sale unlock purchase.',
      detail = 'sale_unlock_purchase_mismatch';
  end if;

  select * into v_purchase
  from public.sale_unlock_purchases purchase
  where purchase.id = p_purchase_id
  for update;

  if v_purchase.checkout_session_id is not null
    and v_purchase.checkout_session_id <> p_checkout_session_id then
    raise exception using
      errcode = '23514',
      message = 'Sale unlock purchase session mismatch.',
      detail = 'sale_unlock_purchase_mismatch';
  end if;

  -- Replay of an applied payment: same answer, nothing written.
  if v_purchase.state not in ('pending', 'expired') then
    if v_purchase.payment_intent_id is distinct from p_payment_intent_id then
      raise exception using
        errcode = '23514',
        message = 'Sale unlock purchase payment intent mismatch.',
        detail = 'sale_unlock_purchase_mismatch';
    end if;
    return query select v_purchase.state = 'paid', v_purchase.outcome;
    return;
  end if;

  if v_purchase.amount_cents <> p_amount_cents
    or v_purchase.currency <> pg_catalog.lower(p_currency) then
    raise exception using
      errcode = '23514',
      message = 'Sale unlock purchase amount or currency mismatch.',
      detail = 'sale_unlock_purchase_mismatch';
  end if;
  if v_purchase.sale_id is not null and v_purchase.sale_id is distinct from p_sale_id then
    raise exception using
      errcode = '23514',
      message = 'Sale unlock purchase sale mismatch.',
      detail = 'sale_unlock_purchase_mismatch';
  end if;

  -- An account that became Analyse while its Checkout was open already reads every sale: the payment
  -- leaves a credit (usable once the subscription ends, or deducted from a later first month).
  if v_purchase.sale_id is not null
    and not app_private.has_active_analysis_access(p_user_id)
    and app_private.sale_is_unlockable(v_purchase.sale_id)
    and not exists (
      select 1
      from public.user_sale_unlocks unlock_row
      where unlock_row.user_id = p_user_id
        and unlock_row.sale_id = v_purchase.sale_id
        and unlock_row.unlocked_at > v_now - interval '24 months'
    ) then
    -- An unlock over 24 months old no longer opens the sale (see unlock_sale_at).
    delete from public.user_sale_unlocks unlock_row
    where unlock_row.user_id = p_user_id
      and unlock_row.sale_id = v_purchase.sale_id;

    insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id)
    values (p_user_id, v_purchase.sale_id, v_now, 'purchase', p_purchase_id);
    v_outcome := 'unlocked';
  else
    v_outcome := 'credit';
  end if;

  update public.sale_unlock_purchases purchase
  set state = 'paid',
      outcome = v_outcome,
      paid_at = p_paid_at,
      checkout_session_id = p_checkout_session_id,
      payment_intent_id = p_payment_intent_id,
      last_event_id = p_event_id
  where purchase.id = p_purchase_id;

  return query select true, v_outcome;
end;
$$;

create or replace function public.record_sale_unlock_payment_state(
  p_payment_intent_id text,
  p_state text,
  p_event_id text,
  p_event_created bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_purchase public.sale_unlock_purchases%rowtype;
  v_rank_new integer;
  v_rank_current integer;
begin
  if nullif(pg_catalog.btrim(p_payment_intent_id), '') is null
    or nullif(pg_catalog.btrim(p_event_id), '') is null then
    raise exception using errcode = '22023', message = 'Stripe payment identity is required.';
  end if;
  if p_state is null or p_state not in ('paid', 'disputed', 'dispute_lost', 'refunded') then
    raise exception using errcode = '22023', message = 'Invalid sale unlock payment state.';
  end if;
  if coalesce(p_event_created, -1) < 0 then
    raise exception using errcode = '22023', message = 'Invalid Stripe event timestamp.';
  end if;

  select purchase.user_id into v_owner
  from public.sale_unlock_purchases purchase
  where purchase.payment_intent_id = p_payment_intent_id;
  if v_owner is null then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || v_owner::text, 0)
  );

  select * into v_purchase
  from public.sale_unlock_purchases purchase
  where purchase.payment_intent_id = p_payment_intent_id
  for update;

  if v_purchase.state not in ('paid', 'disputed') then
    return false;
  end if;

  v_rank_new := case p_state
    when 'refunded' then 4 when 'dispute_lost' then 3 when 'disputed' then 2 else 1 end;
  v_rank_current := case v_purchase.state when 'disputed' then 2 else 1 end;

  if not (
    p_state = 'refunded'
    or v_purchase.last_event_created is null
    or p_event_created > v_purchase.last_event_created
    or (p_event_created = v_purchase.last_event_created and v_rank_new >= v_rank_current)
  ) then
    return false;
  end if;

  update public.sale_unlock_purchases purchase
  set state = p_state,
      last_event_id = p_event_id,
      last_event_created = p_event_created
  where purchase.id = v_purchase.id;

  if p_state in ('refunded', 'dispute_lost') then
    delete from public.user_sale_unlocks unlock_row
    where unlock_row.purchase_id = v_purchase.id;
  end if;

  return true;
end;
$$;

lock table
  public.sale_unlock_purchases,
  public.stripe_payment_lifecycle,
  public.stripe_checkout_access_grants
in access exclusive mode;

drop trigger if exists sale_unlock_purchases_updated_at on public.sale_unlock_purchases;
create trigger sale_unlock_purchases_updated_at
before update on public.sale_unlock_purchases
for each row execute function app_private.set_phase_6_updated_at();

alter table public.sale_unlock_purchases
  drop constraint sale_unlock_purchases_user_id_fkey,
  add constraint sale_unlock_purchases_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

alter table public.stripe_payment_lifecycle
  drop constraint stripe_payment_lifecycle_user_id_fkey,
  add constraint stripe_payment_lifecycle_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

alter table public.stripe_checkout_access_grants
  drop constraint stripe_checkout_access_grants_user_id_fkey,
  add constraint stripe_checkout_access_grants_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

notify pgrst, 'reload schema';

commit;
