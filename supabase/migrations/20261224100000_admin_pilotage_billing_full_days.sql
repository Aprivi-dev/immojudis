-- Page admin « Pilotage », carte « Paiements et accès payants » : la fenêtre des 30 jours devient celle de la
-- carte « Lecture par IA des dossiers » (20261223100000), décision du propriétaire du 14/12/2026.
--
-- POURQUOI. public.admin_pilotage_billing (20261221100000) comptait les événements de (p_now - 30 jours,
-- p_now] : aujourd'hui compris. Recharger la carte datait donc un paiement, un déblocage, un nouvel
-- abonnement ou une demande de résiliation à la minute près, en voyant un compteur bouger. La clé
-- last_30_days compte désormais les 30 derniers jours civils complets de Paris, hors le jour de p_now :
-- instants >= minuit (heure de Paris) du jour de p_now moins 30 jours et < minuit (heure de Paris) du jour de
-- p_now, comme la carte de l'IA. Un événement du jour n'est compté que le lendemain. Limite connue : les
-- compteurs suivent l'état actuel des lignes ; un remboursement, un litige, un déblocage rendu ou un
-- réabonnement fait aujourd'hui sur un événement des 30 jours les fait encore bouger dans la journée.
--
-- Rien d'autre ne change : même signature, même valeur par défaut, p_now nul vaut toujours l'instant de la
-- requête, mêmes clés et mêmes définitions des compteurs, mêmes droits (service_role seul). Le bloc
-- subscriptions (abonnements Analyse à l'instant) n'est pas touché. La définition est celle de
-- 20261221100000, mot pour mot, sauf le calcul des bornes (blocs today et bounds) et les comparaisons aux
-- bornes. La description des compteurs reste celle de 20261221100000.
--
-- ORDRE DE DÉPLOIEMENT : code et migration dans n'importe quel ordre. Le libellé de la carte
-- (src/app/admin/pilotage/admin-pilotage-page.tsx) annonce les jours complets ; s'il est en ligne avant la
-- migration, il précède de peu le calcul. Aucune clé ne change : la lecture du site
-- (src/lib/admin-billing-pilotage.ts) vaut pour les deux définitions.
--
-- Verrous : remplacement d'une fonction seulement. Aucune table n'est touchée.
--
-- Retour arrière : réappliquer la définition de public.admin_pilotage_billing de 20261221100000.
begin;

set local lock_timeout = '5s';

create or replace function public.admin_pilotage_billing(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with today as (
    select (coalesce(p_now, pg_catalog.statement_timestamp()) at time zone 'Europe/Paris')::date as day
  ),
  bounds as (
    select
      (today.day - 30)::timestamp at time zone 'Europe/Paris' as since,
      today.day::timestamp at time zone 'Europe/Paris' as until
    from today
  ),
  purchases as (
    select purchase.state, purchase.outcome, purchase.paid_at, purchase.created_at
    from public.sale_unlock_purchases purchase
    where not exists (
      select 1
      from public.user_profiles profile
      where profile.user_id = purchase.user_id
        and profile.user_role = 'admin'
    )
  ),
  unlocks as (
    select unlock_row.source, unlock_row.unlocked_at
    from public.user_sale_unlocks unlock_row
    where not exists (
      select 1
      from public.user_profiles profile
      where profile.user_id = unlock_row.user_id
        and profile.user_role = 'admin'
    )
  ),
  subscriptions as (
    select
      subscription.status,
      subscription.stripe_subscription_id is not null as stripe,
      app_private.subscription_grants_access(
        subscription.status,
        subscription.current_period_end
      ) as grants_access,
      (subscription.metadata ->> 'cancel_at_period_end') = 'true' as cancel_scheduled,
      case
        when pg_catalog.pg_input_is_valid(
          subscription.metadata ->> 'stripe_subscription_created_at',
          'timestamptz'
        )
          then (subscription.metadata ->> 'stripe_subscription_created_at')::timestamptz
      end as started_at,
      case
        when pg_catalog.pg_input_is_valid(subscription.metadata ->> 'canceled_at', 'timestamptz')
          then (subscription.metadata ->> 'canceled_at')::timestamptz
      end as canceled_at
    from public.user_subscriptions subscription
    where subscription.plan_code = 'analyse'
      and not exists (
        select 1
        from public.user_profiles profile
        where profile.user_id = subscription.user_id
          and profile.user_role = 'admin'
      )
  ),
  window_counts as (
    select
      (select pg_catalog.count(*) from purchases p
        where p.created_at >= b.since and p.created_at < b.until) as purchases_started,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.paid_at >= b.since and p.paid_at < b.until) as purchases_paid,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.outcome = 'unlocked'
          and p.paid_at >= b.since and p.paid_at < b.until) as purchases_paid_unlocked,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.outcome = 'credit'
          and p.paid_at >= b.since and p.paid_at < b.until) as purchases_paid_credit,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'refunded' and p.paid_at >= b.since and p.paid_at < b.until)
        as purchases_refunded,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'disputed' and p.paid_at >= b.since and p.paid_at < b.until)
        as purchases_disputed,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'dispute_lost' and p.paid_at >= b.since and p.paid_at < b.until)
        as purchases_dispute_lost,
      (select pg_catalog.count(*) from unlocks u
        where u.source = 'free' and u.unlocked_at >= b.since and u.unlocked_at < b.until)
        as unlocks_free,
      (select pg_catalog.count(*) from unlocks u
        where u.source = 'credit' and u.unlocked_at >= b.since and u.unlocked_at < b.until)
        as unlocks_credit,
      (select pg_catalog.count(*) from subscriptions s
        where s.stripe and s.status <> 'expired'
          and s.started_at >= b.since and s.started_at < b.until) as subscriptions_started,
      (select pg_catalog.count(*) from subscriptions s
        where s.stripe and s.canceled_at >= b.since and s.canceled_at < b.until)
        as cancellations_requested
    from bounds b
  )
  select pg_catalog.jsonb_build_object(
    'last_30_days', (
      select pg_catalog.jsonb_build_object(
        'purchases_started', w.purchases_started,
        'purchases_paid', w.purchases_paid,
        'purchases_paid_unlocked', w.purchases_paid_unlocked,
        'purchases_paid_credit', w.purchases_paid_credit,
        'purchases_refunded', w.purchases_refunded,
        'purchases_disputed', w.purchases_disputed,
        'purchases_dispute_lost', w.purchases_dispute_lost,
        'unlocks_free', w.unlocks_free,
        'unlocks_credit', w.unlocks_credit,
        'subscriptions_started', w.subscriptions_started,
        'cancellations_requested', w.cancellations_requested
      )
      from window_counts w
    ),
    'subscriptions', (
      select pg_catalog.jsonb_build_object(
        'active', pg_catalog.count(*) filter (where s.stripe and s.grants_access),
        'cancel_scheduled', pg_catalog.count(*) filter (
          where s.stripe and s.grants_access and s.cancel_scheduled
        ),
        'past_due', pg_catalog.count(*) filter (where s.stripe and s.status = 'past_due'),
        'paused', pg_catalog.count(*) filter (where s.stripe and s.status = 'paused'),
        'trialing', pg_catalog.count(*) filter (where s.stripe and s.status = 'trialing'),
        'manual_grants', pg_catalog.count(*) filter (where not s.stripe and s.grants_access)
      )
      from subscriptions s
    )
  );
$function$;

revoke all on function public.admin_pilotage_billing(timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_pilotage_billing(timestamptz) to service_role;

comment on function public.admin_pilotage_billing(timestamptz) is
  'Paiements et accès payants pour la page Pilotage (service_role seul) : achats à l''unité, déblocages gratuits et par crédit, nouveaux abonnements et demandes de résiliation sur les 30 derniers jours civils complets de Paris (hors aujourd''hui), abonnements Analyse à l''instant (Stripe, et à part les accès accordés à la main). Administrateurs exclus. Des entiers seulement : aucun identifiant, aucun montant.';

notify pgrst, 'reload schema';

commit;
