begin;

set local lock_timeout = '2s';

-- 20270105001500 : l'achat d'une vente à l'unité passe à 9 € TTC et l'abonnement Analyse à 18 € TTC par mois.
--
-- CE QUI CHANGE.
-- 1. app_private.sale_unlock_purchase_amount_cents() (20261122100000) : 900 centimes, le montant inscrit à la
--    réservation d'un achat.
-- 2. app_private.unit_purchase_deduction_cap_cents() (20261122100000) : 1 800 centimes, le prix du premier mois, donc
--    le plus que des achats à l'unité peuvent en déduire.
-- 3. public.reserve_sale_unlock_purchase (20270105000500), corps recopié : une réservation en attente sans session de
--    paiement, reprise à la demande suivante du compte, prend le prix courant. Elle gardait celui du premier essai, et
--    un paiement d'un autre montant que le sien est refusé.
-- Les achats payés et les réservations qui portent une session gardent leur montant.
--
-- ORDRE DE DÉPLOIEMENT : vente fermée pendant le passage (docs/runbooks/ouverture-paiements.md, § 9). Le code et la base
-- doivent annoncer le même prix : un paiement dont le montant n'est pas celui de la réservation n'ouvre rien.
-- RETOUR ARRIÈRE : vente fermée aussi, remettre 1900 et 5900 avec le code précédent.

create or replace function app_private.sale_unlock_purchase_amount_cents()
returns integer
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select 900;
$$;

create or replace function app_private.unit_purchase_deduction_cap_cents()
returns integer
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select 1800;
$$;

create or replace function public.reserve_sale_unlock_purchase(p_user_id uuid, p_sale_id uuid)
 RETURNS TABLE(purchase_id uuid, existing_session_id text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 set search_path = ''
as $$
#variable_conflict use_column
declare
  v_purchase_id uuid;
  v_session_id text;
begin
  if p_user_id is null or p_sale_id is null then
    raise exception using errcode = '22023', message = 'Invalid sale unlock purchase reservation.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || p_user_id::text, 0)
  );

  if app_private.has_active_analysis_access(p_user_id) then
    raise exception using
      errcode = 'P0001',
      message = 'Votre compte a déjà accès à toutes les ventes.',
      detail = 'analysis_access';
  end if;
  if app_private.sale_unlocks_used(p_user_id, pg_catalog.now()) < app_private.free_sale_unlock_limit() then
    raise exception using
      errcode = 'P0001',
      message = 'Votre déblocage gratuit est encore disponible.',
      detail = 'free_unlock_available';
  end if;
  if app_private.sale_unlock_credits_available(p_user_id) > 0 then
    raise exception using
      errcode = 'P0001',
      message = 'Vous avez un crédit de déblocage à utiliser.',
      detail = 'credit_available';
  end if;
  if exists (
    select 1
    from public.user_sale_unlocks unlock_row
    where unlock_row.user_id = p_user_id
      and unlock_row.sale_id = p_sale_id
      and unlock_row.unlocked_at > pg_catalog.now() - interval '24 months'
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'Cette vente est déjà débloquée.',
      detail = 'already_unlocked';
  end if;
  if not app_private.sale_is_unlockable(p_sale_id) or app_private.sale_is_over(p_sale_id) then
    raise exception using
      errcode = 'P0001',
      message = 'Vente introuvable ou plus en ligne.',
      detail = 'sale_not_unlockable';
  end if;

  select purchase.id, purchase.checkout_session_id
    into v_purchase_id, v_session_id
  from public.sale_unlock_purchases purchase
  where purchase.user_id = p_user_id
    and purchase.sale_id = p_sale_id
    and purchase.state = 'pending';

  if v_purchase_id is null then
    insert into public.sale_unlock_purchases (user_id, sale_id, amount_cents, currency, state)
    values (
      p_user_id,
      p_sale_id,
      app_private.sale_unlock_purchase_amount_cents(),
      app_private.sale_unlock_purchase_currency(),
      'pending'
    )
    returning id into v_purchase_id;
  elsif v_session_id is null then
    update public.sale_unlock_purchases purchase
    set amount_cents = app_private.sale_unlock_purchase_amount_cents()
    where purchase.id = v_purchase_id
      and purchase.amount_cents <> app_private.sale_unlock_purchase_amount_cents();
  end if;

  return query select v_purchase_id, v_session_id;
end;
$$;

commit;
