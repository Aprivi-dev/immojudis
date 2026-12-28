begin;

set local lock_timeout = '2s';

-- 20270104235000 : achat d'une vente à l'unité dont le paiement est déjà remboursé en totalité ou contesté chez Stripe
-- quand le site l'enregistre.
--
-- RÈGLE. Avant d'ouvrir l'accès, le site relit le paiement chez Stripe (src/lib/billing-sale-unlock.ts). Remboursé en
-- totalité, ou contestation perdue : ni vente ni crédit, l'achat passe directement à l'état définitif « refunded » ou
-- « dispute_lost ». Contestation ouverte : l'achat passe à « disputed », qui suspend la vente ou le crédit ; gagnée, elle
-- le rend « paid », et l'accès s'ouvre.
--
-- La fonction enchaîne, dans une seule transaction, les deux fonctions en place : grant_purchased_sale_unlock (tous les
-- contrôles du paiement : compte, vente, session, montant, devise) puis record_sale_unlock_payment_state (l'état du
-- paiement, et ce qu'il retire). Aucun autre lecteur ne voit l'état intermédiaire, et les règles restent écrites une
-- seule fois. Aucune des deux n'est modifiée.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code en ligne avant elle n'appelle pas cette fonction.
-- Verrous : aucun sur les tables. Retour arrière, une fois l'ancien code en ligne :
--   drop function public.record_reversed_sale_unlock_purchase(uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text);

create or replace function public.record_reversed_sale_unlock_purchase(
  p_purchase_id uuid,
  p_user_id uuid,
  p_sale_id uuid,
  p_checkout_session_id text,
  p_payment_intent_id text,
  p_amount_cents integer,
  p_currency text,
  p_event_id text,
  p_paid_at timestamptz,
  p_state text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_state is null or p_state not in ('refunded', 'disputed', 'dispute_lost') then
    raise exception using errcode = '22023', message = 'Invalid reversed sale unlock payment state.';
  end if;
  perform public.grant_purchased_sale_unlock(
    p_purchase_id, p_user_id, p_sale_id, p_checkout_session_id, p_payment_intent_id,
    p_amount_cents, p_currency, p_event_id, p_paid_at
  );
  return public.record_sale_unlock_payment_state(
    p_payment_intent_id, p_state, p_event_id, extract(epoch from p_paid_at)::bigint
  );
end;
$$;

revoke all on function public.record_reversed_sale_unlock_purchase(
  uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text
) from public, anon, authenticated;
grant execute on function public.record_reversed_sale_unlock_purchase(
  uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text
) to service_role;
comment on function public.record_reversed_sale_unlock_purchase(
  uuid, uuid, uuid, text, text, integer, text, text, timestamptz, text
) is
  'Stripe webhook of a unit purchase whose payment Stripe already reports as fully refunded (refunded), under dispute (disputed) or lost in a dispute (dispute_lost): same checks as grant_purchased_sale_unlock, then the state is recorded in the same transaction by record_sale_unlock_payment_state. True when the state was recorded, false when the purchase already was in a final or more recent state. service_role only.';

notify pgrst, 'reload schema';

commit;
