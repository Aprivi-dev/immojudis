-- Photos copiées des ventes sorties du catalogue parce que leur date est passée.
--
-- Depuis 20270104125000 et 20270104130000, une vente reportée ou à la date incertaine reste en base 30 à 180 jours après sa
-- date, masquée. Ses photos copiées restaient tout ce temps dans le bucket public `sale-photos`, ouvertes à qui en connaît
-- l'adresse. La tâche /api/cron/sale-retention les retire désormais à son passage suivant : la ligne est supprimée, le
-- déclencheur existant met ses fichiers dans sale_retention_storage_queue, et le même passage vide cette file.
--
-- QUELLES VENTES. Celles que la règle de date du catalogue ne montre plus (app_private.sale_catalogue_projection_is_live),
-- reportées ou à la date passée, quel que soit leur statut. Une vente masquée pour une autre raison avant sa date
-- (quarantaine, absence de la source, annulation, fiche de l'État non revue) garde ses photos : elle peut revenir au passage
-- suivant, et ses photos seraient supprimées puis recopiées en boucle. Elles partent quand sa date passe.
--
-- RETOUR AU CATALOGUE. Le pipeline recopie une photo principale sans ligne, et relit une pièce sans ligne d'examen : l'examen
-- `done` des pièces dont les photos sont parties est donc supprimé aussi. Aucun modèle payant n'est appelé. Exception : une
-- vente dont une pièce ou une photo de pièce a été retirée (`withdrawn`) garde tous ses examens. Une autre pièce peut contenir la photo
-- retirée, et rien d'autre ne l'empêcherait de revenir. Ses photos de pièces ne reviennent donc pas.
--
-- Seules les copies `stored` sont touchées : une ligne `withdrawn` garde son traitement (docs/runbooks/retrait-photos.md).
--
-- Verrous : création d'une fonction, aucune ligne écrite.
--
-- RETOUR ARRIÈRE : retirer d'abord l'appel de src/lib/sale-retention.ts, puis
--   drop function public.retire_photos_of_past_sales(integer);
--   drop function app_private.sales_past_their_catalogue_date();
begin;

set local lock_timeout = '5s';

create or replace function app_private.sales_past_their_catalogue_date()
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select sale.id
    from public.auction_sales sale
   where (sale.sale_date <= pg_catalog.now() or sale.status = 'postponed')
     and not app_private.sale_catalogue_projection_is_live(
       sale.catalogue_expiry_materialized, sale.catalogue_expiry_deadline, sale.sale_date,
       sale.catalogue_expiry_fallback, sale.catalogue_state_observed_at, sale.catalogue_state_end_estimate
     );
$$;

revoke all on function app_private.sales_past_their_catalogue_date() from public, anon, authenticated;
grant execute on function app_private.sales_past_their_catalogue_date() to service_role;

comment on function app_private.sales_past_their_catalogue_date() is
  'Ventes que la règle de date du catalogue ne montre plus : date passée, ou vente reportée.';

create or replace function public.retire_photos_of_past_sales(p_max_files integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_room integer;
  v_main integer;
  v_documents integer;
begin
  if p_max_files is null or p_max_files < 1 or p_max_files > 1000 then
    raise exception using errcode = '22023', message = 'p_max_files must be between 1 and 1000.';
  end if;

  -- Deux fichiers au plus par photo. La file ne dépasse jamais ce qu'un passage supprime : les autres suppressions
  -- (retraits demandés, pièces des dossiers) n'attendent pas derrière un arriéré de photos.
  select greatest(p_max_files - count(*), 0) / 2 into v_room from public.sale_retention_storage_queue;

  delete from public.sale_photos
   where id in (
     select photo.id
       from public.sale_photos photo
       join app_private.sales_past_their_catalogue_date() past(id) on past.id = photo.sale_id
      where photo.status = 'stored'
      order by photo.id
      limit v_room
   );
  get diagnostics v_main = row_count;

  delete from public.sale_document_photos
   where id in (
     select photo.id
       from public.sale_document_photos photo
       join app_private.sales_past_their_catalogue_date() past(id) on past.id = photo.sale_id
      where photo.status = 'stored'
      order by photo.sale_id, photo.id
      limit v_room - v_main
   );
  get diagnostics v_documents = row_count;

  -- Lu sur l'état des tables, pas sur les lignes supprimées ci-dessus : le pipeline écrit l'examen après les photos, et un
  -- passage peut tomber entre les deux.
  delete from public.sale_document_photo_scans scan
   using app_private.sales_past_their_catalogue_date() past(id)
   where scan.sale_id = past.id
     and scan.status = 'done'
     and scan.photos_stored > 0
     and not exists (
       select 1 from public.sale_document_photos photo
        where photo.sale_id = scan.sale_id and photo.document_url = scan.document_url and photo.status = 'stored'
     )
     and not exists (
       select 1 from public.sale_document_photo_scans withdrawn
        where withdrawn.sale_id = scan.sale_id and withdrawn.status = 'withdrawn'
     )
     and not exists (
       select 1 from public.sale_document_photos withdrawn
        where withdrawn.sale_id = scan.sale_id and withdrawn.status = 'withdrawn'
     );

  return v_main + v_documents;
end;
$$;

revoke all on function public.retire_photos_of_past_sales(integer) from public, anon, authenticated;
grant execute on function public.retire_photos_of_past_sales(integer) to service_role;

comment on function public.retire_photos_of_past_sales(integer) is
  'Supprime les photos copiées des ventes sorties du catalogue parce que leur date est passée ou reportée ; leurs fichiers entrent dans sale_retention_storage_queue, sans la porter au-delà de p_max_files. Rend le nombre de photos. Appelée par /api/cron/sale-retention.';

notify pgrst, 'reload schema';

commit;
