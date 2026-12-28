begin;

set local lock_timeout = '5s';

-- Retrait et rétablissement d'une source : catalogue_quarantined suit la règle commune.
--
-- RÈGLE. app_private.reproject_source_withdrawal(text) ne possède qu'un marqueur, « source_withdrawn ». Elle le pose ou le
-- retire, puis demande à app_private.catalogue_quarantine_from_payload(raw_payload), comme les déclencheurs de projection
-- (20261028110200), si la vente est masquée : les déclencheurs sont suspendus pendant son écriture. Signature, droits et
-- search_path sont ceux de 20261119100000.
--
-- CHOIX DES VENTES. Sont relues les ventes masquées, celles dont la source principale est la source demandée et celles dont
-- la source principale est déjà retirée : une vente annoncée par deux sources est masquée au retrait de la seconde, dans un
-- ordre comme dans l'autre, et redevient visible au rétablissement de l'une des deux, sauf autre marqueur.
--
-- RECALCUL. Les lignes dont la colonne s'écarte de la règle sont corrigées une fois, par
-- app_private.repair_catalogue_quarantine_drift(), dans les deux sens : une vente peut quitter le catalogue public ou y
-- revenir. Aucune vente n'est supprimée, aucun marqueur ne change ; ni journal, ni relecture, ni email.
--
-- ORDRE : à appliquer hors collecte.
--
-- VERROU : SHARE ROW EXCLUSIVE sur auction_sales pendant la lecture de raw_payload. Les lectures du site continuent, les
-- écritures attendent. Le recalcul dure au plus 12 s, dont 5 s pour obtenir le verrou : des écrivains de la collecte
-- renoncent après 15 s d'attente. Au-delà, il est abandonné sans effet et la migration s'applique quand même.
--
-- JOURNAL : un recalcul abandonné s'annonce par l'avertissement « Recalcul de catalogue_quarantined non fait : à relancer
-- hors collecte. » ; sans cette ligne, il a été fait. S'il est abandonné, lancer hors collecte
--   select app_private.repair_catalogue_quarantine_drift();
-- depuis une session privée : cette fonction affiche des nombres, qui n'ont pas leur place dans un journal public.
--
-- RETOUR ARRIÈRE : aucun à prévoir ; une nouvelle migration remplace la fonction s'il le faut.

create or replace function app_private.reproject_source_withdrawal(p_source text)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_withdrawn text[] := app_private.catalogue_withdrawn_sources();
  v_suspended name[];
  v_rows integer;
begin
  perform pg_catalog.set_config('lock_timeout', '5s', true);
  v_suspended := app_private.suspend_ordinary_sale_triggers();

  with plan as (
    select
      sale.id,
      coalesce(sale.raw_payload, '{}'::jsonb) as payload,
      case
        when coalesce(sale.raw_payload ->> 'publication_quarantine', '')
             not in ('', 'source_withdrawn')
          then sale.raw_payload ->> 'publication_quarantine'
        when app_private.sale_is_fully_withdrawn(sale.source_name, sale.observations, v_withdrawn)
          then 'source_withdrawn'
        else ''
      end as next_marker,
      coalesce(sale.raw_payload ->> 'publication_quarantine', '') as marker
    from public.auction_sales sale
    where sale.catalogue_quarantined
       or pg_catalog.lower(pg_catalog.btrim(sale.source_name)) = any (v_withdrawn || pg_catalog.lower(p_source))
  ), projection as (
    select
      plan.id,
      case
        when plan.next_marker = '' then plan.payload - 'publication_quarantine'
        else plan.payload || jsonb_build_object('publication_quarantine', plan.next_marker)
      end as raw_payload
    from plan
    where plan.next_marker is distinct from plan.marker
  )
  update public.auction_sales sale
  set raw_payload = projection.raw_payload,
      catalogue_quarantined = app_private.catalogue_quarantine_from_payload(projection.raw_payload)
  from projection
  where sale.id = projection.id;
  get diagnostics v_rows = row_count;

  perform app_private.resume_ordinary_sale_triggers(v_suspended);
  return v_rows;
end;
$function$;

revoke all on function app_private.reproject_source_withdrawal(text)
  from public, anon, authenticated;
grant execute on function app_private.reproject_source_withdrawal(text) to service_role;

-- Le journal d'application est public : le compte rendu du recalcul, qui donne des nombres, n'y est pas envoyé.
set local client_min_messages = 'warning';
set local statement_timeout = '12s';

do $repair$
begin
  perform app_private.repair_catalogue_quarantine_drift();
exception
  when lock_not_available or query_canceled then
    raise warning 'Recalcul de catalogue_quarantined non fait : à relancer hors collecte.';
end;
$repair$;

commit;
