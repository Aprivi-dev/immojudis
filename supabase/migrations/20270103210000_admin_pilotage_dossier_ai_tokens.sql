begin;

set local lock_timeout = '5s';

-- 20270103210000 : lecture, pour la page admin « Pilotage », des jetons des lectures par IA de la fiche déjà cumulés
-- dans public.dossier_ai_token_usage_daily (migration 20270103150000). Lecture seule : ni table, ni écriture, ni
-- montant en euros, ni plafond.
--
-- public.admin_pilotage_dossier_ai_tokens(p_mask_below, p_now) : un seul cumul par opération et modèle sur les 30
-- derniers jours civils complets de Paris, hors le jour de p_now, comme public.admin_pilotage_dossier_ai_requests.
--
-- Petits nombres : les jetons redonnent le nombre d'appels (l'entrée hors cache est presque constante d'un appel à
-- l'autre), que la carte des demandes masque. Donc :
--   - ni détail par jour, ni nombre d'appels, ni total ;
--   - une ligne de moins de p_mask_below appels vaut « masked » : true, sans aucun jeton.
-- Le seuil vient du site (PILOTAGE_MASK_BELOW, src/lib/pilotage-masking.ts), seule source ; vide, il masque tout.
--
-- ORDRE DE DÉPLOIEMENT : migration additive. Code d'abord possible : sans la fonction, la carte des jetons affiche
-- « non mesuré » et le reste du pilotage ne change pas.
-- Verrous : création d'une fonction, aucune table touchée.
-- Retour arrière : drop function public.admin_pilotage_dossier_ai_tokens(integer, timestamptz);

create or replace function public.admin_pilotage_dossier_ai_tokens(
  p_mask_below integer,
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with today as (
    select (coalesce(p_now, pg_catalog.statement_timestamp()) at time zone 'Europe/Paris')::date as day
  ),
  sums as (
    select
      tally.operation,
      tally.model,
      coalesce(pg_catalog.sum(tally.calls) < p_mask_below, true) as masked,
      pg_catalog.sum(tally.input_tokens)::bigint as input_tokens,
      pg_catalog.sum(tally.output_tokens)::bigint as output_tokens,
      pg_catalog.sum(tally.cache_read_tokens)::bigint as cache_read_tokens,
      pg_catalog.sum(tally.cache_write_tokens)::bigint as cache_write_tokens
    from public.dossier_ai_token_usage_daily tally, today
    where tally.day >= today.day - 30
      and tally.day < today.day
    group by tally.operation, tally.model
  )
  select pg_catalog.jsonb_build_object(
    'last_30_days',
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'operation', sums.operation,
          'model', sums.model,
          'masked', sums.masked
        )
        || case
          when sums.masked then '{}'::jsonb
          else pg_catalog.jsonb_build_object(
            'input_tokens', sums.input_tokens,
            'output_tokens', sums.output_tokens,
            'cache_read_tokens', sums.cache_read_tokens,
            'cache_write_tokens', sums.cache_write_tokens
          )
        end
        order by sums.operation, sums.model
      ),
      '[]'::jsonb
    )
  )
  from sums;
$function$;

revoke all on function public.admin_pilotage_dossier_ai_tokens(integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_pilotage_dossier_ai_tokens(integer, timestamptz) to service_role;

comment on function public.admin_pilotage_dossier_ai_tokens(integer, timestamptz) is
  'Jetons des lectures par IA de la fiche pour la page Pilotage (service_role seul) : un cumul par opération et modèle sur les 30 derniers jours complets de Paris (hors aujourd''hui). Une ligne de moins de p_mask_below appels est masquée, sans aucun jeton ; un seuil vide masque tout. Ni détail par jour, ni nombre d''appels, ni total.';

notify pgrst, 'reload schema';

commit;
