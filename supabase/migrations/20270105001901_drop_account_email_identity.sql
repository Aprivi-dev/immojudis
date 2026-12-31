begin;

set local lock_timeout = '5s';

-- 20270105001901 : la forme normalisée de l'adresse email des comptes disparaît.
--
-- RÈGLE. app_private.account_email_identity (adresse sans sous-adresse ni points Gmail, une ligne par compte) ne
-- servait qu'à réserver l'essai gratuit à un compte par boîte. Plus aucune fonction ne la lit (20270105001900) : la
-- table, le déclencheur qui la remplissait et app_private.canonical_email disparaissent. is_disposable_email_domain
-- reste : app_private.signup_trial_ends_at la lit et n'enregistre rien.
--
-- DÉCLENCHEUR. auth.users appartient à Supabase : « drop trigger » y demande d'en être propriétaire.
-- « drop function … cascade » ne demande que d'être propriétaire de la fonction, et retire le déclencheur avec elle.
-- Verrou exclusif bref sur auth.users, borné par lock_timeout ; une seule transaction.
--
-- DONNÉES SUPPRIMÉES : toute la table app_private.account_email_identity. Elle est dérivée d'auth.users, non modifiée.
-- RETOUR ARRIÈRE : reprendre les sections 1 et 2 de 20261029110000 (fonctions, table, déclencheur), puis remplir la table,
-- que le déclencheur ne remplit que pour les comptes créés ou modifiés ensuite :
--   insert into app_private.account_email_identity (user_id, canonical_email, email_confirmed_at)
--   select id, app_private.canonical_email(email), email_confirmed_at from auth.users
--   where btrim(coalesce(email, '')) <> ''
--   on conflict (user_id) do update
--     set canonical_email = excluded.canonical_email, email_confirmed_at = excluded.email_confirmed_at, updated_at = now();

drop function app_private.sync_account_email_identity() cascade;
drop table app_private.account_email_identity;
drop function app_private.canonical_email(text);

-- Le corps des fonctions n'est pas suivi par les dépendances : une lecture oubliée se voit ici.
do $do$
begin
  if to_regclass('app_private.account_email_identity') is not null
    or exists (
      select 1 from pg_catalog.pg_trigger trigger_row
      where trigger_row.tgname = 'immojudis_sync_account_email_identity'
    )
    or exists (
      select 1 from pg_catalog.pg_proc function_row
      where function_row.prosrc ~ 'account_email_identity|canonical_email'
    )
  then
    raise exception 'The account email identity is still present or still read.';
  end if;
end
$do$;

notify pgrst, 'reload schema';

commit;
