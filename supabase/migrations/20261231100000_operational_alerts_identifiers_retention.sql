begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261231100000 : les identifiants d'une alerte d'exploitation sont effacés quand elle se referme, et son détail
-- 90 jours plus tard.
--
-- POURQUOI. public.operational_alerts garde une ligne par clé d'alerte et n'était jamais purgée. À la résolution,
-- app_private.sync_operational_alert (20261216100000) ne touchait ni details ni notification_members : le dernier
-- détail d'une alerte refermée restait sans limite de durée. Pour billing.reconciliation.mismatch, ce détail porte
-- sous sa clé « sample » jusqu'à 10 écarts nommés par leurs identifiants (abonnement et session de paiement Stripe,
-- compte), y compris après l'effacement du compte concerné. La politique de confidentialité annonce 24 mois au plus
-- pour les données techniques.
--
-- RÈGLE. Tout ce qui, dans le détail d'une alerte, porte un identifiant (compte, abonnement, session, événement…)
-- vit sous une seule clé réservée de details : « sample ». Cette clé n'est jamais notifiée (email et webhook la
-- retirent : src/lib/operational-alerts.ts) et elle est retirée de details à la résolution, ou par la purge
-- 90 jours après le dernier passage. Elle est nommée par OPERATIONAL_ALERT_IDENTIFIERS_KEY
-- (src/lib/operational-alert-identifiers.ts), qu'un test Vitest compare aux corps des dernières définitions de
-- sync_operational_alert et de purge_expired_operational_data. Le reste du détail (nombres, noms de tâches ou de
-- sources, dates) est gardé et notifié comme avant.
--
-- CE QUI CHANGE.
-- 1. app_private.sync_operational_alert : à la résolution, details perd sa clé « sample » et notification_members
--    est remis à NULL. Deux lignes ajoutées au corps de 20261216100000, recopié tel quel pour le reste. La
--    réouverture d'une alerte résolue traitait déjà un ensemble nul : elle notifie ('opened') et repose l'ensemble
--    du moment (p_members). La notification « Incident résolu » lit le détail sans la clé réservée, qu'elle
--    n'aurait de toute façon pas envoyée.
-- 2. app_private.purge_expired_operational_data (partie de public.run_data_retention, tâche hebdomadaire
--    data-retention, inchangée), deux blocs :
--    a. une alerte résolue depuis plus de 90 jours a son détail vidé ('{}') et son ensemble notifié remis à NULL,
--       quelle que soit sa clé. La date de résolution manque quand l'alerte a été refermée à la main
--       (update … set status = 'resolved') : la date du dernier passage (last_seen_at) la remplace. La ligne (clé,
--       catégorie, gravité, statut, dates, compteurs) reste. Entrée du rapport : operational_alert_details ;
--    b. une alerte sans passage depuis plus de 90 jours, quel que soit son statut, perd sa clé « sample » et son
--       ensemble notifié (remis à NULL) ; le reste du détail et le statut restent. Elle vise l'alerte restée
--       ouverte parce que plus rien ne l'évalue (la résolution exige un passage inactif) : rapprochement Stripe
--       sans clé Stripe, pilote automatique de l'agent d'information éteint. Si elle est de nouveau évaluée
--       active, sync_operational_alert initialise l'ensemble sans notifier d'aggravation (ensemble nul). Entrée du
--       rapport : operational_alert_identifiers. Ce bloc passe après le premier : une ligne vidée par a n'est pas
--       comptée une seconde fois.
--    Deux entrées plutôt qu'une : elles comptent deux effacements différents (tout le détail ; les seuls
--    identifiants). Le corps de 20261009186000 est recopié tel quel, avec ces deux blocs et leurs entrées en plus.
-- Pas de remplacement de fragment par pg_get_functiondef : une migration n'exécute pas de SQL dynamique
-- (scripts/check-security-invariants-fact-registry.mjs).
--
-- Aucune ligne n'est modifiée par la migration (scripts/check-security-invariants.mjs,
-- migrations-no-top-level-data-changes). Une alerte résolue avant cette migration garde son détail, clé « sample »
-- comprise, jusqu'à la première purge qui suit ses 90 jours sans passage (bloc b) ou de résolution (bloc a). Pour
-- l'effacer plus tôt : une réparation à la main (supabase/repairs/) qui retire « sample » du détail et remet
-- notification_members à NULL sur les seules alertes résolues.
--
-- Gardes, avant toute écriture (méthode de 20261229100000), par le md5 de pg_proc.prosrc vérifié en rejouant les
-- migrations sur une base jetable : app_private.sync_operational_alert n'a qu'une entrée, celle à sept arguments de
-- 20261216100000 ou celle de cette migration (seconde application) ; le corps de
-- app_private.purge_expired_operational_data est celui de 20261009186000 ou celui de cette migration. Sinon la
-- migration refuse au lieu d'écraser une modification faite hors migration ; une fonction absente est refusée par
-- le même message (to_regprocedure, pas de conversion ::regprocedure qui lèverait une erreur générique).
--
-- ORDRE DE MISE EN PRODUCTION. Vercel publie la branche production, qui n'avance que lorsqu'aucune migration
-- n'attend : la migration s'applique avant le code de la même PR. L'ancien code fonctionne avec elle (aucune
-- signature ne change ; il notifie encore la clé « sample » par email ou webhook, canaux éteints en production,
-- pendant les quelques minutes qui précèdent la mise en ligne). Le nouveau code n'a pas à fonctionner avec
-- l'ancienne base.
--
-- Verrous : remplacement de deux fonctions ; « comment on column » prend sur public.operational_alerts un verrou
-- bref (SHARE UPDATE EXCLUSIVE) qui ne bloque ni les lectures ni les écritures : il n'attend qu'un VACUUM, un
-- ANALYZE, une création d'index ou une modification de structure de la table en cours (attente bornée par
-- lock_timeout). Possible pendant un import.
-- La purge, une fois par semaine, verrouille les seules lignes qu'elle modifie (petite table : une ligne par clé
-- d'alerte), jusqu'à la fin de public.run_data_retention, qui enchaîne toutes les purges dans une transaction. Elle
-- les choisit par « for update skip locked » : une ligne que tient à ce moment sync_operational_alert (son
-- « select … for update », par exemple pendant evaluate_operational_health) est laissée et prise au passage
-- suivant. La purge n'attend donc jamais le verrou d'une ligne d'alerte, et ne peut pas s'interbloquer avec ces
-- fonctions (un interblocage annulerait toutes les suppressions de run_data_retention).
--
-- Retour arrière : une nouvelle migration qui recrée le corps d'app_private.sync_operational_alert de
-- 20261216100000 et celui d'app_private.purge_expired_operational_data de 20261009186000, gardée par les md5 de
-- cette migration. Les détails déjà vidés ne reviennent pas.

do $guard$
declare
  sync_count integer;
  sync_expected integer;
  found_md5 text;
begin
  -- app_private.sync_operational_alert : une seule entrée, à sept arguments (point de départ : 20261216100000 ;
  -- cette migration déjà appliquée).
  select
    count(*)::integer,
    count(*) filter (
      where procedure_row.oid = to_regprocedure(
        'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])'
      )
      and md5(procedure_row.prosrc) in ('811891eaa2158bfd17ed028d52ef0df6', '440653bc186a557a4af13622c6d2246c')
    )::integer
    into sync_count, sync_expected
    from pg_catalog.pg_proc procedure_row
    join pg_catalog.pg_namespace schema_row on schema_row.oid = procedure_row.pronamespace
   where schema_row.nspname = 'app_private'
     and procedure_row.proname = 'sync_operational_alert';
  if sync_count <> 1 or sync_expected <> 1 then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected app_private.sync_operational_alert definitions (%s found, %s expected); migration refused.',
        sync_count,
        sync_expected
      );
  end if;

  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.purge_expired_operational_data(timestamptz)');
  -- (point de départ : 20261009186000 ; cette migration déjà appliquée)
  if found_md5 is distinct from 'ae4798d59834e369ae7daddd0f9b938b'
    and found_md5 is distinct from '095348b2861b238e8ec04e2b4651e0f4' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.purge_expired_operational_data(timestamptz) (md5 %s); migration refused.',
        coalesce(found_md5, 'none, function missing')
      );
  end if;
end;
$guard$;

-- Corps de 20261216100000 recopié tel quel ; seule la résolution change (deux lignes et leur commentaire).
create or replace function app_private.sync_operational_alert(
  p_alert_key text,
  p_category text,
  p_severity text,
  p_details jsonb,
  p_active boolean,
  p_now timestamptz default statement_timestamp(),
  p_members text[] default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  current_alert public.operational_alerts%rowtype;
  grown boolean;
  should_notify boolean;
  next_event text;
begin
  -- Un NULL dans l'ensemble ne serait jamais contenu dans l'ensemble notifié : il renotifierait à chaque passage.
  p_members := array_remove(p_members, null);

  select * into current_alert
  from public.operational_alerts
  where alert_key = p_alert_key
  for update;

  if p_active then
    if not found then
      insert into public.operational_alerts (
        alert_key,
        category,
        severity,
        status,
        details,
        first_seen_at,
        last_seen_at,
        notification_event,
        notification_status,
        notification_next_attempt_at,
        notification_members
      ) values (
        p_alert_key,
        p_category,
        p_severity,
        'open',
        coalesce(p_details, '{}'::jsonb),
        p_now,
        p_now,
        'opened',
        'pending',
        p_now,
        p_members
      );
      return;
    end if;

    -- Aggravation : un membre absent de l'ensemble notifié, la dernière notification étant remise. Ensemble nul
    -- (ligne antérieure à 20261216100000) : il est initialisé plus bas, sans notifier.
    grown := p_members is not null
      and current_alert.status = 'open'
      and current_alert.notification_status = 'delivered'
      and current_alert.notification_members is not null
      and not (p_members <@ current_alert.notification_members);

    -- Notify on (re)opening, on a severity change, on an aggravation, and as a 24-hour reminder
    -- while the incident stays open and the previous notice was delivered.
    should_notify := current_alert.status = 'resolved'
      or current_alert.severity is distinct from p_severity
      or (
        current_alert.notification_status = 'delivered'
        and coalesce(current_alert.notified_at, '-infinity'::timestamptz) <= p_now - interval '24 hours'
      )
      or grown;
    next_event := case
      when current_alert.status = 'resolved' then 'opened'
      when grown then 'escalated'
      else 'updated'
    end;

    update public.operational_alerts
    set
      category = p_category,
      severity = p_severity,
      status = 'open',
      details = coalesce(p_details, '{}'::jsonb),
      occurrence_count = occurrence_count + 1,
      last_seen_at = p_now,
      resolved_at = null,
      inactive_since = null,
      reopened_at = case when current_alert.status = 'resolved' then p_now else reopened_at end,
      notification_event = case when should_notify then next_event else notification_event end,
      notification_status = case when should_notify then 'pending' else notification_status end,
      notification_version = case
        when should_notify then notification_version + 1
        else notification_version
      end,
      notification_attempt_count = case when should_notify then 0 else notification_attempt_count end,
      notification_next_attempt_at = case
        when should_notify then p_now
        else notification_next_attempt_at
      end,
      notification_claimed_at = case when should_notify then null else notification_claimed_at end,
      notification_error = case when should_notify then null else notification_error end,
      -- Ensemble notifié : remplacé par l'ensemble du moment à la réouverture, à l'initialisation, au rappel de
      -- 24 heures et au changement de gravité ; sinon l'union de tout ce qui a été notifié depuis, étendue à
      -- l'aggravation et tant qu'une notification attend son envoi ('pending', 'failed' : details est lu à
      -- l'envoi). Pendant un envoi en cours ('processing'), l'ensemble ne bouge pas : le message part avec le
      -- details lu à la réclamation.
      notification_members = case
        when p_members is null then notification_members
        when current_alert.status = 'resolved' or current_alert.notification_members is null then p_members
        when should_notify and not grown then p_members
        when grown or current_alert.notification_status in ('pending', 'failed') then (
          select coalesce(array_agg(distinct member order by member), '{}'::text[])
          from unnest(current_alert.notification_members || p_members) as member
        )
        else notification_members
      end
    where alert_key = p_alert_key;
    return;
  end if;

  if found and current_alert.status = 'open' then
    if current_alert.inactive_since is null then
      update public.operational_alerts
      set inactive_since = p_now
      where alert_key = p_alert_key;
    elsif current_alert.inactive_since <= p_now - interval '2 hours' then
      update public.operational_alerts
      set
        status = 'resolved',
        last_seen_at = p_now,
        resolved_at = p_now,
        inactive_since = null,
        notification_event = 'resolved',
        notification_status = 'pending',
        notification_version = notification_version + 1,
        notification_attempt_count = 0,
        notification_next_attempt_at = p_now,
        notification_claimed_at = null,
        notification_error = null,
        -- Les identifiants ne survivent pas à l'incident : clé réservée de details et ensemble notifié.
        details = details - 'sample',
        notification_members = null
      where alert_key = p_alert_key;
    end if;
  end if;
end;
$function$;

revoke all on function app_private.sync_operational_alert(
  text, text, text, jsonb, boolean, timestamptz, text[]
) from public, anon, authenticated, service_role;

comment on function app_private.sync_operational_alert(
  text, text, text, jsonb, boolean, timestamptz, text[]
) is 'Synchronizes operational incidents: notifies on opening, severity change, a new member outside the notified set (escalated, when p_members is given), a 24-hour reminder and resolution, which only happens after two clear hours. Identifiers rule: anything in details that carries an identifier (account, subscription, session, event...) lives under the single reserved key "sample", which is never notified (email, webhook) and is removed from details on resolution, together with notification_members (reset to null). app_private.purge_expired_operational_data empties details and notification_members 90 days after resolution, and removes "sample" and notification_members from any alert, open or not, last seen more than 90 days ago.';

comment on column public.operational_alerts.notification_members is
  'Members (e.g. stale jobs of cron.stale) notified since the incident (re)opened or since the last 24-hour reminder or severity change; null when the alert tracks no set, reset to null on resolution and by app_private.purge_expired_operational_data once the alert has not been seen for 90 days (the next active pass then sets it again without an escalated notification). A member outside this set queues an escalated notification.';

-- Corps de 20261009186000 recopié tel quel ; deux blocs en plus (alertes résolues depuis plus de 90 jours, alertes
-- sans passage depuis plus de 90 jours) et leurs entrées dans le rapport.
create or replace function app_private.purge_expired_operational_data(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  deleted_usage bigint := 0;
  deleted_exports bigint := 0;
  deleted_notifications bigint := 0;
  deleted_valuations bigint := 0;
  deleted_placements bigint := 0;
  deleted_webhooks bigint := 0;
  deleted_rate_limits bigint := 0;
  deleted_job_runs bigint := 0;
  deleted_commercial_acceptances bigint := 0;
  deleted_data_subject_requests bigint := 0;
  deleted_sale_history bigint := 0;
  deleted_readiness_history bigint := 0;
  purged_alert_details bigint := 0;
  purged_alert_identifiers bigint := 0;
begin
  delete from public.feature_usage_events where created_at < p_now - interval '24 months';
  get diagnostics deleted_usage = row_count;

  delete from public.sale_data_exports where created_at < p_now - interval '24 months';
  get diagnostics deleted_exports = row_count;

  delete from public.user_alert_notifications
  where created_at < p_now - interval '6 months'
    and (read_at is not null or dismissed_at is not null or delivery_status in ('failed', 'cancelled'));
  get diagnostics deleted_notifications = row_count;

  delete from public.valuation_estimates where created_at < p_now - interval '24 months';
  get diagnostics deleted_valuations = row_count;

  delete from public.lawyer_placement_events where created_at < p_now - interval '24 months';
  get diagnostics deleted_placements = row_count;

  delete from public.stripe_webhook_events where received_at < p_now - interval '24 months';
  get diagnostics deleted_webhooks = row_count;

  delete from public.api_rate_limit_buckets where window_started_at < p_now - interval '2 days';
  get diagnostics deleted_rate_limits = row_count;

  delete from public.operational_job_runs where started_at < p_now - interval '24 months';
  get diagnostics deleted_job_runs = row_count;

  delete from public.commercial_acceptances where archived_until <= p_now;
  get diagnostics deleted_commercial_acceptances = row_count;

  delete from public.data_subject_requests
  where completed_at is not null
    and completed_at < p_now - interval '5 years';
  get diagnostics deleted_data_subject_requests = row_count;

  delete from public.auction_sale_history where changed_at < p_now - interval '12 months';
  get diagnostics deleted_sale_history = row_count;

  delete from public.auction_sale_readiness_history where recorded_at < p_now - interval '12 months';
  get diagnostics deleted_readiness_history = row_count;

  -- Alertes d'exploitation : les lignes sont choisies « for update skip locked ». Leurs verrous tiennent jusqu'à la
  -- fin de run_data_retention ; une ligne qu'une autre transaction tient (sync_operational_alert) est prise au
  -- passage suivant, la purge n'attend pas.
  -- Résolues depuis plus de 90 jours (dernier passage pour une alerte refermée à la main sans date de
  -- résolution) : détail et ensemble notifié vidés, la ligne reste.
  update public.operational_alerts
  set details = '{}'::jsonb, notification_members = null
  where alert_key in (
    select alert_key
    from public.operational_alerts
    where status = 'resolved'
      and coalesce(resolved_at, last_seen_at) < p_now - interval '90 days'
      and (details <> '{}'::jsonb or notification_members is not null)
    for update skip locked
  );
  get diagnostics purged_alert_details = row_count;

  -- Sans passage depuis plus de 90 jours, quel que soit le statut (une alerte ouverte que plus rien n'évalue) :
  -- clé réservée aux identifiants retirée, ensemble notifié remis à NULL ; le reste du détail et le statut restent.
  -- Après le bloc précédent : une ligne déjà vidée n'est pas comptée deux fois.
  update public.operational_alerts
  set details = details - 'sample', notification_members = null
  where alert_key in (
    select alert_key
    from public.operational_alerts
    where last_seen_at < p_now - interval '90 days'
      and (details ? 'sample' or notification_members is not null)
    for update skip locked
  );
  get diagnostics purged_alert_identifiers = row_count;

  return jsonb_build_object(
    'feature_usage_events', deleted_usage,
    'sale_data_exports', deleted_exports,
    'user_alert_notifications', deleted_notifications,
    'valuation_estimates', deleted_valuations,
    'lawyer_placement_events', deleted_placements,
    'stripe_webhook_events', deleted_webhooks,
    'api_rate_limit_buckets', deleted_rate_limits,
    'operational_job_runs', deleted_job_runs,
    'commercial_acceptances', deleted_commercial_acceptances,
    'data_subject_requests', deleted_data_subject_requests,
    'auction_sale_history', deleted_sale_history,
    'auction_sale_readiness_history', deleted_readiness_history,
    'operational_alert_details', purged_alert_details,
    'operational_alert_identifiers', purged_alert_identifiers
  );
end;
$function$;

revoke all on function app_private.purge_expired_operational_data(timestamptz)
  from public, anon, authenticated;
grant execute on function app_private.purge_expired_operational_data(timestamptz)
  to service_role;

notify pgrst, 'reload schema';

commit;
