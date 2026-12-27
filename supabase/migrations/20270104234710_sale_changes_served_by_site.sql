begin;

set local lock_timeout = '2s';

-- Changements et instantanés des ventes suivies : ces lignes sont servies par le site (/api/sale-change-events), qui les lit et
-- les écrit avec le rôle de service. Un compte connecté ne lit plus les deux tables directement, et n'écrit plus read_at ni
-- dismissed_at. Aucune ligne ne change ; les politiques restent, sans effet tant que le droit de lecture n'est pas rendu.
--
-- ORDRE : le code qui lit avec le rôle de service marche avant et après cette migration. Le code d'avant, lui, reçoit un refus :
-- « Changements récents » dit que les changements ne se chargent pas, jusqu'à la mise en ligne du nouveau code. Rien n'est perdu.
--
-- RETOUR ARRIÈRE : grant select on public.user_sale_watch_snapshots, public.user_sale_change_events to authenticated;
-- grant update (read_at, dismissed_at) on public.user_sale_change_events to authenticated;

revoke all on table public.user_sale_watch_snapshots, public.user_sale_change_events from public, anon, authenticated;

commit;
