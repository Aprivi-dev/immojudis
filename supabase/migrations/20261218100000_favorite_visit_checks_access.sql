begin;

set local lock_timeout = '5s';

-- « Ma liste pour la visite », palier 1 : le droit d'écrire les réponses, tenu aussi par la base.
--
-- 20261217100000 accorde à authenticated la mise à jour de user_favorites.visit_checks (et l'insertion sur
-- toute la table, 20260527193000) : un compte connecté pouvait donc écrire ses réponses directement par
-- PostgREST, sans passer par le serveur qui contrôle le droit workspace.visitChecks (src/lib/plans.ts,
-- saveFavoriteDossier dans src/lib/favorite-dossier.ts). Ce déclencheur refuse cette écriture (42501) quand
-- le compte n'a ni l'offre Analyse ni le déblocage de cette vente.
--
-- Il n'agit que si les trois conditions sont réunies :
--   - la requête est celle d'un compte connecté (current_user = 'authenticated') : le client de service
--     (service_role), la purge et la fusion de doublons (fonctions security definer, qui s'exécutent sous
--     leur propriétaire) ne sont pas visés ;
--   - la nouvelle valeur porte au moins une réponse : effacer ('{}') reste permis à tous ;
--   - c'est une insertion, ou une mise à jour qui change la valeur : un ancien abonné modifie son statut, son
--     plafond ou sa surface sans perdre ses réponses ni être refusé.
--
-- Le droit est lu par les fonctions déjà employées par la politique analysis_access_required de
-- saved_property_reports (20261121100000), toutes deux exécutables par authenticated :
--   - public.has_analysis_access() : abonnement Analyse, essai, compte premium ou administrateur
--     (app_private.current_user_has_premium_access, 20261108130100) ; c'est le plan « analyse » de
--     resolvePlanEntitlements (src/lib/entitlements.server.ts), dont la parité est vérifiée par
--     src/lib/entitlements.server.parity.test.ts ;
--   - app_private.current_user_unlocked_sale(sale_id) : la vente débloquée par le compte (gratuit, achat à
--     l'unité payé ou crédit), depuis moins de 24 mois, encore en ligne (20261122100000) ; c'est la fonction
--     que lit get_sale_unlock_status, donc hasUnlockedSale (src/lib/sale-unlocks.server.ts), la porte
--     « unlock » de doorFor (workspace.visitChecks figure dans SALE_UNLOCK_FEATURES).
-- La fonction est security invoker : ces deux fonctions lisent le compte de la requête (auth.uid()).
--
-- Aucune politique RLS n'est ajoutée : la politique de mise à jour reste celle du propriétaire seul.
--
-- ORDRE DE MISE EN LIGNE : le code d'abord, la migration ensuite. Le code déployé avant elle contrôle déjà le
-- droit avant d'écrire, et traduit un refus 42501 de cette écriture en 403 (même message) : il fonctionne avec
-- et sans le déclencheur. La migration, elle, ne change rien pour le code qui la précède : seul un compte sans
-- droit qui écrit des réponses est refusé, ce que ce code refusait déjà.
--
-- Verrous : create trigger prend un verrou SHARE ROW EXCLUSIVE bref sur user_favorites (lock_timeout : 5 s,
-- sinon rien n'est appliqué). Aucune donnée n'est lue ni modifiée.
--
-- Retour arrière : supabase/maintenance/20261218100000_drop_favorite_visit_checks_access.sql, avant celui de
-- 20261217100000 (ce déclencheur lit la colonne que ce dernier supprime).

create or replace function app_private.enforce_favorite_visit_checks_access()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
    and new.visit_checks <> '{}'::jsonb
    and (tg_op = 'INSERT' or new.visit_checks is distinct from old.visit_checks)
    and not (
      public.has_analysis_access()
      or app_private.current_user_unlocked_sale(new.sale_id)
    )
  then
    raise exception using
      errcode = '42501',
      message = 'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.';
  end if;
  return new;
end;
$$;

revoke all on function app_private.enforce_favorite_visit_checks_access()
  from public, anon, authenticated;

comment on function app_private.enforce_favorite_visit_checks_access() is
  'Avant l''écriture d''un favori par un compte connecté (authenticated) : refuse (42501) des réponses de « Ma liste pour la visite » nouvelles ou modifiées quand le compte n''a ni l''accès Analyse (public.has_analysis_access) ni le déblocage de cette vente (app_private.current_user_unlocked_sale). Effacer (''{}''), modifier les autres colonnes, le client de service et les fonctions security definer (purge, fusion de doublons) ne sont pas visés.';

drop trigger if exists enforce_favorite_visit_checks_access on public.user_favorites;
create trigger enforce_favorite_visit_checks_access
before insert or update on public.user_favorites
for each row execute function app_private.enforce_favorite_visit_checks_access();

commit;
