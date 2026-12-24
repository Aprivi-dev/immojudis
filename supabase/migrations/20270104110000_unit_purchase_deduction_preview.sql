begin;

set local lock_timeout = '5s';

-- Déduction des achats à l'unité sur le premier mois d'un abonnement, telle que les conditions générales la
-- décrivent (article 2 bis) : les achats payés dans les 30 jours, dans la limite du prix du mois. L'achat qui
-- atteint ce prix est déduit en partie et entièrement consommé ; ceux dont le mois n'a pas besoin restent
-- disponibles. Remplace la règle de 20261122100000, qui laissait de côté un achat dépassant le prix du mois.
--
-- app_private.deductible_unit_purchases choisit les achats, pour la réservation (checkout) comme pour l'aperçu
-- (récapitulatif, lecture seule). Réservation, règlement (paiement) et aperçu rendent leur somme, plafonnée par
-- app_private.unit_purchase_deduction_cap_cents(). La libération rend les achats réservés, sans calcul de
-- montant : elle ne change pas.
--
-- Ordre de déploiement : code et migration dans n'importe quel ordre. Les signatures et la forme des résultats ne
-- changent pas. Une réservation prise avant la migration tient sous le plafond : elle se règle au même montant.

create or replace function app_private.deductible_unit_purchases(
  p_user_id uuid,
  p_now timestamptz,
  p_include_reserved boolean
)
returns table (purchase_id uuid, amount_cents integer)
language sql
stable
security definer
set search_path = ''
as $$
  select eligible.id, eligible.amount_cents
  from (
    select
      purchase.id,
      purchase.amount_cents,
      pg_catalog.sum(purchase.amount_cents) over (
        order by purchase.paid_at, purchase.id
      ) - purchase.amount_cents as older_total
    from public.sale_unlock_purchases purchase
    where purchase.user_id = p_user_id
      and purchase.state = 'paid'
      and purchase.deducted_checkout_session_id is null
      and purchase.paid_at > p_now - interval '30 days'
      and purchase.paid_at <= p_now
      and (
        p_include_reserved
        or purchase.deduction_reserved_token is null
        or purchase.deduction_reserved_at <= p_now - interval '31 minutes'
      )
  ) eligible
  where eligible.older_total < app_private.unit_purchase_deduction_cap_cents();
$$;

revoke all on function app_private.deductible_unit_purchases(uuid, timestamptz, boolean)
  from public, anon, authenticated;

comment on function app_private.deductible_unit_purchases(uuid, timestamptz, boolean) is
  'The one rule of the first-month deduction: paid unit purchases of the last 30 days, not deducted, oldest first until they cover unit_purchase_deduction_cap_cents() (the last one may be used in part). p_include_reserved: also those reserved by a live checkout. Read by reserve_unit_purchase_deduction and preview_unit_purchase_deduction.';

create or replace function public.reserve_unit_purchase_deduction(
  p_user_id uuid,
  p_token text,
  p_now timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
begin
  if p_user_id is null or p_token is null or pg_catalog.length(p_token) < 16 or p_now is null then
    raise exception using errcode = '22023', message = 'Invalid unit purchase deduction reservation.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || p_user_id::text, 0)
  );

  -- The previous reservation of the same token is recomputed from scratch.
  update public.sale_unlock_purchases purchase
  set deduction_reserved_token = null,
      deduction_reserved_at = null
  where purchase.user_id = p_user_id
    and purchase.deduction_reserved_token = p_token
    and purchase.deducted_checkout_session_id is null;

  update public.sale_unlock_purchases purchase
  set deduction_reserved_token = p_token,
      deduction_reserved_at = p_now
  from app_private.deductible_unit_purchases(p_user_id, p_now, false) deductible
  where purchase.id = deductible.purchase_id;

  select least(
    coalesce(pg_catalog.sum(purchase.amount_cents), 0),
    app_private.unit_purchase_deduction_cap_cents()
  )::integer
    into v_total
  from public.sale_unlock_purchases purchase
  where purchase.user_id = p_user_id
    and purchase.deduction_reserved_token = p_token
    and purchase.deducted_checkout_session_id is null
    and purchase.state = 'paid';

  return v_total;
end;
$$;

comment on function public.reserve_unit_purchase_deduction(uuid, text, timestamptz) is
  'Reserves for an Analyse checkout the unit purchases of deductible_unit_purchases (31 minutes) and returns what they take off the first month (at most unit_purchase_deduction_cap_cents()). service_role only.';

create or replace function public.settle_unit_purchase_deduction(
  p_token text,
  p_checkout_session_id text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
begin
  if p_token is null
    or pg_catalog.length(p_token) < 16
    or nullif(pg_catalog.btrim(p_checkout_session_id), '') is null then
    raise exception using errcode = '22023', message = 'Invalid unit purchase deduction settlement.';
  end if;

  update public.sale_unlock_purchases purchase
  set deducted_checkout_session_id = p_checkout_session_id
  where purchase.deduction_reserved_token = p_token
    and purchase.deducted_checkout_session_id is null
    and purchase.state = 'paid';

  select least(
    coalesce(pg_catalog.sum(purchase.amount_cents), 0),
    app_private.unit_purchase_deduction_cap_cents()
  )::integer
    into v_total
  from public.sale_unlock_purchases purchase
  where purchase.deducted_checkout_session_id = p_checkout_session_id;

  return v_total;
end;
$$;

comment on function public.settle_unit_purchase_deduction(text, text) is
  'Marks the purchases reserved by p_token that are still paid as deducted from the Analyse Checkout Session p_checkout_session_id, each one entirely, and returns what they take off the first month (at most unit_purchase_deduction_cap_cents()): lower than the amount reserved when a purchase was refunded or disputed meanwhile. Replayed: same answer. service_role only.';

-- What a checkout opened now would deduct. Purchases reserved by a live checkout of the account count:
-- createPlanCheckoutSession closes that abandoned checkout, and gives its reservation back, before reserving.
create or replace function public.preview_unit_purchase_deduction(
  p_user_id uuid,
  p_now timestamptz
)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_now is null then
    raise exception using errcode = '22023', message = 'Invalid unit purchase deduction preview.';
  end if;
  return (
    select least(
      coalesce(pg_catalog.sum(deductible.amount_cents), 0),
      app_private.unit_purchase_deduction_cap_cents()
    )::integer
    from app_private.deductible_unit_purchases(p_user_id, p_now, true) deductible
  );
end;
$$;

revoke all on function public.preview_unit_purchase_deduction(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.preview_unit_purchase_deduction(uuid, timestamptz) to service_role;

comment on function public.preview_unit_purchase_deduction(uuid, timestamptz) is
  'Read only: what reserve_unit_purchase_deduction would take off the first month of a checkout opened now, same rule (deductible_unit_purchases). service_role only.';

notify pgrst, 'reload schema';

commit;
