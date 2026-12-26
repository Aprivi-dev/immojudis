begin;

set local lock_timeout = '2s';

-- 20270104234000 : le journal technique des appels aux modèles (public.llm_usage_events : fournisseur, modèle, étape,
-- vente concernée, tailles, jetons estimés, issue, message d'erreur) est effacé 6 mois après l'appel.
--
-- CE QUI LIT CE JOURNAL. Rien ne remonte au-delà de 30 jours : budget horaire (1 heure) et blocage d'une demande
-- identique (30 minutes si son issue est ouverte ou incertaine, 24 heures après un échec de format) dans
-- public.reserve_llm_request, budget du jour (services/data-pipeline/src/pipeline_usage.py), moyenne sur 30 jours
-- (services/data-pipeline/scripts/fact_chunk_trial.py). Une ligne ouverte ou incertaine de plus de 6 mois ne bloque
-- donc plus rien depuis longtemps : l'effacer ne permet pas de repayer un appel.
--
-- public.purge_llm_usage_events est appelée une fois par semaine par la tâche data-retention
-- (src/lib/data-retention-job.ts), comme les autres journaux. Un passage efface 50 000 lignes au plus, les plus
-- anciennes d'abord ; les budgets horaires par défaut autorisent environ 30 000 appels par
-- semaine. L'index llm_usage_events_created_at_idx (20260916143556) sert la recherche.
--
-- Cette migration n'efface aucune ligne.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite (le code sans la fonction ferait échouer la tâche).
-- Verrous : aucun sur la table. Retour arrière, une fois l'ancien code en ligne :
--   drop function public.purge_llm_usage_events(timestamptz);

create or replace function public.purge_llm_usage_events(
  p_now timestamptz default statement_timestamp()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  retention constant interval := interval '6 months';
  batch_size constant integer := 50000;
  deleted_count integer;
begin
  -- Never in the future: a call cannot shorten the retention period.
  p_now := least(coalesce(p_now, pg_catalog.statement_timestamp()), pg_catalog.statement_timestamp());

  delete from public.llm_usage_events event
  where event.id in (
    select expired.id
    from public.llm_usage_events expired
    where expired.created_at < p_now - retention
    order by expired.created_at
    limit batch_size
  );
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$function$;

revoke all on function public.purge_llm_usage_events(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_llm_usage_events(timestamptz) to service_role;

comment on function public.purge_llm_usage_events(timestamptz) is
  'Supprime du journal technique des appels aux modèles les lignes de plus de 6 mois, quelle que soit leur issue, 50 000 au plus par appel, les plus anciennes d''abord. Appelée par la tâche data-retention ; réservée au service_role.';

notify pgrst, 'reload schema';

commit;
