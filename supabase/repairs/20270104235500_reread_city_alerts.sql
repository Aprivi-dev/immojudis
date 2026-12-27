-- Alertes sur Paris, Lyon, Marseille et les communes en « Saint- » : les faire relire une fois en entier.
--
-- Avant la règle de commune mise en ligne le 27/12/2026 à 09:52 UTC (src/lib/same-commune.ts), ces alertes comparaient le nom
-- de la ville tel qu'il est écrit : « Paris » ne trouvait pas « Paris 12e », ni « Saint-Étienne » « St Etienne ». Une alerte
-- déjà évaluée ne relit que les ventes modifiées depuis : ce fichier efface sa date d'évaluation, et l'évaluation suivante
-- relit toutes les ventes ouvertes. Rien d'autre n'est modifié.
--
-- Par défaut, le fichier CONTRÔLE et n'écrit rien (la transaction est annulée) :
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270104235500_reread_city_alerts.sql
-- Application, après lecture du contrôle : la même commande avec -v apply=1
--
-- QUAND : hors des évaluations (06:15 et 08:15 UTC) : une évaluation en cours réécrirait la date effacée. Un récapitulatif
-- hebdomadaire part le lundi : relire l'alerte le lundi avant 07:00 UTC pour qu'il parte le jour même.
--
-- JOURNAL PUBLIC : seulement « aucune » ou « au moins une », jamais un nombre d'alertes ou de comptes.
--
-- ALERTES VISÉES : actives, déjà évaluées, créées avant la mise en ligne, dont la ville, ou celle de la zone surveillée active,
-- est Paris, Lyon ou Marseille (arrondissement compris) ou commence par Saint, Sainte, St ou Ste.
--
-- LAISSÉES DE CÔTÉ :
--   * les comptes à qui la relecture renverrait une vente encore ouverte. Relire une seule alerte d'un compte Analyse fait
--     relire tout le catalogue à toutes ses alertes, et une notification n'est unique que pour un genre (quotidien ou
--     hebdomadaire) : après un changement de fréquence, ou un accord aux emails donné après l'annonce dans l'application, la
--     même vente repartirait. Même chose pour une alerte que l'évaluation doit remettre en quotidien : ses ventes partiraient
--     en hebdomadaire, puis en quotidien. Un compte gratuit n'a pas ce défaut (readNotifiedMatchIds, src/lib/alert-matches.ts) ;
--   * les comptes dont une alerte active, visée ou non, trouverait pour la première fois une vente encore ouverte qu'une autre
--     alerte a déjà annoncée : elle repartirait sous un autre nom. Seule la commune est comparée : quelques comptes sont
--     écartés pour rien ;
--   * une alerte que le déclencheur de l'offre gratuite refuse (fréquence quotidienne, texte libre) : elle seule.
--
-- PLAFOND : au-delà de 200 alertes, l'application refuse d'écrire (P0001). Le contrôle ne le dit pas, le journal étant public.
--
-- Relancé avant l'évaluation, il ne trouve plus rien. Relancé après, il refait relire ces alertes : les ventes déjà notifiées
-- ne repartent pas, les mêmes contrôles étant refaits.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

-- Nom de la commune d'un libellé, le même pour toutes ses écritures : « paris » pour « Paris 12e », « saint etienne » pour
-- « St-Étienne ». Le code postal et le texte entre parenthèses sont ignorés. « or replace » : la connexion peut resservir.
create or replace function pg_temp.commune_name(p_label text) returns text
language sql stable as $$
  select regexp_replace(
           app_private.commune_lookup_name(regexp_replace(p_label, '\([^)]*\)|\m\d{2} ?\d{3}\M', ' ', 'g')),
           '^(paris|lyon|marseille) \d.*$', '\1'
         )
$$;

-- Toutes les alertes actives qui suivent une commune, par elles-mêmes ou par leur zone surveillée active.
create temporary table commune_alerts on commit drop as
select alert.id, alert.user_id, alert.created_at, alert.last_evaluated_at, place.city,
       pg_temp.commune_name(place.city) as commune
  from public.user_alerts alert
  left join public.user_watched_zones zone
    on zone.id = alert.watched_zone_id and zone.user_id = alert.user_id and zone.is_active
 cross join lateral (select coalesce(nullif(btrim(alert.city), ''), btrim(zone.city)) as city) place
 where alert.is_active
   and place.city <> '';

create temporary table city_alerts on commit drop as
select id, user_id
  from commune_alerts
 where last_evaluated_at is not null
   and created_at < timestamptz '2026-12-27 09:52:00+00'
   and (commune in ('paris', 'lyon', 'marseille') or commune ~ '^sainte? .');

-- Notifications des comptes visés, pour des ventes encore ouvertes (OPEN_SALE_STATUSES, src/lib/listing-evidence.ts).
create temporary table open_notifications on commit drop as
select notification.user_id, notification.alert_id, notification.match_id, notification.sale_id,
       notification.notification_kind, notification.delivery_channel, notification.delivery_status,
       notification.created_at, sale.city
  from public.user_alert_notifications notification
  join public.auction_sales sale on sale.id = notification.sale_id
 where sale.status in ('upcoming', 'unknown', 'postponed')
   and notification.user_id in (select user_id from city_alerts);

-- Comptes Analyse dont une alerte active n'a pas, pour une vente déjà notifiée, la ligne qui empêche de la renvoyer.
create temporary table accounts_notified_otherwise on commit drop as
select distinct alert.user_id
  from public.user_alerts alert
  join open_notifications notified on notified.alert_id = alert.id
  left join public.user_notification_preferences preference on preference.user_id = alert.user_id
 cross join lateral (
         -- notificationKindForFrequency (src/lib/alert-notifications.ts).
         select case alert.alert_frequency when 'weekly' then 'weekly_digest' else 'daily_digest' end as kind
       ) expected
 where alert.is_active
   and app_private.has_active_analysis_access(alert.user_id)
   and (
     not exists (
       select 1 from open_notifications same
        where same.match_id = notified.match_id and same.notification_kind = expected.kind
          and same.delivery_channel = 'in_app'
     )
     or (
       preference.alert_email_enabled
       and (
         notified.delivery_channel = 'email' or notified.created_at < preference.alert_email_consented_at
       )
       and not exists (
         select 1 from open_notifications same
          where same.match_id = notified.match_id and same.notification_kind = expected.kind
            and same.delivery_channel = 'email'
       )
     )
   )
union
-- Alerte que l'évaluation remettra en quotidien : son genre change après le premier envoi, même sans vente notifiée.
select alert.user_id
  from public.user_alerts alert
 where alert.is_active
   and alert.frequency_downgraded_at is not null
   and alert.user_id in (select user_id from city_alerts)
   and app_private.has_active_analysis_access(alert.user_id);

create temporary table accounts_served_by_another_alert on commit drop as
select distinct alert.user_id
  from commune_alerts alert
  join open_notifications notified
    on notified.user_id = alert.user_id and notified.alert_id <> alert.id
 where notified.delivery_status in ('queued', 'sent')
   and pg_temp.commune_name(notified.city) = alert.commune
   -- Même écriture : l'ancienne règle trouvait déjà cette vente, la relecture n'y change rien.
   and lower(btrim(notified.city)) <> lower(alert.city)
   and not exists (
     select 1 from open_notifications own where own.alert_id = alert.id and own.sale_id = notified.sale_id
   );

create temporary table alerts_to_reread on commit drop as
select id
  from city_alerts
 where user_id not in (select user_id from accounts_notified_otherwise)
   and user_id not in (select user_id from accounts_served_by_another_alert);

\if :apply
  do $cap$
  begin
    if (select count(*) from alerts_to_reread) > 200 then
      raise exception 'Trop d''alertes à relire (maximum 200) : rien n''est écrit.';
    end if;
  end;
  $cap$;
\endif

-- Une alerte à la fois : un refus du déclencheur ne doit pas annuler les autres. Le contrôle fait la même écriture, puis
-- l'annule : le refus se lit donc dans la règle elle-même.
create temporary table refused_alerts (id uuid) on commit drop;
create temporary table reread_alerts (id uuid) on commit drop;
do $reread$
declare
  v_id uuid;
begin
  for v_id in select id from alerts_to_reread order by id loop
    begin
      update public.user_alerts
         set last_evaluated_at = null
       where id = v_id and is_active and last_evaluated_at is not null;
      if found then
        insert into reread_alerts values (v_id);
      end if;
    exception when insufficient_privilege then
      insert into refused_alerts values (v_id);
    end;
  end loop;
end;
$reread$;

select category as categorie, case when found then 'au moins une' else 'aucune' end as alertes
  from (values
    (1, 'à relire', exists (select 1 from reread_alerts)),
    (2, 'laissée : une vente déjà notifiée repartirait', exists (select 1 from accounts_notified_otherwise)),
    (3, 'laissée : une autre alerte a annoncé la commune', exists (select 1 from accounts_served_by_another_alert)),
    (4, 'laissée : refusée par la règle de l''offre gratuite', exists (select 1 from refused_alerts))
  ) as category_state (position, category, found)
 order by position;

\if :apply
  commit;
  \echo Application terminee : la prochaine evaluation des alertes relit ces alertes en entier.
\else
  rollback;
  \echo Controle seulement : relancer avec -v apply=1 pour appliquer.
\endif

-- RETOUR ARRIÈRE : aucun n'est utile. Une alerte sans date d'évaluation est relue à l'évaluation suivante, qui la redate.
