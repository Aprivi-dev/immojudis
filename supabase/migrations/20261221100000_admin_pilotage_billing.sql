-- Page admin « Pilotage », carte « Paiements et accès payants » (audit n° 68, palier P1, validé par le
-- propriétaire). Une seule fonction de lecture sur les tables que le webhook Stripe écrit déjà
-- (public.sale_unlock_purchases, public.user_sale_unlocks, public.user_subscriptions) : aucune nouvelle
-- donnée, aucune colonne, aucune écriture.
--
-- public.admin_pilotage_billing(p_now) : tous les comptes sauf les administrateurs
-- (user_profiles.user_role = 'admin'), qui ne sont comptés nulle part. Réponse en liste fermée de clés,
-- des entiers seulement : ni identifiant, ni adresse, ni montant (les euros restent dans Stripe), ni date.
-- La table public.commercial_acceptances n'est pas lue.
--
-- Fenêtres de 7 et 30 jours glissants (p_now - durée, p_now], comme le reste du pilotage ; p_now nul
-- vaut l'instant de la requête :
--   * purchases_started       : achats à l'unité réservés dans la fenêtre (created_at), tous états ;
--   * purchases_paid          : payés dans la fenêtre (paid_at) et toujours à l'état 'paid' ;
--   * purchases_paid_unlocked : dont outcome 'unlocked' (la vente achetée a été débloquée) ;
--   * purchases_paid_credit   : dont outcome 'credit' (la vente n'était plus déblocable ou déjà ouverte) ;
--   * purchases_refunded, purchases_disputed, purchases_dispute_lost : payés dans la fenêtre (paid_at),
--     aujourd'hui remboursés, contestés ou au litige perdu. Ils ne sont pas comptés dans purchases_paid
--     (un litige gagné remet l'achat à 'paid') ;
--   * unlocks_free, unlocks_credit : déblocages gratuits et par crédit (user_sale_unlocks.source),
--     datés par unlocked_at. Une ligne supprimée (déblocage rendu, achat remboursé ou au litige perdu)
--     n'est plus comptée. Les déblocages achetés ne sont pas renvoyés : ils valent à peu près
--     purchases_paid_unlocked plus les litiges en cours, et redonneraient par différence
--     purchases_paid_credit masqué ;
--   * subscriptions_started : abonnements Stripe dont metadata.stripe_subscription_created_at tombe
--     dans la fenêtre, sauf ceux à l'état 'expired' : pour une ligne Stripe, c'est un premier paiement
--     jamais abouti (incomplete_expired, src/lib/billing.ts, stripeSubscriptionStatusToPlanStatus) ;
--   * cancellations_requested : abonnements Stripe dont metadata.canceled_at tombe dans la fenêtre, quel
--     que soit leur statut. Chez Stripe, canceled_at est la date de la demande de résiliation, pas celle
--     de la fin de l'accès.
--   Ces deux flux sont approximatifs : public.user_subscriptions est réécrite à chaque changement, un
--   réabonnement efface la demande précédente. Une date illisible dans metadata est ignorée
--   (pg_input_is_valid) : elle ne fait pas tomber la fonction.
--
-- Abonnements Analyse à l'instant (plan_code 'analyse') :
--   * avec un abonnement Stripe (stripe_subscription_id non nul) : active (accès ouvert,
--     app_private.subscription_grants_access, essai et délai de grâce d'un impayé compris), dont
--     cancel_scheduled (metadata.cancel_at_period_end vrai), past_due, paused et trialing (statut, avec ou
--     sans accès) ;
--   * à part, manual_grants : accès ouvert sans abonnement Stripe (attribution manuelle ou prolongation
--     d'essai par l'administrateur).
--   Limite connue : une attribution manuelle faite sur une ligne qui garde son stripe_subscription_id est
--   comptée côté Stripe (active, etc.), pas dans manual_grants.
--   paused regroupe les statuts Stripe incomplete, unpaid et paused, et les abonnements Stripe suspendus
--   par un litige (src/lib/billing.ts).
--   « À l'instant » est celui de la requête : app_private.subscription_grants_access lit
--   statement_timestamp(), comme l'accès lui-même.
--
-- Nombres exacts : le service_role les lit, le site masque côté serveur toute valeur de 0 à 4 et celles
-- qui permettraient de la retrouver par différence (src/lib/admin-billing-pilotage.ts) avant de répondre.
--
-- Même contrat que public.admin_pilotage_activation (20261110180000) : service_role seul, SECURITY
-- DEFINER à search_path vide, lecture seule.
--
-- Déploiement : migration additive. Tant qu'elle n'est pas appliquée, la route de pilotage répond
-- « non mesuré » pour cette carte (src/app/api/admin/pilotage/route.ts), sans faire tomber la page.
--
-- Verrous : création d'une fonction seulement.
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
  with clock as (
    select coalesce(p_now, pg_catalog.statement_timestamp()) as until
  ),
  bounds as (
    select
      window_row.days,
      clock.until - pg_catalog.make_interval(days => window_row.days) as since,
      clock.until
    from (values (7), (30)) as window_row(days)
    cross join clock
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
      b.days,
      (select pg_catalog.count(*) from purchases p
        where p.created_at > b.since and p.created_at <= b.until) as purchases_started,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.paid_at > b.since and p.paid_at <= b.until) as purchases_paid,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.outcome = 'unlocked'
          and p.paid_at > b.since and p.paid_at <= b.until) as purchases_paid_unlocked,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'paid' and p.outcome = 'credit'
          and p.paid_at > b.since and p.paid_at <= b.until) as purchases_paid_credit,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'refunded' and p.paid_at > b.since and p.paid_at <= b.until)
        as purchases_refunded,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'disputed' and p.paid_at > b.since and p.paid_at <= b.until)
        as purchases_disputed,
      (select pg_catalog.count(*) from purchases p
        where p.state = 'dispute_lost' and p.paid_at > b.since and p.paid_at <= b.until)
        as purchases_dispute_lost,
      (select pg_catalog.count(*) from unlocks u
        where u.source = 'free' and u.unlocked_at > b.since and u.unlocked_at <= b.until)
        as unlocks_free,
      (select pg_catalog.count(*) from unlocks u
        where u.source = 'credit' and u.unlocked_at > b.since and u.unlocked_at <= b.until)
        as unlocks_credit,
      (select pg_catalog.count(*) from subscriptions s
        where s.stripe and s.status <> 'expired'
          and s.started_at > b.since and s.started_at <= b.until) as subscriptions_started,
      (select pg_catalog.count(*) from subscriptions s
        where s.stripe and s.canceled_at > b.since and s.canceled_at <= b.until)
        as cancellations_requested
    from bounds b
  )
  select pg_catalog.jsonb_build_object(
    'windows', (
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'days', w.days,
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
        order by w.days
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
  'Paiements et accès payants pour la page Pilotage (service_role seul) : achats à l''unité, déblocages gratuits et par crédit, nouveaux abonnements et demandes de résiliation sur 7 et 30 jours, abonnements Analyse à l''instant (Stripe, et à part les accès accordés à la main). Administrateurs exclus. Des entiers seulement : aucun identifiant, aucun montant.';

notify pgrst, 'reload schema';

commit;
