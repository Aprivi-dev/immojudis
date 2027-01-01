begin;

set local lock_timeout = '5s';

-- Pilote : les ventes débloquées, puis les ventes suivies, passent avant les autres dans l'ordre des demandes.
-- L'ordre est le seul effet : ni compte ni nombre de comptes n'est rendu (20270105002200).
-- Sûre à rejouer. Retour arrière : même instruction avec false, sans redéploiement.
update public.information_agent_autopilot_settings
set prioritise_buyer_sales = true
where singleton and not prioritise_buyer_sales;

commit;
