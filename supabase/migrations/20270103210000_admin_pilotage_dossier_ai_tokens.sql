begin;

set local lock_timeout = '5s';

-- 20270103210000 : lecture, pour la page admin « Pilotage », des jetons des lectures par IA de la fiche déjà cumulés
-- dans public.dossier_ai_token_usage_daily (migration 20270103150000). Lecture seule : ni table, ni écriture, ni
-- montant en euros, ni plafond.
--
-- public.admin_pilotage_dossier_ai_tokens(p_now) : une ligne par jour civil de Paris, opération et modèle, sur les
-- 30 derniers jours complets, hors le jour de p_now, comme public.admin_pilotage_dossier_ai_requests. Le nombre
-- d'appels (calls) n'est pas rendu : la carte des demandes masque ses petits nombres, il les redonnerait.
--
-- ORDRE DE DÉPLOIEMENT : migration additive. Code d'abord possible : sans la fonction, la carte des jetons affiche
-- « non mesuré » et le reste du pilotage ne change pas.
-- Verrous : création d'une fonction, aucune table touchée.
-- Retour arrière : drop function public.admin_pilotage_dossier_ai_tokens(timestamptz);

create or replace function public.admin_pilotage_dossier_ai_tokens(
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
  )
  select pg_catalog.jsonb_build_object(
    'last_30_days',
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'day', tally.day,
          'operation', tally.operation,
          'model', tally.model,
          'input_tokens', tally.input_tokens,
          'output_tokens', tally.output_tokens,
          'cache_read_tokens', tally.cache_read_tokens,
          'cache_write_tokens', tally.cache_write_tokens
        )
        order by tally.day desc, tally.operation, tally.model
      ),
      '[]'::jsonb
    )
  )
  from public.dossier_ai_token_usage_daily tally, today
  where tally.day >= today.day - 30
    and tally.day < today.day;
$function$;

revoke all on function public.admin_pilotage_dossier_ai_tokens(timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_pilotage_dossier_ai_tokens(timestamptz) to service_role;

comment on function public.admin_pilotage_dossier_ai_tokens(timestamptz) is
  'Jetons des lectures par IA de la fiche pour la page Pilotage (service_role seul) : une ligne par jour civil de Paris, opération et modèle, sur les 30 derniers jours complets (hors aujourd''hui). Sans le nombre d''appels.';

notify pgrst, 'reload schema';

commit;
