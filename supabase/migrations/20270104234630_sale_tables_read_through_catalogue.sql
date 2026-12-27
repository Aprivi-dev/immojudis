begin;

set local lock_timeout = '2s';

-- Lecture directe des ventes par un compte connecté : les statuts du catalogue seulement (à venir, inconnu, reporté), les mêmes
-- que ceux de v_auction_sales_app. Les autres lignes sont servies par le site, avec le rôle de service. L'administrateur lit
-- toujours tout. properties et judicial_sales ne sont lues que par la collecte et le site : un compte ne les lit plus.
-- La liste de statuts est comparée sans fonction, avant catalogue_readiness_allows_premium. Aucune ligne ne change.
--
-- ORDRE : aucun ; le code en ligne marche avant et après.
--
-- RETOUR ARRIÈRE : rejouer l'alter policy de 20261029170200, puis
-- grant select on public.properties, public.judicial_sales to authenticated;

alter policy auction_sales_authenticated_read on public.auction_sales
using (
  (select public.is_admin())
  or (
    (select public.has_analysis_access())
    and status = any (array['upcoming', 'unknown', 'postponed'])
    and public.catalogue_readiness_allows_premium(
      premium_readiness_status,
      premium_readiness_override,
      premium_readiness_override_expires_at
    )
    and not catalogue_quarantined
  )
);

revoke all on table public.properties, public.judicial_sales from public, anon, authenticated;

commit;
