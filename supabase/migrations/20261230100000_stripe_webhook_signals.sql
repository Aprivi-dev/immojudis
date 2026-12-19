begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261230100000 : deux signaux du webhook Stripe que l'alerte stripe.webhook.unhealthy ne voit pas.
--
-- POURQUOI.
-- 1. Un appel refusé par /api/stripe/webhook (400 : signature absente ou invalide, mode de l'événement différent de
--    celui de la clé secrète) n'était écrit nulle part : les événements refusés n'atteignent jamais
--    public.stripe_webhook_events. Un secret de webhook mal posé, ou une clé de test en production, faisait refuser
--    TOUS les événements sans qu'aucune alerte ne s'ouvre.
-- 2. stripe.webhook.unhealthy (app_private.evaluate_operational_health) ne compte que les événements 'failed' dont
--    la dernière tentative a moins d'une heure. Un événement resté en échec après la dernière relivraison de Stripe
--    sort du compte au bout d'une heure, et l'alerte se referme deux heures plus tard sans que rien soit réparé.
--
-- CE QUI CHANGE.
-- 1. app_private.stripe_webhook_rejections : une ligne par tranche horaire UTC et par motif (signature_missing,
--    signature_invalid, mode_mismatch), avec un compteur et l'instant du dernier refus. Rien d'autre : ni adresse IP,
--    ni en-tête, ni extrait du corps. Au plus trois lignes par heure, quel que soit le nombre d'appels.
-- 2. public.record_stripe_webhook_rejection(p_reason) : écrite par le site (service_role) à chaque refus, après la
--    réponse 400 (src/lib/billing-webhook-rejections.ts). Motif hors de la liste fermée : erreur 22023, rien n'est
--    écrit ; le site journalise l'échec et la réponse ne change pas. La même fonction supprime les tranches de plus
--    de 30 jours : la table ne dépasse jamais 3 x (30 x 24 + 1) lignes, sans tâche de purge.
-- 3. public.evaluate_stripe_webhook_signals(p_now) : appelée à chaque passage de la tâche operational-health
--    (src/lib/operational-health-job.ts, toutes les 30 minutes), comme public.evaluate_dossier_ai_health ;
--    app_private.evaluate_operational_health n'est pas redéfinie. Deux alertes, catégorie 'webhook' comme
--    stripe.webhook.unhealthy, ouvertes et refermées par app_private.sync_operational_alert (résolution après deux
--    heures saines) :
--    - stripe.webhook.rejected, sur les tranches commencées depuis moins de 2 heures (l'heure en cours et la
--      précédente) : critique dès un refus mode_mismatch (événement signé par Stripe, de l'autre mode : erreur de
--      configuration certaine) ; avertissement à partir de 3 refus signature_invalid (un secret tourné ou mal posé
--      donne des refus en rafale, un ou deux refus isolés sont du bruit d'Internet). signature_missing est compté dans
--      le détail sans ouvrir l'alerte (n'importe quel robot en produit). Détail : un nombre par motif et l'instant du
--      dernier refus.
--    - stripe.webhook.unrecovered : un événement 'failed' dont la dernière tentative (updated_at) a plus d'une heure
--      et reçu (received_at) depuis moins de 7 jours. Le cas « moins d'une heure » reste à stripe.webhook.unhealthy :
--      les deux fenêtres se suivent sans se recouvrir. Critique si l'un d'eux est d'un type que traite
--      handleStripeWebhook (src/lib/billing.ts) : checkout.session.*, customer.subscription.*, invoice.*,
--      charge.refunded, charge.dispute.* ; avertissement sinon. Membres (7e argument de sync_operational_alert) :
--      les identifiants d'événement Stripe (evt_…, colonne event_id, rien d'autre), les 100 reçus le plus récemment ;
--      un nouvel événement en échec sur une alerte ouverte et notifiée envoie « Incident aggravé ». Détail : nombre
--      par type d'événement, instant du plus ancien échec, dix identifiants d'événement. Aucun identifiant de compte,
--      aucune charge utile.
-- 4. Index partiel stripe_webhook_events_failed_received_at_idx (received_at) des seuls événements 'failed' : la
--    lecture des 30 minutes ne parcourt pas la table (24 mois de conservation). La table est petite (paiements pas
--    encore ouverts, quelques événements par abonnement et par mois) : l'index se crée dans la transaction, sous
--    lock_timeout (méthode de 20261010100000), sans CREATE INDEX CONCURRENTLY.
--
-- ORDRE DE MISE EN PRODUCTION. Vercel publie la branche production, qui n'avance que lorsqu'aucune migration
-- n'attend : le code de la même PR (enregistrement des refus, appel de l'évaluation) n'est en ligne qu'après cette
-- migration. Entre les deux, l'ancien code tourne sur la nouvelle base sans rien appeler de nouveau. Dès l'application,
-- le prochain passage d'operational-health peut ouvrir stripe.webhook.unrecovered pour un événement déjà en échec
-- depuis moins de 7 jours. Avant d'appliquer, lire :
--   select event_id, event_type, updated_at from public.stripe_webhook_events
--    where processing_status = 'failed' and received_at > now() - interval '7 days';
--
-- Verrous : création d'une table vide et de fonctions ; l'index prend un verrou SHARE bref sur
-- public.stripe_webhook_events (les écritures du webhook attendent la construction, quelques millisecondes ; une
-- livraison bloquée plus longtemps reçoit une erreur et Stripe la renvoie). Si une transaction tient la table,
-- lock_timeout fait échouer la migration sans effet.
--
-- Retour arrière : remettre d'abord le code précédent (sinon chaque passage d'operational-health échoue : « Could
-- not find the function »), puis, dans une nouvelle migration :
--   drop function public.evaluate_stripe_webhook_signals(timestamptz);
--   drop function public.record_stripe_webhook_rejection(text);
--   drop table app_private.stripe_webhook_rejections;
--   drop index public.stripe_webhook_events_failed_received_at_idx;
--   delete from public.operational_alerts
--    where alert_key in ('stripe.webhook.rejected', 'stripe.webhook.unrecovered');

-- 1. Refus du point de terminaison -----------------------------------------------------------------------------------
create table if not exists app_private.stripe_webhook_rejections (
  hour_start timestamptz not null,
  -- Liste fermée : celle de public.record_stripe_webhook_rejection et du type StripeWebhookRejectionReason
  -- (src/lib/billing-webhook-rejections.ts) ; les trois vont ensemble.
  reason text not null check (reason in ('signature_missing', 'signature_invalid', 'mode_mismatch')),
  rejection_count integer not null check (rejection_count > 0),
  last_rejected_at timestamptz not null,
  primary key (hour_start, reason)
);

comment on table app_private.stripe_webhook_rejections is
  'Appels refusés (400) par le webhook Stripe : une ligne par tranche horaire UTC et par motif, avec un compteur et l''instant du dernier refus. Ni adresse IP, ni en-tête, ni corps. Écrite par public.record_stripe_webhook_rejection (qui supprime les tranches de plus de 30 jours) ; lue par public.evaluate_stripe_webhook_signals.';

alter table app_private.stripe_webhook_rejections enable row level security;

-- Aucun accès direct, aucune politique : les deux fonctions ci-dessous (security definer) sont les seules à lire et
-- écrire la table.
revoke all on table app_private.stripe_webhook_rejections
  from public, anon, authenticated, service_role;

create or replace function public.record_stripe_webhook_rejection(p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Conservation : un mois de recul pour lire un incident passé, bien au-delà de la fenêtre de l'alerte.
  retention constant interval := interval '30 days';
  rejected_at constant timestamptz := statement_timestamp();
begin
  if p_reason is null or p_reason not in ('signature_missing', 'signature_invalid', 'mode_mismatch') then
    raise exception using errcode = '22023', message = 'Unknown Stripe webhook rejection reason.';
  end if;

  insert into app_private.stripe_webhook_rejections as rejection (
    hour_start,
    reason,
    rejection_count,
    last_rejected_at
  ) values (
    pg_catalog.date_trunc('hour', rejected_at, 'UTC'),
    p_reason,
    1,
    rejected_at
  )
  on conflict (hour_start, reason) do update
  set
    rejection_count = rejection.rejection_count + 1,
    last_rejected_at = greatest(rejection.last_rejected_at, excluded.last_rejected_at);

  delete from app_private.stripe_webhook_rejections rejection
  where rejection.hour_start < rejected_at - retention;
end;
$function$;

revoke all on function public.record_stripe_webhook_rejection(text) from public, anon, authenticated;
grant execute on function public.record_stripe_webhook_rejection(text) to service_role;

comment on function public.record_stripe_webhook_rejection(text) is
  'Compte un appel refusé par le webhook Stripe (signature_missing, signature_invalid, mode_mismatch) dans sa tranche horaire ; motif inconnu : erreur 22023. Supprime les tranches de plus de 30 jours. Réservée au service_role.';

-- 2. Index des événements en échec -----------------------------------------------------------------------------------
create index if not exists stripe_webhook_events_failed_received_at_idx
  on public.stripe_webhook_events (received_at)
  where processing_status = 'failed';

-- 3. Règles d'alerte -------------------------------------------------------------------------------------------------
create or replace function public.evaluate_stripe_webhook_signals(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Refus : tranches horaires commencées depuis moins de 2 heures, soit l'heure en cours et la précédente (entre
  -- 1 et 2 heures de recul). Deux passages d'operational-health au moins voient chaque refus.
  rejection_window_hours constant integer := 2;
  -- Refus signature_invalid à partir desquels l'alerte s'ouvre : un secret tourné ou mal posé fait refuser chaque
  -- livraison, en rafale ; un ou deux refus isolés sont du bruit d'Internet.
  minimum_invalid_signatures constant integer := 3;
  -- Échec non rattrapé : dernière tentative de plus d'une heure (en deçà, stripe.webhook.unhealthy le compte),
  -- événement reçu depuis moins de 7 jours (Stripe relivre pendant 3 jours en mode réel ; au-delà de 7 jours,
  -- l'événement ne sort plus de lui-même de l'échec et l'alerte se referme).
  unrecovered_after constant interval := interval '1 hour';
  unrecovered_received_within constant interval := interval '7 days';
  maximum_members constant integer := 100;
  mode_mismatch_count integer;
  invalid_signature_count integer;
  missing_signature_count integer;
  last_rejected_at timestamptz;
  rejected boolean;
  rejected_details jsonb;
  unrecovered_event_ids text[];
  unrecovered_count integer;
  unrecovered_critical boolean;
  oldest_failed_at timestamptz;
  failures_by_event_type jsonb;
  unrecovered_details jsonb;
begin
  -- stripe.webhook.rejected ------------------------------------------------------------------------------------------
  select
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'mode_mismatch'), 0)::integer,
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'signature_invalid'), 0)::integer,
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'signature_missing'), 0)::integer,
    max(rejection.last_rejected_at)
  into mode_mismatch_count, invalid_signature_count, missing_signature_count, last_rejected_at
  from app_private.stripe_webhook_rejections rejection
  where rejection.hour_start > p_now - pg_catalog.make_interval(hours => rejection_window_hours)
    and rejection.hour_start <= p_now;

  rejected := mode_mismatch_count > 0 or invalid_signature_count >= minimum_invalid_signatures;
  rejected_details := jsonb_build_object(
    'mode_mismatch', mode_mismatch_count,
    'signature_invalid', invalid_signature_count,
    'signature_missing', missing_signature_count,
    'last_rejected_at', last_rejected_at
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.rejected',
    'webhook',
    case when mode_mismatch_count > 0 then 'critical' else 'warning' end,
    rejected_details,
    rejected,
    p_now
  );

  -- stripe.webhook.unrecovered ---------------------------------------------------------------------------------------
  -- Les types que traite handleStripeWebhook (src/lib/billing.ts) touchent l'argent ou l'accès d'un client : un type
  -- traité ajouté hors de ces familles s'ajoute ici.
  with unrecovered as (
    select failed_event.event_id, failed_event.event_type, failed_event.received_at, failed_event.updated_at
    from public.stripe_webhook_events failed_event
    where failed_event.processing_status = 'failed'
      and failed_event.updated_at < p_now - unrecovered_after
      and failed_event.received_at > p_now - unrecovered_received_within
  )
  select
    count(*)::integer,
    coalesce(
      bool_or(
        unrecovered.event_type like 'checkout.session.%'
        or unrecovered.event_type like 'customer.subscription.%'
        or unrecovered.event_type like 'invoice.%'
        or unrecovered.event_type = 'charge.refunded'
        or unrecovered.event_type like 'charge.dispute.%'
      ),
      false
    ),
    min(unrecovered.updated_at),
    (
      select coalesce(array_agg(recent.event_id order by recent.received_at desc, recent.event_id), '{}'::text[])
      from (
        select member_row.event_id, member_row.received_at
        from unrecovered member_row
        order by member_row.received_at desc, member_row.event_id
        limit maximum_members
      ) recent
    ),
    (
      select pg_catalog.jsonb_object_agg(by_type.event_type, by_type.events order by by_type.event_type)
      from (
        select type_row.event_type, count(*)::integer as events
        from unrecovered type_row
        group by type_row.event_type
      ) by_type
    )
  into unrecovered_count, unrecovered_critical, oldest_failed_at, unrecovered_event_ids, failures_by_event_type
  from unrecovered;

  unrecovered_details := jsonb_build_object(
    'failed_events', unrecovered_count,
    'failed_by_event_type', coalesce(failures_by_event_type, '{}'::jsonb),
    'oldest_failed_at', oldest_failed_at,
    'event_ids', to_jsonb(unrecovered_event_ids[1:10])
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.unrecovered',
    'webhook',
    case when unrecovered_critical then 'critical' else 'warning' end,
    unrecovered_details,
    unrecovered_count > 0,
    p_now,
    unrecovered_event_ids
  );

  return jsonb_build_object(
    'rejected', rejected_details || jsonb_build_object('active', rejected),
    'unrecovered', unrecovered_details || jsonb_build_object('active', unrecovered_count > 0)
  );
end;
$function$;

revoke all on function public.evaluate_stripe_webhook_signals(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_stripe_webhook_signals(timestamptz) to service_role;

comment on function public.evaluate_stripe_webhook_signals(timestamptz) is
  'Alertes stripe.webhook.rejected (refus du webhook sur les tranches horaires commencées depuis moins de 2 heures : critique dès un mode_mismatch, avertissement à partir de 3 signature_invalid) et stripe.webhook.unrecovered (événement failed dont la dernière tentative a plus d''une heure, reçu depuis moins de 7 jours ; critique pour un type traité par le site ; membres : identifiants evt_, 100 au plus). Appelée par la tâche operational-health ; séparée d''evaluate_operational_health. Réservée au service_role.';

notify pgrst, 'reload schema';

commit;
