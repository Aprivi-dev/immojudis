begin;

set local lock_timeout = '5s';

-- Ventes masquées sans aucune date exploitable, que plus aucune source n'affiche depuis 30 jours : la liste, sans rien supprimer.
--
-- POURQUOI. Une vente sans date (ou dont une date ou un créneau est illisible) n'a pas d'échéance : une fois masquée, elle
-- resterait en base sans limite, photos comprises. Règle décidée : supprimée 30 jours après la dernière fois où sa source
-- l'affichait.
--
-- CETTE MIGRATION N'A AUCUN EFFET : elle crée la fonction que le comptage lit
-- (supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql). La purge ne la lit pas :
-- la suppression viendra d'une migration à part, une fois le comptage approuvé.
--
-- LA PREUVE D'ABSENCE est celle du retrait des ventes disparues (20261028110100) : app_private.auction_sale_source_presence,
-- dont le compteur ne bouge qu'à un inventaire COMPLET et réussi de la source. Il faut deux inventaires complets sans la vente,
-- pour CHACUNE de ses sources. Une panne de collecte n'avance donc rien.
-- LIMITE : une source qui n'a jamais d'inventaire complet, ou désactivée avant d'avoir perdu la vente, ne prouve aucune
-- absence. Ses ventes sans date restent gardées ; le comptage les donne à part.
--
-- Verrous : création d'une fonction, aucune table touchée.
-- RETOUR ARRIÈRE : drop function app_private.undated_sales_without_deadline(timestamptz).

create or replace function app_private.undated_sales_without_deadline(p_now timestamptz)
returns table (sale_id uuid, last_shown_at timestamptz, due boolean)
language sql stable security invoker set search_path = '' as $$
  select hidden.id, hidden.last_shown_at,
         coalesce(hidden.gone and hidden.last_shown_at <= p_now - app_private.unknown_end_margin(), false)
    from (
      select sale.id,
             presence.gone
               -- Une source de la vente jamais inventoriée ne prouve rien.
               and not exists (
                 select 1
                   from jsonb_array_elements(
                          case when jsonb_typeof(sale.observations) = 'array' then sale.observations else '[]'::jsonb end
                        ) as observed(item)
                  where observed.item->>'source_name' is not null
                    and not exists (
                      select 1 from app_private.auction_sale_source_presence known
                       where known.sale_id = sale.id and known.source_name = observed.item->>'source_name'
                    )
               ) as gone,
             -- Le premier inventaire complet sans la vente, ou une lecture plus récente, même partielle.
             greatest(presence.absent_since, sale.last_seen_at, collected.last_at) as last_shown_at
        from public.auction_sales sale
       cross join lateral (
         select max(source.absent_since) as absent_since,
                coalesce(bool_and(
                  source.state = 'absent' and source.absent_inventories >= 2 and source.absent_since is not null
                ), false) as gone
           from app_private.auction_sale_source_presence source
          where source.sale_id = sale.id
       ) as presence
       cross join lateral (
         select max(item.discovered_at) as last_at
           from app_private.auction_sale_source_presence source
          cross join lateral jsonb_array_elements_text(
            case when jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end
              || jsonb_build_array(sale.source_url)
          ) as page(url)
           join public.auction_collection_items item
             on item.source_name = source.source_name and item.source_url = page.url
          where source.sale_id = sale.id
            and item.discovered_at > p_now - app_private.unknown_end_margin()
       ) as collected
       where sale.retention_deadline_materialized
         and sale.retention_deadline is null
         and sale.catalogue_expiry_materialized
         and sale.catalogue_expiry_deadline is null
         and (sale.sale_date is null or sale.sale_date <= p_now)
         -- Reportée avec une ancienne date : 180 jours après celle-ci (sales_due_for_purge).
         and (sale.sale_date is null or not (
           coalesce(sale.status, '') = 'postponed'
           or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)'
         ))
         and coalesce(app_private.sale_kept_until(sale.status, sale.raw_payload) <= p_now, true)
         and not app_private.auction_sale_is_publicly_visible(sale.id)
    ) as hidden;
$$;
revoke all on function app_private.undated_sales_without_deadline(timestamptz) from public, anon, authenticated;
grant execute on function app_private.undated_sales_without_deadline(timestamptz) to service_role;
comment on function app_private.undated_sales_without_deadline(timestamptz) is
  $$Ventes masquées sans échéance. due : absentes de deux inventaires complets de chacune de leurs sources, et plus vues depuis 30 jours.$$;

commit;
