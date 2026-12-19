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
--    ni en-tête, ni extrait du corps. Au plus trois lignes par heure, quel que soit le nombre d'appels. La liste des
--    motifs n'est écrite qu'ici, dans la contrainte CHECK ; le type StripeWebhookRejectionReason
--    (src/lib/billing-webhook-rejections.ts) est comparé à cette contrainte par un test Vitest.
-- 2. public.record_stripe_webhook_rejection(p_reason) : écrite par le site (service_role) après la réponse 400
--    (src/lib/billing-webhook-rejections.ts, appelé par la seule route du webhook). signature_missing n'y est écrit
--    qu'une fois par minute au plus et par instance du site (ce motif n'ouvre jamais l'alerte) ; les deux autres
--    motifs le sont à chaque refus. Motif hors de la liste : la contrainte refuse (23514, 23502 pour un motif
--    absent), rien n'est écrit, le site journalise l'échec et la réponse ne change pas. Quand l'écriture crée la
--    ligne de l'heure (une fois par heure et par motif), la même fonction supprime les tranches de plus de 30 jours :
--    pas de tâche de purge, et la suppression reste hors du chemin des refus suivants de la même heure.
-- 3. public.evaluate_stripe_webhook_signals(p_now) : appelée à chaque passage de la tâche operational-health
--    (src/lib/operational-health-job.ts, toutes les 30 minutes), comme public.evaluate_dossier_ai_health ;
--    app_private.evaluate_operational_health n'est pas redéfinie. Deux alertes, catégorie 'webhook' comme
--    stripe.webhook.unhealthy, ouvertes et refermées par app_private.sync_operational_alert (résolution après deux
--    heures saines) :
--    - stripe.webhook.rejected, sur les tranches commencées depuis moins de 2 heures (l'heure en cours et la
--      précédente ; une tranche qui commence après p_now n'est pas comptée) : critique dès un refus mode_mismatch
--      (événement signé par Stripe, de l'autre mode : erreur de configuration certaine) ; avertissement à partir de
--      2 refus signature_invalid (avec un seul événement en jeu et des relivraisons espacées, un troisième refus dans
--      la fenêtre n'est pas certain ; un faux avertissement coûte moins qu'un secret faux non signalé).
--      signature_missing est compté dans le détail sans ouvrir l'alerte (n'importe quel robot en produit). Détail :
--      un nombre par motif et l'instant du dernier refus.
--    - stripe.webhook.unrecovered, toujours critique : un événement 'failed' dont la dernière tentative (updated_at)
--      a plus d'une heure et reçu (received_at) depuis moins de 7 jours. Le cas « moins d'une heure » reste à
--      stripe.webhook.unhealthy : les deux fenêtres se suivent sans se recouvrir. Un type que le site ne traite pas
--      finit 'ignored' : un échec porte donc toujours sur un type traité, et l'urgence se lit dans
--      failed_by_event_type. Membres (7e argument de sync_operational_alert) : une empreinte par événement,
--      'evt:' suivi des 12 premiers caractères hexadécimaux du SHA-256 de event_id (même forme que les membres de
--      billing.reconciliation.mismatch), pour les 100 reçus le plus récemment ; un nouvel événement en échec sur une
--      alerte ouverte et notifiée envoie « Incident aggravé ». Détail : nombre d'événements, nombre par type,
--      instant de réception du plus ancien (oldest_received_at). Aucun identifiant d'événement ni de compte en
--      clair, aucune charge utile : operational_alerts n'est jamais purgée et son détail part par email. Les
--      identifiants se lisent dans public.stripe_webhook_events (requête du runbook stripe-webhook-unhealthy).
-- 4. Index partiel stripe_webhook_events_failed_received_at_idx (received_at) des seuls événements 'failed' : la
--    lecture des 30 minutes ne parcourt pas la table (24 mois de conservation). La table est petite (paiements pas
--    encore ouverts, quelques événements par abonnement et par mois) : l'index se crée dans la transaction, sous
--    lock_timeout (méthode de 20261010100000), sans CREATE INDEX CONCURRENTLY. Garde : si l'index n'existe pas
--    encore et que la table compte plus de 100 000 lignes, la migration refuse sans rien écrire ; l'index passe
--    alors par l'outil des index concurrents (scripts/apply-supabase-concurrent-index-operations.mjs). Aucune
--    lecture préalable de la production n'est donc nécessaire pour appliquer la migration sans risque.
--
-- ORDRE DE MISE EN PRODUCTION. Vercel publie la branche production, qui n'avance que lorsqu'aucune migration
-- n'attend : le code de la même PR (enregistrement des refus, appel de l'évaluation) n'est en ligne qu'après cette
-- migration. Entre les deux, l'ancien code tourne sur la nouvelle base sans rien appeler de nouveau. Dès l'application,
-- le prochain passage d'operational-health peut ouvrir stripe.webhook.unrecovered pour un événement déjà en échec
-- depuis moins de 7 jours. Avant d'appliquer, lire :
--   select event_id, event_type, updated_at from public.stripe_webhook_events
--    where processing_status = 'failed' and received_at > now() - interval '7 days';
--
-- Verrous : création d'une table vide et de fonctions ; l'index prend un verrou SHARE sur
-- public.stripe_webhook_events, tenu jusqu'au commit de la migration. Les écritures du webhook attendent : au plus
-- 5 s pour l'obtention du verrou (lock_timeout), puis la construction de l'index et la fin de la migration. Si une
-- transaction tient la table plus de 5 s, lock_timeout fait échouer la migration sans effet.
--
-- Retour arrière, en deux PR successives : la première remet le code précédent (sinon chaque passage
-- d'operational-health échoue : « Could not find the function ») ; la seconde, une fois la première en ligne, porte
-- une nouvelle migration (drop index prend un verrou ACCESS EXCLUSIVE sur public.stripe_webhook_events) :
--   set local lock_timeout = '5s';
--   drop function public.evaluate_stripe_webhook_signals(timestamptz);
--   drop function public.record_stripe_webhook_rejection(text);
--   drop table app_private.stripe_webhook_rejections;
--   drop index public.stripe_webhook_events_failed_received_at_idx;
--   delete from public.operational_alerts
--    where alert_key in ('stripe.webhook.rejected', 'stripe.webhook.unrecovered');

-- 1. Refus du point de terminaison -----------------------------------------------------------------------------------
create table if not exists app_private.stripe_webhook_rejections (
  hour_start timestamptz not null,
  -- Seule liste des motifs côté base ; le type StripeWebhookRejectionReason lui est comparé par un test.
  reason text not null check (reason in ('signature_missing', 'signature_invalid', 'mode_mismatch')),
  rejection_count integer not null check (rejection_count > 0),
  last_rejected_at timestamptz not null,
  primary key (hour_start, reason)
);

comment on table app_private.stripe_webhook_rejections is
  'Appels refusés (400) par le webhook Stripe : une ligne par tranche horaire UTC et par motif, avec un compteur et l''instant du dernier refus. Ni adresse IP, ni en-tête, ni corps. Écrite par public.record_stripe_webhook_rejection (qui supprime les tranches de plus de 30 jours quand elle crée la ligne d''une heure) ; lue par public.evaluate_stripe_webhook_signals.';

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
  rejected_hour constant timestamptz := pg_catalog.date_trunc('hour', rejected_at, 'UTC');
begin
  -- Le motif n'est contrôlé que par la contrainte de la table : un motif inconnu ou absent lève, rien n'est écrit.
  insert into app_private.stripe_webhook_rejections (hour_start, reason, rejection_count, last_rejected_at)
  values (rejected_hour, p_reason, 1, rejected_at)
  on conflict (hour_start, reason) do nothing;

  if found then
    -- Ligne de l'heure créée : une fois par heure et par motif, la purge des tranches de plus de 30 jours.
    delete from app_private.stripe_webhook_rejections rejection
    where rejection.hour_start < rejected_at - retention;
  else
    -- La ligne existe déjà (ou vient d'être validée par une écriture concurrente, que l'insertion a attendue) :
    -- l'instruction suivante, avec un nouvel instantané, la voit.
    update app_private.stripe_webhook_rejections rejection
    set
      rejection_count = rejection.rejection_count + 1,
      last_rejected_at = rejected_at
    where rejection.hour_start = rejected_hour
      and rejection.reason = p_reason;
  end if;
end;
$function$;

revoke all on function public.record_stripe_webhook_rejection(text) from public, anon, authenticated;
grant execute on function public.record_stripe_webhook_rejection(text) to service_role;

comment on function public.record_stripe_webhook_rejection(text) is
  'Compte un appel refusé par le webhook Stripe (signature_missing, signature_invalid, mode_mismatch) dans sa tranche horaire ; motif hors de la contrainte de la table : erreur, rien n''est écrit. À la création de la ligne d''une heure, supprime les tranches de plus de 30 jours. Réservée au service_role.';

-- 2. Index des événements en échec -----------------------------------------------------------------------------------
-- Garde de taille : au-delà de 100 000 lignes, la construction sous verrou SHARE ferait attendre le webhook trop
-- longtemps. Le comptage s'arrête à 100 001 lignes ; une seconde application (index présent) ne compte rien.
do $guard$
declare
  maximum_rows constant integer := 100000;
begin
  if pg_catalog.to_regclass('public.stripe_webhook_events_failed_received_at_idx') is null
    and (
      select count(*)
      from (select from public.stripe_webhook_events limit maximum_rows + 1) as capped
    ) > maximum_rows
  then
    raise exception using
      errcode = '55000',
      message = format(
        'public.stripe_webhook_events has more than %s rows: index stripe_webhook_events_failed_received_at_idx refused inside the migration transaction.',
        maximum_rows
      ),
      hint = 'Create it with scripts/apply-supabase-concurrent-index-operations.mjs (CREATE INDEX CONCURRENTLY), then apply this migration again.';
  end if;
end;
$guard$;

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
  -- livraison ; un refus isolé est du bruit d'Internet. Deux, car un seul événement relivré à intervalles
  -- croissants ne donne pas toujours trois refus dans la fenêtre.
  minimum_invalid_signatures constant integer := 2;
  -- Échec non rattrapé : dernière tentative de plus d'une heure (en deçà, stripe.webhook.unhealthy le compte),
  -- événement reçu depuis moins de 7 jours (au-delà, l'événement ne sort plus de lui-même de l'échec et l'alerte
  -- se referme).
  unrecovered_after constant interval := interval '1 hour';
  unrecovered_received_within constant interval := interval '7 days';
  maximum_members constant integer := 100;
  mode_mismatch_count integer;
  invalid_signature_count integer;
  missing_signature_count integer;
  last_rejected_at timestamptz;
  rejected boolean;
  rejected_details jsonb;
  unrecovered_members text[];
  unrecovered_count integer;
  oldest_received_at timestamptz;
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
  with unrecovered as (
    select failed_event.event_id, failed_event.event_type, failed_event.received_at
    from public.stripe_webhook_events failed_event
    where failed_event.processing_status = 'failed'
      and failed_event.updated_at < p_now - unrecovered_after
      and failed_event.received_at > p_now - unrecovered_received_within
  )
  select
    count(*)::integer,
    min(unrecovered.received_at),
    (
      select coalesce(
        array_agg(
          'evt:' || left(encode(pg_catalog.sha256(convert_to(recent.event_id, 'UTF8')), 'hex'), 12)
          order by recent.received_at desc, recent.event_id
        ),
        '{}'::text[]
      )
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
  into unrecovered_count, oldest_received_at, unrecovered_members, failures_by_event_type
  from unrecovered;

  unrecovered_details := jsonb_build_object(
    'failed_events', unrecovered_count,
    'failed_by_event_type', coalesce(failures_by_event_type, '{}'::jsonb),
    'oldest_received_at', oldest_received_at
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.unrecovered',
    'webhook',
    'critical',
    unrecovered_details,
    unrecovered_count > 0,
    p_now,
    unrecovered_members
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
  'Alertes stripe.webhook.rejected (refus du webhook sur les tranches horaires commencées depuis moins de 2 heures : critique dès un mode_mismatch, avertissement à partir de 2 signature_invalid) et stripe.webhook.unrecovered (toujours critique : événement failed dont la dernière tentative a plus d''une heure, reçu depuis moins de 7 jours ; membres : empreintes evt:<12 hex du SHA-256 de event_id>, 100 au plus ; aucun identifiant en clair). Appelée par la tâche operational-health ; séparée d''evaluate_operational_health. Réservée au service_role.';

notify pgrst, 'reload schema';

commit;
