begin;

set local lock_timeout = '5s';

-- 20270105001902 : les empreintes de carte de l'ancien essai gratuit disparaissent.
--
-- RÈGLE. public.claim_trial_card et app_private.trial_card_fingerprints (20261009187000) limitaient l'essai d'un
-- abonnement à une fois par carte bancaire. L'abonnement se souscrit sans essai : plus rien ne les lit.
-- Accès, abonnements, paiements et prolongations accordées par un administrateur : inchangés.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Sans effet pour le code en ligne avant elle : il n'appelle
-- claim_trial_card que pour un abonnement Stripe en période d'essai (« trialing »), après avoir enregistré l'abonnement et
-- l'accès ; l'erreur d'une fonction absente y est interceptée et seulement journalisée.
-- VERROU : exclusif et bref sur auth.users (clé étrangère de la table), borné par lock_timeout.
-- DONNÉES SUPPRIMÉES : toute la table. RETOUR ARRIÈRE : reprendre 20261009187000 ; la table repart vide, ses lignes ne se
-- recalculent pas.

drop function public.claim_trial_card(uuid, text);
drop table app_private.trial_card_fingerprints;

-- Le corps des fonctions n'est pas suivi par les dépendances : une lecture oubliée se voit ici.
do $do$
begin
  if exists (
    select 1 from pg_catalog.pg_proc function_row
    where function_row.prosrc ~ 'claim_trial_card|trial_card_fingerprints'
  ) then
    raise exception 'The trial card fingerprints are still read.';
  end if;
end
$do$;

notify pgrst, 'reload schema';

commit;
