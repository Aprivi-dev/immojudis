begin;

set local lock_timeout = '5s';

-- Audit n° 83, partie D12 : la preuve du consentement aux alertes par email est alignée sur celle des
-- autres consentements de la table (rappels d'audience 20261029130000, « Ma semaine » et alerte de
-- résultat 20261030120000, droits et version du texte 20261031100400, emails de nouveautés et
-- d'offres 20261210100100).
--
-- Constat sur le code et les migrations au 14/12/2026 :
--   * les dates alert_email_consented_at et alert_email_revoked_at étaient calculées par la route
--     serveur, sans déclencheur : rien ne les protégeait d'un autre écrivain ;
--   * le rôle authenticated gardait l'écriture de alert_email_enabled, des deux dates et de
--     consent_source (20261031100400 les lui avait laissées) ;
--   * une réinscription après un retrait gardait la date du premier consentement ;
--   * aucune version du texte consenti ;
--   * un retrait par le lien d'un email réécrivait consent_source à « settings » : la source du
--     consentement était perdue et celle du retrait n'était pas notée.
--
-- Ce que fait cette migration (aucune ligne existante n'est modifiée, aucune preuve n'est inventée) :
--   1. deux colonnes, nulles pour toutes les lignes existantes :
--      * alert_email_consent_text_version : version du texte présenté, que seule la route serveur
--        (rôle service_role) peut poser, à la bascule false -> true, comme pour les autres
--        consentements. La route l'envoie à chaque inscription (constante
--        ALERT_EMAIL_CONSENT_TEXT_VERSION, src/lib/notification-preferences.ts), nulle tant que le
--        propriétaire n'a pas choisi les versions (plusieurs libellés de la case coexistent : réglages,
--        création d'alerte, accueil) ;
--      * alert_email_revocation_source : voie du retrait, une valeur fermée (réglages du compte, lien
--        de désinscription d'un email, rebond définitif, plainte pour indésirable), jamais un texte
--        libre ;
--   2. un déclencheur before insert or update qui pose les dates, même règle que
--      app_private.enforce_marketing_email_consent_proof :
--      * insertion  : case cochée -> consented_at = maintenant, revoked_at et source du retrait = null,
--                     version gardée du seul service_role ; case décochée -> consented_at et version =
--                     null ; revoked_at = maintenant si service_role envoie une source du retrait
--                     (retrait par upsert d'un compte qui n'a pas encore de ligne, ou valeurs reprises
--                     par la mise à jour en cas de conflit, PostgreSQL passant la ligne proposée après
--                     ce déclencheur), sinon revoked_at et source du retrait = null ;
--      * bascule false -> true : consented_at = maintenant (nouvelle date, même après un retrait),
--                     revoked_at et source du retrait = null ; version envoyée par service_role
--                     (toujours envoyée par la route, même nulle), null pour tout autre écrivain : la
--                     version d'un consentement retiré n'est jamais rattachée au nouveau ;
--      * bascule true -> false : revoked_at = maintenant, source du retrait du seul service_role,
--                     consented_at, version et consent_source conservés (preuve du consentement
--                     retiré) ;
--      * toute autre mise à jour : dates, version, source du retrait et consent_source reprennent leur
--                     valeur précédente (un second retrait ne redate rien) ;
--      consent_source (source du consentement) ne change donc plus qu'à un consentement ;
--   3. le rôle authenticated perd l'écriture (insert et update) de alert_email_enabled, des deux dates
--      et de consent_source ; les deux nouvelles colonnes ne lui sont pas accordées. Il garde la lecture
--      de sa ligne, la suppression (droit à l'effacement) et l'écriture de user_id et
--      weekly_digest_weekday. Tout passe par la route serveur (service_role).
--
-- Retrait par upsert d'un compte sans ligne (comportement assumé). Les retraits de la route
-- (revokeEmailAlertConsent : lien de désinscription, rebond, plainte) arrivent par upsert. La ligne
-- proposée doit porter la voie du retrait jusqu'à la mise à jour en cas de conflit (PostgreSQL passe
-- la ligne proposée par ce déclencheur avant de détecter le conflit, puis la mise à jour lit
-- excluded) : l'insertion garde donc la voie et date le retrait, même sans consentement préalable. Un
-- compte sans ligne reçoit ainsi un retrait daté, avec sa voie, sans aucun consentement. Conséquence :
-- pour un même évènement, la trace dépend de l'existence de la ligne (sans ligne : retrait daté et voie
-- notée ; avec une ligne jamais cochée : ni date ni voie, rien ne bascule). Lors d'un rebond ou d'une
-- plainte, les retraits des différents consentements partent en parallèle (revokeAllEmailConsents) :
-- si un autre retrait crée la ligne d'abord, celui des alertes devient une mise à jour sans bascule,
-- et la voie n'est pas notée alors qu'il n'y avait aucun consentement à retirer.
--
-- Ordre migration / déploiement. Le code de la même PR se déploie à la fusion, avant cette migration
-- (appliquée ensuite depuis main) : il tourne avant comme après. Avant la migration, les deux colonnes
-- manquent : le code réécrit sans elles (repli de upsertNotificationPreferences,
-- src/lib/notification-preferences.ts) et les dates restent celles qu'il calcule. Après la migration,
-- l'ancien code fonctionne aussi : il écrit avec service_role (dates remplacées par la base, source du
-- retrait et version laissées nulles).
--
-- Écart assumé à la règle 8 de supabase/README.md (resserrer un droit en deux temps : le code qui
-- n'utilise plus l'ancien droit, déployé, puis la migration dans une PR suivante). Ici le code et le
-- retrait des droits d'authenticated partent dans la même PR, sans risque : l'ancien code en ligne
-- écrivait déjà ces colonnes avec le rôle de service (supabaseAdmin), jamais avec celui de la
-- personne ; aucun écrivain en ligne ne perd donc un droit dont il se sert.

-- 1. Colonnes ----------------------------------------------------------------------------------------
alter table public.user_notification_preferences
  add column if not exists alert_email_consent_text_version text,
  add column if not exists alert_email_revocation_source text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_notification_preferences'::regclass
      and conname = 'user_notification_preferences_alert_email_text_version_check'
  ) then
    alter table public.user_notification_preferences
      add constraint user_notification_preferences_alert_email_text_version_check
      check (
        alert_email_consent_text_version is null
        or char_length(alert_email_consent_text_version) between 1 and 80
      );
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_notification_preferences'::regclass
      and conname = 'user_notification_preferences_alert_email_revocation_check'
  ) then
    alter table public.user_notification_preferences
      add constraint user_notification_preferences_alert_email_revocation_check
      check (
        alert_email_revocation_source is null
        or alert_email_revocation_source in (
          'settings', 'unsubscribe_link', 'email_bounce', 'email_complaint'
        )
      );
  end if;
end $$;

comment on column public.user_notification_preferences.alert_email_consented_at is
  'Horodatage du consentement en cours aux alertes par email (nouvelle date à chaque réinscription). Posé par le déclencheur immojudis_user_notification_preferences_alert_email_consent, jamais par le client.';
comment on column public.user_notification_preferences.alert_email_revoked_at is
  'Horodatage du retrait du consentement aux alertes par email, gardé jusqu''au consentement suivant. Posé par le déclencheur, jamais par le client.';
comment on column public.user_notification_preferences.consent_source is
  'Voie du consentement en cours aux alertes par email (réglages, création d''alerte). Ne change qu''à un consentement : un retrait ne la réécrit pas.';
comment on column public.user_notification_preferences.alert_email_consent_text_version is
  'Version du texte de consentement aux alertes par email présenté à la personne (posée par la seule route serveur, rôle service_role, à la bascule false -> true). Nulle quand elle n''est pas connue, notamment pour les consentements antérieurs à 20261226100000.';
comment on column public.user_notification_preferences.alert_email_revocation_source is
  'Voie du retrait du consentement aux alertes par email : settings (réglages du compte), unsubscribe_link (lien d''un email), email_bounce (rebond définitif), email_complaint (plainte pour indésirable). Posée par la route serveur (service_role) au retrait, nulle tant que le consentement est actif ou si la voie n''est pas connue.';

-- 2. Déclencheur -------------------------------------------------------------------------------------
create or replace function app_private.enforce_alert_email_consent_proof()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  -- Seule la route serveur (rôle de service) peut poser la version du texte et la source du retrait.
  v_trusted boolean := current_user = 'service_role';
begin
  if tg_op = 'INSERT' then
    if new.alert_email_enabled then
      new.alert_email_consented_at := pg_catalog.statement_timestamp();
      new.alert_email_revoked_at := null;
      new.alert_email_revocation_source := null;
      if not v_trusted then
        new.alert_email_consent_text_version := null;
      end if;
    else
      new.alert_email_consented_at := null;
      new.alert_email_consent_text_version := null;
      -- Un retrait de la route arrive par upsert : la ligne peut ne pas exister encore. Sa voie est
      -- gardée et datée d'ici ; s'il y a conflit, la mise à jour qui suit reçoit ces valeurs
      -- (excluded) et applique ses propres règles ci-dessous.
      if v_trusted and new.alert_email_revocation_source is not null then
        new.alert_email_revoked_at := pg_catalog.statement_timestamp();
      else
        new.alert_email_revoked_at := null;
        new.alert_email_revocation_source := null;
      end if;
    end if;
    return new;
  end if;

  if new.alert_email_enabled and not old.alert_email_enabled then
    -- Nouveau consentement : la date est celle de cette instruction, la version vient de la route.
    new.alert_email_consented_at := pg_catalog.statement_timestamp();
    new.alert_email_revoked_at := null;
    new.alert_email_revocation_source := null;
    if not v_trusted then
      new.alert_email_consent_text_version := null;
    end if;
  elsif old.alert_email_enabled and not new.alert_email_enabled then
    -- Retrait : la preuve du consentement donné est gardée, la date du retrait est celle d'ici.
    new.alert_email_consented_at := old.alert_email_consented_at;
    new.alert_email_revoked_at := pg_catalog.statement_timestamp();
    new.alert_email_consent_text_version := old.alert_email_consent_text_version;
    new.consent_source := old.consent_source;
    if not v_trusted then
      new.alert_email_revocation_source := null;
    end if;
  else
    new.alert_email_consented_at := old.alert_email_consented_at;
    new.alert_email_revoked_at := old.alert_email_revoked_at;
    new.alert_email_revocation_source := old.alert_email_revocation_source;
    new.alert_email_consent_text_version := old.alert_email_consent_text_version;
    new.consent_source := old.consent_source;
  end if;
  return new;
end;
$function$;

revoke all on function app_private.enforce_alert_email_consent_proof()
  from public, anon, authenticated;

comment on function app_private.enforce_alert_email_consent_proof() is
  'Déclencheur de user_notification_preferences : pose les dates de consentement et de retrait des alertes par email, en ignorant les valeurs envoyées par le client ; la version du texte consenti et la source du retrait ne sont prises que d''un écrivain au rôle service_role (la route serveur), jamais d''un autre rôle.';

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.user_notification_preferences'::regclass
      and tgname = 'immojudis_user_notification_preferences_alert_email_consent'
      and not tgisinternal
  ) then
    create trigger immojudis_user_notification_preferences_alert_email_consent
      before insert or update on public.user_notification_preferences
      for each row
      execute function app_private.enforce_alert_email_consent_proof();
  end if;
end $$;

-- 3. Droits ------------------------------------------------------------------------------------------
-- Depuis 20261031100400, authenticated n'a plus de droit d'écriture sur la table entière, seulement
-- par colonne : retirer ces colonnes-là suffit. select et delete ne changent pas ; service_role garde
-- tout.
revoke insert (alert_email_enabled, alert_email_consented_at, alert_email_revoked_at, consent_source),
  update (alert_email_enabled, alert_email_consented_at, alert_email_revoked_at, consent_source)
  on table public.user_notification_preferences
  from authenticated;

-- Garde : si un droit d'écriture sur la table entière subsistait (pour authenticated ou anon), le
-- retrait par colonne ne suffirait pas. La migration refuse alors de s'appliquer au lieu de laisser le
-- navigateur écrire la preuve.
do $$
declare
  v_role text;
  v_column text;
begin
  foreach v_role in array array['authenticated', 'anon'] loop
    foreach v_column in array array[
      'alert_email_enabled', 'alert_email_consented_at', 'alert_email_revoked_at', 'consent_source',
      'alert_email_consent_text_version', 'alert_email_revocation_source'
    ] loop
      if has_column_privilege(v_role, 'public.user_notification_preferences', v_column, 'INSERT')
        or has_column_privilege(v_role, 'public.user_notification_preferences', v_column, 'UPDATE')
      then
        raise exception '% peut encore écrire user_notification_preferences.% : droit (sur la table ou la colonne) à retirer d''abord', v_role, v_column;
      end if;
    end loop;
  end loop;
end $$;

comment on table public.user_notification_preferences is
  'Préférences de notification et preuves de consentement. Le navigateur ne peut écrire que le jour du récapitulatif : tous les consentements (alertes par email, rappels d''audience, « Ma semaine », alerte de résultat, emails de nouveautés et d''offres : état, dates, version du texte, source) ne s''écrivent que par la route serveur (service_role).';

notify pgrst, 'reload schema';

commit;
