begin;

set local lock_timeout = '2s';

-- 20270103100000 : les preuves d'achat restent, détachées, quand le compte est supprimé.
--
-- RÈGLE. La politique de confidentialité annonce que les preuves contractuelles et comptables sont isolées et
-- gardées jusqu'à 10 ans, puis purgées. À la suppression d'un compte, une preuve perd son user_id et rien d'autre
-- (montant, devise, état, dates, identifiants Stripe). Elle est « détachée », pas anonyme : les identifiants Stripe
-- peuvent encore mener à la personne.
--
-- CE QUI CHANGE.
-- 1. Fonctions. Chaque corps est recopié tel quel de sa dernière version, sauf les lignes dites ici.
--    - app_private.protect_commercial_acceptance (20261003114434) : une acceptation accepte le seul vidage de
--      user_id fait par sa clé étrangère, quand le compte n'existe plus.
--    - public.apply_stripe_subscription_state (20261021100000) : compte supprimé, rien n'est écrit et la réponse est
--      « account_deleted ».
--    - public.grant_purchased_sale_unlock (20261122100000) : le paiement d'un achat détaché est enregistré en crédit,
--      sans déblocage, et repéré par paid_after_detachment (à rembourser, signalé par le rapprochement quotidien).
--    - public.record_sale_unlock_payment_state (20261122100000) : un remboursement ou un litige s'applique aussi à un
--      achat détaché.
--    - public.purge_expired_billing_proofs (nouvelle), appelée par la tâche data-retention
--      (src/lib/data-retention-job.ts) : fin des 10 ans, et achats jamais payés d'un compte supprimé, 35 jours après
--      leur création.
-- 2. Colonnes : user_id facultatif sur public.sale_unlock_purchases, public.stripe_payment_lifecycle et
--    public.stripe_checkout_access_grants ; sale_unlock_purchases.paid_after_detachment ; updated_at de l'achat
--    inchangé quand il est détaché.
-- 3. Clés de ces trois tables vers auth.users en « on delete set null ».
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code en ligne avant elle reste compatible : il lit et
-- supprime ces lignes par user_id, comme avant.
--
-- Verrous : à lancer à un moment calme. Les trois tables sont verrouillées ensemble, puis auth.users en dernier, par
-- le remplacement des clés : connexions, inscriptions et paiements attendent un court instant, jusqu'à la validation.
-- Au-delà de 2 s d'attente d'un verrou, la migration échoue sans effet et se relance.
--
-- Retour arrière : supabase/maintenance/20270103100000_restore_billing_proofs_cascade.sql.

-- Prérequis : deux rôles lisent auth.users pour savoir si un compte existe, le propriétaire de
-- apply_stripe_subscription_state (« for key share » demande aussi UPDATE) et celui de commercial_acceptances, sous
-- lequel sa clé étrangère vide user_id. Chacun doit voir tous les comptes, sécurité par ligne comprise.
do $$
begin
  if exists (
    select 1
    from (
      select p.proowner, true from pg_catalog.pg_proc p
      where p.oid = 'public.apply_stripe_subscription_state(uuid, text, text, text, text, timestamptz, bigint, jsonb)'::regprocedure
      union all
      select c.relowner, false from pg_catalog.pg_class c
      where c.oid = 'public.commercial_acceptances'::regclass
    ) as reader(role_id, locks)
    join pg_catalog.pg_roles reader_role on reader_role.oid = reader.role_id
    join pg_catalog.pg_class accounts on accounts.oid = 'auth.users'::regclass
    where not pg_catalog.has_table_privilege(reader.role_id, accounts.oid, 'SELECT')
      or (reader.locks and not pg_catalog.has_table_privilege(reader.role_id, accounts.oid, 'UPDATE'))
      or (
        accounts.relrowsecurity
        and not reader_role.rolsuper
        and not reader_role.rolbypassrls
        -- The owner of a table is exempt, unless row security is forced.
        and (
          accounts.relforcerowsecurity
          or not pg_catalog.pg_has_role(reader.role_id, accounts.relowner, 'USAGE')
        )
      )
  ) then
    raise exception 'The owners of apply_stripe_subscription_state and commercial_acceptances must read every row of auth.users.';
  end if;
end;
$$;

-- 1. Fonctions ---------------------------------------------------------------------------------------------------------
create or replace function app_private.protect_commercial_acceptance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.archived_until := pg_catalog.timezone(
      'UTC',
      pg_catalog.timezone('UTC', new.accepted_at) + interval '10 years'
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.archived_until <= statement_timestamp() then
      return old;
    end if;
    raise exception using errcode = '55000', message = 'Commercial acceptance evidence is immutable until its retention period expires.';
  end if;

  -- Account deleted: the foreign key (on delete set null, a nested trigger) empties user_id and nothing
  -- else. The evidence stays, detached. The account is looked up in its own block: only this path reads
  -- auth.users, which the service role cannot. A role that row security would hide accounts from is refused.
  if pg_catalog.pg_trigger_depth() > 1
    and old.user_id is not null
    and new.user_id is null
    and (pg_catalog.to_jsonb(new) - 'user_id') = (pg_catalog.to_jsonb(old) - 'user_id') then
    if not pg_catalog.row_security_active('auth.users')
      and not exists (select 1 from auth.users account where account.id = old.user_id) then
      return new;
    end if;
  end if;

  if old.checkout_session_id is null
    and new.checkout_session_id is not null
    and new.checkout_created_at is not null
    and new.id = old.id
    and new.user_id is not distinct from old.user_id
    and new.purpose = old.purpose
    and new.terms_version = old.terms_version
    and new.terms_sha256 = old.terms_sha256
    and new.privacy_version = old.privacy_version
    and new.privacy_sha256 = old.privacy_sha256
    and new.offer_code = old.offer_code
    and new.amount_cents is not distinct from old.amount_cents
    and new.currency = old.currency
    and new.terms_accepted = old.terms_accepted
    and new.payment_obligation_acknowledged = old.payment_obligation_acknowledged
    and new.immediate_performance_requested = old.immediate_performance_requested
    and new.withdrawal_information_acknowledged = old.withdrawal_information_acknowledged
    and new.requester_email_hash is not distinct from old.requester_email_hash
    and new.request_id is not distinct from old.request_id
    and new.user_agent_hash is not distinct from old.user_agent_hash
    and new.accepted_at = old.accepted_at
    and new.archived_until = old.archived_until
    and new.evidence = old.evidence then
    return new;
  end if;

  raise exception using errcode = '55000', message = 'Commercial acceptance evidence is immutable.';
end;
$$;

revoke all on function app_private.protect_commercial_acceptance() from public, anon, authenticated;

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
) from public, anon, authenticated;
grant execute on function public.apply_stripe_subscription_state(
  uuid, text, text, text, text, timestamptz, bigint, jsonb
) to service_role;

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
  if not found then
    raise exception using errcode = 'P0002', message = 'Sale unlock purchase not found.';
  end if;
  -- A detached purchase (account deleted) has no owner to compare: session, amount and currency still are.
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
  -- Account deleted: nothing to unlock, the payment is recorded and flagged for a refund.
  if v_purchase.user_id is not null
    and v_purchase.sale_id is not null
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
      last_event_id = p_event_id,
      paid_after_detachment = v_purchase.user_id is null
  where purchase.id = p_purchase_id;

  return query select true, v_outcome;
end;
$$;

revoke all on function public.grant_purchased_sale_unlock(
  uuid, uuid, uuid, text, text, integer, text, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.grant_purchased_sale_unlock(
  uuid, uuid, uuid, text, text, integer, text, text, timestamptz
) to service_role;
comment on function public.grant_purchased_sale_unlock(uuid, uuid, uuid, text, text, integer, text, text, timestamptz) is
  'Stripe webhook (checkout.session.completed) of a unit purchase: marks it paid and writes the bought unlock (outcome unlocked), or leaves a credit when the sale is no longer unlockable or already unlocked (outcome credit). Account deleted: credit too, flagged paid_after_detachment (to refund). Idempotent per session and payment intent. The only way to grant a bought unlock; service_role only.';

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
  if not found then
    return false;
  end if;

  -- Detached purchase (account deleted): no unlock left to serialize, the row lock below is enough.
  if v_owner is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('user_sale_unlocks:' || v_owner::text, 0)
    );
  end if;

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

revoke all on function public.record_sale_unlock_payment_state(text, text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.record_sale_unlock_payment_state(text, text, text, bigint)
  to service_role;

create or replace function public.purge_expired_billing_proofs(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '5s'
as $function$
declare
  -- Same period as commercial_acceptances (app_private.protect_commercial_acceptance).
  proof_retention constant interval := interval '10 years';
  -- Same window as the daily Stripe reconciliation (SALE_UNLOCK_SESSION_WINDOW_SECONDS).
  never_paid_retention constant interval := interval '35 days';
  v_threshold timestamptz;
  v_purchases integer := 0;
  v_unpaid integer := 0;
  v_payments integer := 0;
  v_grants integer := 0;
begin
  -- Never in the future: a call cannot shorten the retention period.
  p_now := least(coalesce(p_now, pg_catalog.statement_timestamp()), pg_catalog.statement_timestamp());
  v_threshold := p_now - proof_retention;

  delete from public.sale_unlock_purchases where paid_at <= v_threshold;
  get diagnostics v_purchases = row_count;

  -- Never paid (pending, expired) and detached: nothing to prove once no payment can be confirmed.
  delete from public.sale_unlock_purchases
  where paid_at is null and user_id is null and created_at <= p_now - never_paid_retention;
  get diagnostics v_unpaid = row_count;

  -- No payment date in this table: created_at is when the payment (or its refund or dispute) was recorded.
  delete from public.stripe_payment_lifecycle where created_at <= v_threshold;
  get diagnostics v_payments = row_count;

  delete from public.stripe_checkout_access_grants where paid_at <= v_threshold;
  get diagnostics v_grants = row_count;

  return pg_catalog.jsonb_build_object(
    'sale_unlock_purchases', v_purchases,
    'sale_unlock_purchases_never_paid', v_unpaid,
    'stripe_payment_lifecycle', v_payments,
    'stripe_checkout_access_grants', v_grants
  );
end;
$function$;

revoke all on function public.purge_expired_billing_proofs(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_expired_billing_proofs(timestamptz) to service_role;

comment on function public.purge_expired_billing_proofs(timestamptz) is
  'Data-retention job: deletes the billing proofs (sale_unlock_purchases, stripe_payment_lifecycle, stripe_checkout_access_grants) 10 years after the payment, and the never-paid purchases of deleted accounts 35 days after their creation. Returns the number of rows deleted. service_role only.';

-- 2. Achats, paiements et accès payés ----------------------------------------------------------------------------------
lock table
  public.sale_unlock_purchases,
  public.stripe_payment_lifecycle,
  public.stripe_checkout_access_grants
in access exclusive mode;

-- The foreign key looks purchases up by account; the existing indexes only cover pending and paid ones.
create index if not exists sale_unlock_purchases_user_idx
  on public.sale_unlock_purchases (user_id)
  where user_id is not null;

alter table public.sale_unlock_purchases
  alter column user_id drop not null,
  add column if not exists paid_after_detachment boolean not null default false;
alter table public.stripe_payment_lifecycle alter column user_id drop not null;
alter table public.stripe_checkout_access_grants alter column user_id drop not null;

-- Detaching a purchase is not a payment event: updated_at keeps the date of the last one.
drop trigger if exists sale_unlock_purchases_updated_at on public.sale_unlock_purchases;
create trigger sale_unlock_purchases_updated_at
before update on public.sale_unlock_purchases
for each row
when (new.user_id is not distinct from old.user_id)
execute function app_private.set_phase_6_updated_at();

comment on table public.sale_unlock_purchases is
  'Sale unlocks bought on its own by a free account (one row per purchase). Written only by the SECURITY DEFINER functions of 20261122100000 and 20270103100000 (reservation, Stripe webhook, payment states, deduction); closed to the browser roles. A paid purchase that no live unlock uses is a credit (app_private.sale_unlock_credit_purchases). Detached (user_id null) when the account is deleted, then purged by public.purge_expired_billing_proofs.';
comment on column public.sale_unlock_purchases.user_id is
  'Buyer; null once the account is deleted (detached proof, still pseudonymous personal data).';
comment on column public.sale_unlock_purchases.paid_after_detachment is
  'True when the payment was confirmed after the account was deleted: nothing was unlocked, the payment is to be refunded.';
comment on column public.stripe_payment_lifecycle.user_id is
  'Payer; null once the account is deleted (detached proof, still pseudonymous personal data).';
comment on column public.stripe_checkout_access_grants.user_id is
  'Buyer; null once the account is deleted (detached proof, still pseudonymous personal data).';

-- 3. Clés vers les comptes : en dernier, elles verrouillent auth.users ----------------------------------------------------
alter table public.sale_unlock_purchases
  drop constraint sale_unlock_purchases_user_id_fkey,
  add constraint sale_unlock_purchases_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete set null;

alter table public.stripe_payment_lifecycle
  drop constraint stripe_payment_lifecycle_user_id_fkey,
  add constraint stripe_payment_lifecycle_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete set null;

alter table public.stripe_checkout_access_grants
  drop constraint stripe_checkout_access_grants_user_id_fkey,
  add constraint stripe_checkout_access_grants_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete set null;

notify pgrst, 'reload schema';

commit;
