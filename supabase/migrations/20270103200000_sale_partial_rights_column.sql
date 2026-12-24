begin;

set local lock_timeout = '2s';

-- Droits partiels dans la recherche, 1/2 : la colonne et sa tenue à jour.
--
-- Une vente qui porte sur un droit partiel (nue-propriété, usufruit, quote-part) n'a ni rendement ni écart au
-- marché : ces chiffres supposent une pleine propriété. La recherche ne pouvait pas le savoir, le pipeline ne le
-- pose que dans raw_payload.property_rights.kinds, qu'elle ne lit jamais (volumineux).
--   * 20270103200000 (ce fichier) : la colonne, la règle et le déclencheur ;
--   * 20270103200100 : les vues du catalogue et la recherche publique la servent, sous le nom partial_rights.
-- Le déclencheur remplit la colonne à l'ajout d'une vente, puis quand raw_payload CHANGE : une réécriture identique
-- ne la recalcule pas. Les ventes déjà en base se remplissent donc à la main, après ces deux migrations :
-- supabase/repairs/20270103200200_fill_sale_partial_rights.sql (une migration n'écrit pas de lignes). Tout
-- s'applique hors collecte.
--
-- Un booléen suffit : la recherche tait les mêmes chiffres pour les trois droits et ne les nomme pas. Rien
-- d'autre ne sort de raw_payload.property_rights, surtout pas l'extrait de l'annonce (evidence). Faux veut dire
-- « aucune mention lue », jamais « pleine propriété ».
--
-- Le préfixe catalogue_ compte : public.log_auction_sale_change ne journalise pas ces colonnes.
--
-- Verrou : ACCESS EXCLUSIVE sur auction_sales pendant quelques millisecondes. Une colonne à valeur par défaut
-- constante ne réécrit pas la table, et aucune ligne n'est lue. Tant que ce verrou est ATTENDU (une lecture longue le
-- retient), toutes les lectures suivantes de la table attendent derrière lui : lock_timeout est donc à 2 s, pas 5. Un
-- échec est sans effet, relancer.
--
-- Garde : seul le corps de 20261028110200 (md5 de pg_proc.prosrc) est remplacé, ou celui-ci (migration rejouée).

do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid
     = pg_catalog.to_regprocedure('app_private.sync_auction_sale_catalogue_projection()');
  if found_md5 is distinct from 'da2750efd734456c05198fd832faa270'
    and found_md5 is distinct from '2714573be68f97c1d4b8420976b619b3' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.sync_auction_sale_catalogue_projection (md5 %s); the partial rights column was not installed.',
        found_md5
      );
  end if;
end;
$guard$;

alter table public.auction_sales
  add column if not exists catalogue_partial_rights boolean not null default false;

comment on column public.auction_sales.catalogue_partial_rights is
  'L''annonce mentionne une nue-propriété, un usufruit ou une quote-part (app_private.partial_rights_from_payload). Tenue à jour par app_private.sync_auction_sale_catalogue_projection. Faux : aucune mention lue.';

-- Les trois codes de services/data-pipeline/src/property_rights.py et de src/lib/partial-rights.ts. Une forme
-- inattendue ou un code inconnu ne compte pas, comme dans get_public_sale_market_gap_band (20270103110000).
create or replace function app_private.partial_rights_from_payload(p_raw jsonb)
returns boolean
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(p_raw -> 'property_rights' -> 'kinds') = 'array'
      and (p_raw -> 'property_rights' -> 'kinds')
        ?| array['bare_ownership', 'usufruct', 'undivided_share'],
    false
  );
$$;

comment on function app_private.partial_rights_from_payload(jsonb) is
  'Vrai si raw_payload.property_rights.kinds contient un des trois codes connus de droit partiel. Source de auction_sales.catalogue_partial_rights.';

revoke all on function app_private.partial_rights_from_payload(jsonb)
  from public, anon, authenticated;
grant execute on function app_private.partial_rights_from_payload(jsonb) to service_role;

-- Déclencheurs zzzz_auction_sales_catalogue_projection_insert et _update (raw_payload modifié), inchangés. Corps
-- de 20261028110200, plus la nouvelle colonne.
create or replace function app_private.sync_auction_sale_catalogue_projection()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  new.catalogue_quarantined :=
    app_private.catalogue_quarantine_from_payload(new.raw_payload);
  new.catalogue_partial_rights :=
    app_private.partial_rights_from_payload(new.raw_payload);
  new.catalogue_thumbnail_url :=
    case
      when new.raw_payload ->> 'raw_image_url' ~* '^https?://'
        and length(new.raw_payload ->> 'raw_image_url') <= 2048
        then new.raw_payload ->> 'raw_image_url'
    end;
  return new;
end;
$function$;

revoke all on function app_private.sync_auction_sale_catalogue_projection()
  from public, anon, authenticated;

commit;
