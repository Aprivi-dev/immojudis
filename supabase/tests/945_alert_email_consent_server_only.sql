-- 20261226100000 : la preuve du consentement aux alertes par email est posée par la base, comme celle
-- des autres consentements (tests 550, 630, 654 et 922).
--   * structure : version du texte et source du retrait, nulles par défaut, bornées ;
--   * droits : ni authenticated ni anon n'écrivent une colonne de ce consentement ;
--   * déclencheur : dates posées par la base, nouvelle date à la réinscription, version et source du
--     retrait gardées du seul rôle service_role, source du consentement gardée au retrait, un second
--     retrait ne redate rien ;
--   * mêmes règles par la forme réelle de l'upsert PostgREST d'un objet (section 7 bis :
--     insert ... on conflict (user_id) do update set colonne = excluded.colonne, pour les seules
--     colonnes envoyées), où la ligne proposée passe d'abord par le déclencheur d'insertion.
begin;

select plan(29);

-- Structure -------------------------------------------------------------------------------------------
select has_column('public', 'user_notification_preferences', 'alert_email_consent_text_version', 'la version du texte existe');
select has_column('public', 'user_notification_preferences', 'alert_email_revocation_source', 'la source du retrait existe');

select ok(
  exists (
    select 1
    from pg_trigger trigger_row
    where trigger_row.tgrelid = 'public.user_notification_preferences'::regclass
      and trigger_row.tgname = 'immojudis_user_notification_preferences_alert_email_consent'
      and not trigger_row.tgisinternal
      and (trigger_row.tgtype & 1) = 1 -- par ligne
      and (trigger_row.tgtype & 2) = 2 -- avant
      and (trigger_row.tgtype & 4) = 4 -- insert
      and (trigger_row.tgtype & 16) = 16 -- update
  ),
  'un déclencheur par ligne, avant insert et update, pose la preuve du consentement'
);

select ok(
  (
    select procedure_row.proconfig @> array['search_path=""']::text[]
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
      and pg_get_functiondef(procedure_row.oid) ~ 'service_role'
    from pg_proc procedure_row
    where procedure_row.oid = 'app_private.enforce_alert_email_consent_proof()'::regprocedure
  ),
  'la fonction du déclencheur a un search_path vide, n''est exécutable ni par anon ni par authenticated, et ne garde la version que du rôle de service'
);

-- Droits ---------------------------------------------------------------------------------------------
select ok(
  not exists (
    select 1
    from unnest(array[
      'alert_email_enabled', 'alert_email_consented_at', 'alert_email_revoked_at', 'consent_source',
      'alert_email_consent_text_version', 'alert_email_revocation_source'
    ]) as c(name)
    where has_column_privilege('authenticated', 'public.user_notification_preferences', c.name, 'UPDATE')
       or has_column_privilege('authenticated', 'public.user_notification_preferences', c.name, 'INSERT')
  ),
  'authenticated ne peut écrire aucune colonne du consentement aux alertes : seule la route serveur l''écrit'
);

select ok(
  has_table_privilege('authenticated', 'public.user_notification_preferences', 'SELECT')
  and has_table_privilege('authenticated', 'public.user_notification_preferences', 'DELETE')
  and has_column_privilege('authenticated', 'public.user_notification_preferences', 'weekly_digest_weekday', 'UPDATE'),
  'authenticated lit encore sa ligne, peut la supprimer et écrire le jour du récapitulatif'
);

select ok(
  not exists (
    select 1
    from unnest(array[
      'alert_email_enabled', 'alert_email_consented_at', 'alert_email_revoked_at', 'consent_source',
      'alert_email_consent_text_version', 'alert_email_revocation_source'
    ]) as c(name)
    where has_column_privilege('anon', 'public.user_notification_preferences', c.name, 'UPDATE')
       or has_column_privilege('anon', 'public.user_notification_preferences', c.name, 'INSERT')
  ),
  'anon ne peut écrire aucune colonne du consentement aux alertes'
);

-- Données --------------------------------------------------------------------------------------------
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('94500000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'alert-email-a@example.test', '', now(), now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('94500000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'alert-email-b@example.test', '', now(), now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('94500000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'alert-email-c@example.test', '', now(), now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('94500000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'alert-email-d@example.test', '', now(), now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('94500000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'alert-email-e@example.test', '', now(), now(), now(),
   '{}'::jsonb, '{}'::jsonb);

-- Le navigateur ne peut pas s'inscrire lui-même.
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = '94500000-0000-4000-8000-000000000002';
set local role authenticated;

select throws_ok(
  $$insert into public.user_notification_preferences (user_id, alert_email_enabled, alert_email_consented_at)
    values ('94500000-0000-4000-8000-000000000002', true, '2000-01-01 00:00:00+00')$$,
  '42501', null, 'une personne connectée ne peut pas s''inscrire aux alertes par email en écrivant sa ligne'
);

reset role;

-- La route serveur écrit avec le rôle de service.
set local role service_role;

-- 1. Insertion avec consentement et dates forgées : dates posées par la base, version de la route gardée.
insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_consented_at, alert_email_revoked_at,
  alert_email_consent_text_version, alert_email_revocation_source, consent_source
) values (
  '94500000-0000-4000-8000-000000000001', true, '2000-01-01 00:00:00+00', '1999-01-01 00:00:00+00',
  'version-test.1', 'settings', 'alert_creation'
);

select ok(
  (
    select alert_email_consented_at > now() - interval '1 minute'
      and alert_email_consented_at <= clock_timestamp()
      and alert_email_revoked_at is null
      and alert_email_revocation_source is null
      and alert_email_consent_text_version = 'version-test.1'
      and consent_source = 'alert_creation'
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'à l''insertion, la date du consentement est posée par la base, la version de la route et la source du consentement sont gardées'
);

-- 2. Insertion sans consentement et preuves forgées : rien n'est gardé.
insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_consented_at, alert_email_revoked_at,
  alert_email_consent_text_version
) values (
  '94500000-0000-4000-8000-000000000002', false, '2000-01-01 00:00:00+00', '1999-01-01 00:00:00+00',
  'forgee'
);

select is(
  (
    select concat_ws(
      ':',
      coalesce(alert_email_consented_at::text, 'null'),
      coalesce(alert_email_revoked_at::text, 'null'),
      coalesce(alert_email_consent_text_version, 'null'),
      coalesce(alert_email_revocation_source, 'null')
    )
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000002'
  ),
  'null:null:null:null',
  'à l''insertion sans consentement, aucune preuve forgée n''est gardée'
);

-- Un retrait pour un compte qui n'a pas encore de ligne (rebond d'un autre email, par exemple) : la
-- voie est gardée, la date posée par la base, aucun consentement n'est inventé.
insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_revoked_at, alert_email_revocation_source
) values (
  '94500000-0000-4000-8000-000000000003', false, '1999-01-01 00:00:00+00', 'email_bounce'
);

select ok(
  (
    select not alert_email_enabled
      and alert_email_consented_at is null
      and alert_email_revoked_at > now() - interval '1 minute'
      and alert_email_revoked_at <= clock_timestamp()
      and alert_email_revocation_source = 'email_bounce'
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000003'
  ),
  'un retrait sans ligne existante garde sa voie et prend la date de la base, sans consentement inventé'
);

-- 3. Retrait par upsert (comme revokeEmailAlertConsent) avec une date forgée : la date du retrait vient
-- de la base, la source du retrait de la route, la preuve du consentement donné est gardée, et la
-- source du consentement n'est pas réécrite.
create temporary table w945_first as
select alert_email_consented_at as consented_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000001';

select pg_sleep(0.05);

insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_revoked_at, alert_email_revocation_source, consent_source
) values (
  '94500000-0000-4000-8000-000000000001', false, '1999-01-01 00:00:00+00', 'unsubscribe_link',
  'settings'
)
on conflict (user_id) do update
set alert_email_enabled = excluded.alert_email_enabled,
    alert_email_revoked_at = excluded.alert_email_revoked_at,
    alert_email_revocation_source = excluded.alert_email_revocation_source,
    consent_source = excluded.consent_source;

select ok(
  (
    select not preference.alert_email_enabled
      and preference.alert_email_revoked_at > now() - interval '1 minute'
      and preference.alert_email_revoked_at <= clock_timestamp()
      and preference.alert_email_revocation_source = 'unsubscribe_link'
      and preference.alert_email_consented_at = first_row.consented_at
      and preference.alert_email_consent_text_version = 'version-test.1'
      and preference.consent_source = 'alert_creation'
    from public.user_notification_preferences preference
    cross join w945_first first_row
    where preference.user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'au retrait, la date est posée par la base, la source du retrait notée, la preuve du consentement et sa source gardées'
);

-- 4. Un second retrait (lien rouvert, évènement rejoué) ou une mise à jour sans bascule ne change aucune
-- preuve, même forgée.
create temporary table w945_revoked as
select alert_email_consented_at as consented_at, alert_email_revoked_at as revoked_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000001';

update public.user_notification_preferences
set alert_email_enabled = false,
    alert_email_consented_at = '1990-01-01 00:00:00+00',
    alert_email_revoked_at = '1990-01-01 00:00:00+00',
    alert_email_consent_text_version = 'forgee',
    alert_email_revocation_source = 'email_complaint',
    consent_source = 'admin'
where user_id = '94500000-0000-4000-8000-000000000001';

select ok(
  (
    select preference.alert_email_consented_at = revoked.consented_at
      and preference.alert_email_revoked_at = revoked.revoked_at
      and preference.alert_email_consent_text_version = 'version-test.1'
      and preference.alert_email_revocation_source = 'unsubscribe_link'
      and preference.consent_source = 'alert_creation'
    from public.user_notification_preferences preference
    cross join w945_revoked revoked
    where preference.user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'sans bascule, ni les dates, ni la version, ni la source du retrait, ni celle du consentement ne peuvent être réécrites'
);

-- 5. Réinscription après le retrait : nouvelle date, retrait et source du retrait effacés, nouvelle
-- version et nouvelle source du consentement prises de la route.
select pg_sleep(0.05);

update public.user_notification_preferences
set alert_email_enabled = true,
    alert_email_consented_at = '1990-01-01 00:00:00+00',
    alert_email_consent_text_version = 'version-test.2',
    consent_source = 'settings'
where user_id = '94500000-0000-4000-8000-000000000001';

select ok(
  (
    select preference.alert_email_enabled
      and preference.alert_email_consented_at > revoked.revoked_at
      and preference.alert_email_consented_at <= clock_timestamp()
      and preference.alert_email_revoked_at is null
      and preference.alert_email_revocation_source is null
      and preference.alert_email_consent_text_version = 'version-test.2'
      and preference.consent_source = 'settings'
    from public.user_notification_preferences preference
    cross join w945_revoked revoked
    where preference.user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'à la réinscription, le consentement prend une nouvelle date et le retrait précédent est effacé'
);

-- 6. Réenregistrer « actif » garde la date du consentement en cours.
create temporary table w945_active as
select alert_email_consented_at as consented_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000001';

update public.user_notification_preferences
set alert_email_enabled = true, alert_email_consented_at = now() + interval '1 day'
where user_id = '94500000-0000-4000-8000-000000000001';

select ok(
  (
    select preference.alert_email_consented_at = active.consented_at
    from public.user_notification_preferences preference
    cross join w945_active active
    where preference.user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'réenregistrer « actif » garde la date du consentement en cours'
);

-- 7. Les autres consentements, indépendants, ne touchent pas à cette preuve.
update public.user_notification_preferences
set weekly_digest_enabled = true, sale_results_enabled = true, sale_reminders_enabled = true,
    marketing_emails_enabled = true
where user_id = '94500000-0000-4000-8000-000000000001';

select ok(
  (
    select preference.alert_email_consented_at = active.consented_at
      and preference.alert_email_enabled
    from public.user_notification_preferences preference
    cross join w945_active active
    where preference.user_id = '94500000-0000-4000-8000-000000000001'
  ),
  'activer les autres consentements ne touche pas à la preuve des alertes par email'
);

-- 7 bis. Par upsert, la forme réelle des écritures de la route (PostgREST, un objet) : la ligne
-- proposée passe par le déclencheur d'insertion, puis la mise à jour ne pose que les colonnes envoyées.
insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_consent_text_version, consent_source
) values ('94500000-0000-4000-8000-000000000004', true, 'version-test.1', 'alert_creation');

create temporary table w945_upsert_consent as
select alert_email_consented_at as consented_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000004';

-- a) Upsert d'une autre colonne sur une ligne cochée : la ligne proposée (case décochée par défaut)
-- n'est pas reprise, rien ne bascule.
insert into public.user_notification_preferences (user_id, sale_reminders_enabled)
values ('94500000-0000-4000-8000-000000000004', true)
on conflict (user_id) do update
set sale_reminders_enabled = excluded.sale_reminders_enabled;

select ok(
  (
    select preference.alert_email_enabled
      and preference.alert_email_consented_at = consent.consented_at
      and preference.alert_email_revoked_at is null
      and preference.alert_email_revocation_source is null
      and preference.alert_email_consent_text_version = 'version-test.1'
      and preference.consent_source = 'alert_creation'
    from public.user_notification_preferences preference
    cross join w945_upsert_consent consent
    where preference.user_id = '94500000-0000-4000-8000-000000000004'
  ),
  'upsert d''une autre colonne sur une ligne cochée : rien ne bascule, aucune preuve n''est effacée'
);

-- b) Retrait par upsert sans source (forme de l'ancien code, qui envoyait consent_source) : retrait
-- daté par la base, source du retrait nulle, source du consentement gardée.
select pg_sleep(0.05);

insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_revoked_at, consent_source
) values ('94500000-0000-4000-8000-000000000004', false, '1999-01-01 00:00:00+00', 'settings')
on conflict (user_id) do update
set alert_email_enabled = excluded.alert_email_enabled,
    alert_email_revoked_at = excluded.alert_email_revoked_at,
    consent_source = excluded.consent_source;

select ok(
  (
    select not preference.alert_email_enabled
      and preference.alert_email_revoked_at > consent.consented_at
      and preference.alert_email_revoked_at <= clock_timestamp()
      and preference.alert_email_revocation_source is null
      and preference.alert_email_consented_at = consent.consented_at
      and preference.alert_email_consent_text_version = 'version-test.1'
      and preference.consent_source = 'alert_creation'
    from public.user_notification_preferences preference
    cross join w945_upsert_consent consent
    where preference.user_id = '94500000-0000-4000-8000-000000000004'
  ),
  'retrait par upsert sans source : daté par la base, source du retrait nulle, source du consentement gardée'
);

create temporary table w945_upsert_revoked as
select alert_email_revoked_at as revoked_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000004';

-- c) Second retrait par upsert, avec une source : la ligne proposée est datée par le déclencheur
-- d'insertion, mais la mise à jour sans bascule ne reprend ni cette date ni cette voie.
select pg_sleep(0.05);

insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_revoked_at, alert_email_revocation_source
) values ('94500000-0000-4000-8000-000000000004', false, '1999-01-01 00:00:00+00', 'email_bounce')
on conflict (user_id) do update
set alert_email_enabled = excluded.alert_email_enabled,
    alert_email_revoked_at = excluded.alert_email_revoked_at,
    alert_email_revocation_source = excluded.alert_email_revocation_source;

select ok(
  (
    select preference.alert_email_revoked_at = revoked.revoked_at
      and preference.alert_email_revocation_source is null
      and preference.consent_source = 'alert_creation'
    from public.user_notification_preferences preference
    cross join w945_upsert_revoked revoked
    where preference.user_id = '94500000-0000-4000-8000-000000000004'
  ),
  'second retrait par upsert avec une source : ni la date ni la voie du retrait ne changent'
);

-- d) Réinscription par upsert, comme la route : elle envoie toujours la version du texte, nulle tant
-- qu'aucune n'est choisie (ALERT_EMAIL_CONSENT_TEXT_VERSION) : l'ancienne version n'est pas reprise.
select pg_sleep(0.05);

insert into public.user_notification_preferences (
  user_id, alert_email_enabled, consent_source, alert_email_consent_text_version,
  alert_email_consented_at, alert_email_revoked_at
) values (
  '94500000-0000-4000-8000-000000000004', true, 'settings', null, '1990-01-01 00:00:00+00', null
)
on conflict (user_id) do update
set alert_email_enabled = excluded.alert_email_enabled,
    consent_source = excluded.consent_source,
    alert_email_consent_text_version = excluded.alert_email_consent_text_version,
    alert_email_consented_at = excluded.alert_email_consented_at,
    alert_email_revoked_at = excluded.alert_email_revoked_at;

select ok(
  (
    select preference.alert_email_enabled
      and preference.alert_email_consented_at > revoked.revoked_at
      and preference.alert_email_consented_at <= clock_timestamp()
      and preference.alert_email_revoked_at is null
      and preference.alert_email_revocation_source is null
      and preference.alert_email_consent_text_version is null
      and preference.consent_source = 'settings'
    from public.user_notification_preferences preference
    cross join w945_upsert_revoked revoked
    where preference.user_id = '94500000-0000-4000-8000-000000000004'
  ),
  'réinscription par upsert de la route (version nulle envoyée) : nouvelle date, version nulle, ancienne version non reprise'
);

-- Même réinscription par un écrivain qui n'est pas le rôle de service et n'envoie pas la version :
-- celle du consentement retiré n'est pas rattachée au nouveau.
insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_consent_text_version, consent_source
) values ('94500000-0000-4000-8000-000000000005', true, 'version-test.1', 'alert_creation');

update public.user_notification_preferences
set alert_email_enabled = false
where user_id = '94500000-0000-4000-8000-000000000005';

create temporary table w945_untrusted_revoked as
select alert_email_revoked_at as revoked_at
from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000005';

select pg_sleep(0.05);

reset role;

insert into public.user_notification_preferences (user_id, alert_email_enabled)
values ('94500000-0000-4000-8000-000000000005', true)
on conflict (user_id) do update
set alert_email_enabled = excluded.alert_email_enabled;

select ok(
  (
    select preference.alert_email_enabled
      and preference.alert_email_consented_at > revoked.revoked_at
      and preference.alert_email_consent_text_version is null
    from public.user_notification_preferences preference
    cross join w945_untrusted_revoked revoked
    where preference.user_id = '94500000-0000-4000-8000-000000000005'
  ),
  'réinscription par upsert d''un écrivain qui n''est pas le rôle de service : nouvelle date, version nulle'
);

-- e) Le navigateur ne peut pas basculer le consentement, mais garde l'upsert du jour du récapitulatif.
set local "request.jwt.claim.sub" = '94500000-0000-4000-8000-000000000004';
set local role authenticated;

select throws_ok(
  $$update public.user_notification_preferences
    set alert_email_enabled = false
    where user_id = '94500000-0000-4000-8000-000000000004'$$,
  '42501', null, 'une personne connectée ne peut pas retirer ni donner son consentement en écrivant sa ligne'
);

insert into public.user_notification_preferences (user_id, weekly_digest_weekday)
values ('94500000-0000-4000-8000-000000000004', 4)
on conflict (user_id) do update
set weekly_digest_weekday = excluded.weekly_digest_weekday;

reset role;

select ok(
  (
    select weekly_digest_weekday = 4 and alert_email_enabled and consent_source = 'settings'
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000004'
  ),
  'une personne connectée enregistre toujours le jour du récapitulatif par upsert, sans toucher au consentement'
);

set local role service_role;

-- 8. Valeurs bornées : version de 80 caractères au plus, source du retrait dans la liste fermée.
select throws_ok(
  $$update public.user_notification_preferences
    set alert_email_enabled = true, alert_email_consent_text_version = repeat('x', 81)
    where user_id = '94500000-0000-4000-8000-000000000002'$$,
  '23514', null, 'la version du texte est bornée à 80 caractères'
);

select throws_ok(
  $$update public.user_notification_preferences
    set alert_email_enabled = false, alert_email_revocation_source = 'texte libre'
    where user_id = '94500000-0000-4000-8000-000000000001'$$,
  '23514', null, 'la source du retrait est une valeur de la liste fermée, jamais un texte libre'
);

-- 9. Un écrivain qui n'est pas le rôle de service ne pose ni la version ni la source du retrait.
reset role;

update public.user_notification_preferences
set alert_email_enabled = true, alert_email_consent_text_version = 'forgee'
where user_id = '94500000-0000-4000-8000-000000000002';

select ok(
  (
    select alert_email_enabled
      and alert_email_consented_at is not null
      and alert_email_consent_text_version is null
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000002'
  ),
  'à l''activation, la version envoyée par un écrivain qui n''est pas le rôle de service est ignorée'
);

update public.user_notification_preferences
set alert_email_enabled = false, alert_email_revocation_source = 'settings'
where user_id = '94500000-0000-4000-8000-000000000002';

select ok(
  (
    select not alert_email_enabled
      and alert_email_revoked_at is not null
      and alert_email_revocation_source is null
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000002'
  ),
  'au retrait, la source envoyée par un écrivain qui n''est pas le rôle de service est ignorée'
);

delete from public.user_notification_preferences
where user_id = '94500000-0000-4000-8000-000000000003';

insert into public.user_notification_preferences (
  user_id, alert_email_enabled, alert_email_revocation_source
) values ('94500000-0000-4000-8000-000000000003', false, 'settings');

select ok(
  (
    select alert_email_revoked_at is null and alert_email_revocation_source is null
    from public.user_notification_preferences
    where user_id = '94500000-0000-4000-8000-000000000003'
  ),
  'à l''insertion, la source du retrait envoyée par un écrivain qui n''est pas le rôle de service est ignorée'
);

-- 10. Aucune ligne n'a le consentement actif sans date de consentement.
select ok(
  not exists (
    select 1
    from public.user_notification_preferences
    where alert_email_enabled and alert_email_consented_at is null
  ),
  'aucune ligne n''a le consentement actif sans date de consentement'
);

select * from finish();
rollback;
