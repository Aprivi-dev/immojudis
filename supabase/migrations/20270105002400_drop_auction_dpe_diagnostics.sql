begin;

set local lock_timeout = '2s';

-- SUPPRESSION DÉFINITIVE de public.auction_dpe_diagnostics, l'ancien rapprochement de la base DPE de l'ADEME. Ses lignes
-- pouvaient concerner un voisin (adresse, position, réponse brute) ; plus aucun code ne la lit ni ne l'écrit depuis
-- public.auction_sale_dpe (20270105002100).
--
-- La suppression emporte les lignes, les index, le déclencheur et la règle d'accès. Sans « cascade » : si un objet en
-- dépendait encore, la migration échouerait sans rien supprimer.
--
-- Verrous : exclusif sur cette table seule (et bref sur auction_sales, pour retirer la clé étrangère).
-- ORDRE : après le déploiement du code qui lit public.auction_sale_dpe_matches. RETOUR ARRIÈRE : aucun pour les lignes ; la
-- structure est dans 20260706154000_auction_dpe_diagnostics.sql.

drop table if exists public.auction_dpe_diagnostics;

notify pgrst, 'reload schema';

commit;
