begin;

set local lock_timeout = '2s';

-- Classe énergie d'une vente pour sa fiche, quand l'annonce n'en donne pas : la classe extraite d'une pièce par le pipeline,
-- et le DPE de la base publique de l'ADEME (20270105002100). Mêmes comptes que le reste du bloc « État et énergie » et que
-- public.get_sale_accepted_reply_facts : offre Analyse, ou vente débloquée ; jamais un visiteur.
-- Rendus : ce que la fiche affiche. Ni numéro du diagnostic, ni confiance, ni étage. Aucune ligne quand il n'y a rien.
--
-- Verrous : création de deux fonctions. ORDRE : avant le code de la fiche. RETOUR ARRIÈRE : remettre le code précédent, puis
--   drop function if exists public.get_sale_dpe(uuid); drop function if exists app_private.get_sale_dpe(uuid);

create or replace function app_private.get_sale_dpe(p_sale_id uuid)
returns table (
  pieces_dpe_class text, dpe_class text, established_at date, surface_m2 numeric, address_number text,
  dataset_updated_on date
)
language sql
stable
security definer
set search_path = ''
as $function$
  select pieces.dpe_class, dpe.dpe_class, dpe.established_at, dpe.surface_m2, dpe.address_number, dpe.dataset_updated_on
  from public.auction_sales sale
  cross join lateral (
    select pg_catalog.upper(pg_catalog.btrim(sale.raw_payload -> 'pdf_energy_diagnostics' ->> 'dpe_class')) as dpe_class
  ) pieces
  left join public.auction_sale_dpe_matches dpe on dpe.sale_id = sale.id
  where sale.id = p_sale_id
    and (dpe.sale_id is not null or pieces.dpe_class in ('A', 'B', 'C', 'D', 'E', 'F', 'G'))
    and app_private.auction_sale_is_publicly_visible(p_sale_id)
    and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(p_sale_id));
$function$;

comment on function app_private.get_sale_dpe(uuid) is
  'Classe énergie extraite d''une pièce et DPE de l''ADEME rapproché de la vente, pour un compte qui en reçoit les données complètes (offre Analyse, vente débloquée).';

revoke all on function app_private.get_sale_dpe(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_dpe(uuid) to authenticated, service_role;

create or replace function public.get_sale_dpe(p_sale_id uuid)
returns table (
  pieces_dpe_class text, dpe_class text, established_at date, surface_m2 numeric, address_number text,
  dataset_updated_on date
)
language sql
stable
set search_path = ''
as $function$
  select dpe.pieces_dpe_class, dpe.dpe_class, dpe.established_at, dpe.surface_m2, dpe.address_number, dpe.dataset_updated_on
  from app_private.get_sale_dpe(p_sale_id) dpe;
$function$;

revoke all on function public.get_sale_dpe(uuid) from public, anon, authenticated;
grant execute on function public.get_sale_dpe(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
