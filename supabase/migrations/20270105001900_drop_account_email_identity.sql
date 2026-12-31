begin;

set local lock_timeout = '5s';

-- 20270105001900 : la base ne garde plus de forme normalisée de l'adresse email des comptes.
--
-- RÈGLE. app_private.account_email_identity (adresse sans sous-adresse ni points Gmail, une ligne par compte) ne
-- servait qu'à réserver l'essai gratuit à un compte par boîte. L'essai est fermé pour tous (20261120100000) : la
-- table, le déclencheur qui la remplissait et app_private.canonical_email disparaissent. is_disposable_email_domain
-- reste : app_private.signup_trial_ends_at la lit et n'enregistre rien.
--
-- EFFET SUR LES ACCÈS : aucun. L'accès par l'essai demande une confirmation d'adresse de moins de 7 jours ET
-- l'interrupteur actif ou une confirmation antérieure à launch_offer.closed_at (01/01/2026). La migration compare
-- les accès Analyse avant et après, et échoue si un seul compte en gagne un.
-- signup_trial_ends_at rend désormais une date, au lieu de null, pour un compte dont la boîte en avait déjà un.
-- ROUVRIR L'ESSAI (set_launch_offer) l'accorderait à chaque compte d'une même boîte : décider d'abord d'une autre
-- règle « une fois par personne ».
--
-- DÉCLENCHEUR. auth.users appartient à Supabase : « drop trigger » y demande d'en être propriétaire.
-- « drop function … cascade » ne demande que d'être propriétaire de la fonction, et retire le déclencheur avec elle.
-- Verrou exclusif bref sur auth.users, borné par lock_timeout ; une seule transaction.
--
-- DONNÉES SUPPRIMÉES : toute la table app_private.account_email_identity. Elle est dérivée d'auth.users, non modifiée.
-- RETOUR ARRIÈRE : reprendre les sections 1 et 2 de 20261029110000, puis signup_trial_ends_at de 20261103100000.

create temporary table analysis_access_before on commit drop as
select account.id
from auth.users account
where app_private.has_active_analysis_access(account.id);

create or replace function app_private.signup_trial_ends_at(p_user_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path to ''
as $function$
  -- Fermée par défaut : sans utilisateur, sans profil, sans email confirmé ou avec une adresse jetable, null.
  -- Ne dit rien de l'interrupteur : les fonctions d'accès le consultent elles-mêmes.
  select account.email_confirmed_at + interval '7 days'
  from auth.users account
  where p_user_id is not null
    and account.id = p_user_id
    and account.email_confirmed_at is not null
    and exists (
      select 1
      from public.user_profiles profile
      where profile.user_id = p_user_id
    )
    and not app_private.is_disposable_email_domain(account.email);
$function$;

revoke all on function app_private.signup_trial_ends_at(uuid) from public, anon, authenticated;
grant execute on function app_private.signup_trial_ends_at(uuid) to service_role;

comment on function app_private.signup_trial_ends_at(uuid) is
  'Fin de l''essai gratuit de 7 jours de l''offre Analyse : confirmation de l''adresse email + 7 jours, si le compte a un profil et une adresse non jetable ; null sinon. Seule définition de la durée. Ne limite pas l''essai à un compte par personne.';
comment on function public.get_launch_offer_account_eligibility(uuid) is
  'Lecture serveur seule (service_role) de app_private.launch_offer_account_eligible : l''essai gratuit de 7 jours du compte court-il encore ? Ne dit rien de l''interrupteur.';

do $do$
begin
  if exists (
    select 1
    from auth.users account
    where app_private.has_active_analysis_access(account.id)
      and not exists (select 1 from analysis_access_before before_row where before_row.id = account.id)
  ) then
    raise exception 'Removing the account email identity would give an Analyse access to an account.';
  end if;
end
$do$;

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
