begin;

set local lock_timeout = '5s';

-- Boîte d'envoi du cache public : elle dit aussi où la vente était listée.
--
-- RÈGLE. Quand une vente quitte le catalogue, app_private.catalogue_invalidations garde, à côté de son identifiant, le
-- tribunal et le département qu'elle avait juste avant, par lesquels ses pages de liste la montraient. Le site n'expire
-- alors que ces pages. listed_on est NULL pour une ligne écrite avant cette migration : lieu inconnu, le site expire
-- toutes les pages de tribunaux et de départements, comme avant. Les conditions du déclencheur ne changent pas
-- (20261028100000).
--
-- ORDRE : avant la tâche src.cache_invalidation, qui lit la colonne ; le site, qui reçoit le nouveau champ, avant elle
-- aussi (sinon il refuse l'appel et les lignes attendent le passage suivant).
-- VERROU : ACCESS EXCLUSIVE sur la seule boîte d'envoi, le temps d'ajouter une colonne sans valeur par défaut.
-- RETOUR ARRIÈRE : reprendre la fonction de 20261028100000, puis supprimer la colonne.

-- Garde de départ : la fonction porte le corps de 20261028100000, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.queue_catalogue_invalidation()');
  if found_md5 is distinct from '8db1b64aef453255379f84b99437625d' and found_md5 is distinct from '0c9719b857f4f073b2d72362fd245011' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.queue_catalogue_invalidation() (md5 %s).', found_md5);
  end if;
end
$guard$;

alter table app_private.catalogue_invalidations
  add column if not exists listed_on jsonb;

comment on column app_private.catalogue_invalidations.listed_on is
  'Où la vente était listée : tribunal (code, null hors vente au tribunal) et department. NULL : inconnu, toutes les pages sont expirées.';

create or replace function app_private.queue_catalogue_invalidation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_was_visible boolean;
  v_is_visible boolean;
begin
  v_was_visible := app_private.auction_sale_columns_are_catalogue_visible(
    old.status, old.catalogue_quarantined, old.catalogue_expiry_materialized,
    old.catalogue_expiry_deadline, old.sale_date, old.catalogue_expiry_fallback,
    old.catalogue_state_observed_at, old.catalogue_state_end_estimate
  );
  if not v_was_visible then
    return null;
  end if;

  if tg_op = 'DELETE' then
    v_is_visible := false;
  else
    v_is_visible := app_private.auction_sale_columns_are_catalogue_visible(
      new.status, new.catalogue_quarantined, new.catalogue_expiry_materialized,
      new.catalogue_expiry_deadline, new.sale_date, new.catalogue_expiry_fallback,
      new.catalogue_state_observed_at, new.catalogue_state_end_estimate
    );
  end if;

  if not v_is_visible then
    insert into app_private.catalogue_invalidations (sale_id, listed_on)
    values (
      old.id,
      pg_catalog.jsonb_build_object(
        'tribunal', case when old.sale_venue_type = 'tribunal' then old.tribunal_code end,
        'department', nullif(pg_catalog.btrim(old.department), '')
      )
    );
  end if;
  return null;
end;
$function$;

revoke all on function app_private.queue_catalogue_invalidation() from public, anon, authenticated;

commit;
