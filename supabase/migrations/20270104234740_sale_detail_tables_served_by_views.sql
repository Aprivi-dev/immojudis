begin;

set local lock_timeout = '2s';

-- Pièces, risques, caractéristiques, surfaces et critères du score d'une vente : ces lignes sont servies par les vues du catalogue
-- (security_invoker = false), par le site et l'administration avec le rôle de service. Aucun client ne lit ces tables avec la
-- session d'un compte. Aucune ligne ne change ; les politiques restent, sans effet tant que le droit de lecture n'est pas rendu.
--
-- ORDRE : aucun ; le code en ligne marche avant et après.
--
-- RETOUR ARRIÈRE : grant select, to authenticated, sur les huit tables ci-dessous.

revoke all on table
  public.auction_documents,
  public.auction_risks,
  public.auction_risk_occurrences,
  public.auction_features,
  public.auction_surfaces,
  public.auction_score_factors,
  public.auction_surface_measurements,
  public.auction_surface_derivations
from public, anon, authenticated;

commit;
