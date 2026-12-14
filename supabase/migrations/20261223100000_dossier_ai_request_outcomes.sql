-- Mesure sans identifiant de l'usage des lectures par IA de la fiche (audit n° 68, palier P3, validé par le
-- propriétaire ; conditions P3 1 à 14 de l'avis juridique-rgpd du 13/12/2026).
--
-- POURQUOI. « Interroger le dossier » (POST /api/sales/[id]/dossier-question) et « Ce que l'annonce ne dit
-- pas » (GET /api/sales/[id]/listing-gaps) n'avaient que la trace des pannes du modèle
-- (public.dossier_ai_call_outcomes, 7 jours, pour l'alerte). Rien ne comptait les demandes servies, servies
-- depuis le résultat gardé, retenues par nos contrôles ou refusées avant l'appel. Une table à part plutôt que
-- dossier_ai_call_outcomes : l'alerte y compte comme panne toute issue autre que « succeeded ».
--
-- 1. public.dossier_ai_request_outcomes : des compteurs, une ligne par jour civil de Paris, opération et issue.
--    Colonnes exactes : day, operation, outcome, count. Ni compte, ni adresse, ni vente, ni question, ni réponse,
--    ni type d'accès, ni heure, ni numéro croissant dans les colonnes. Le jour seul, et non l'instant, pour que
--    la table ne se recoupe pas avec public.account_product_events (compte, vente, heure). Limite connue : le
--    xmin de la dernière écriture d'une ligne reste lisible par le propriétaire de la base. Écrite par le site
--    (src/lib/dossier-ai-request-outcomes.server.ts) une fois la réponse envoyée, jamais pour un compte
--    administrateur.
--    Clé primaire (day, operation, outcome), cible de « on conflict » : une ligne par jour et par issue, jamais
--    une par demande.
-- 2. public.record_dossier_ai_request_outcome(operation, outcome) : seule écriture, service_role seul. Le jour
--    est calculé ici, (statement_timestamp() at time zone 'Europe/Paris')::date : la fonction ne prend aucune
--    date, le site ne peut pas en envoyer. insert … on conflict do update set count = count + 1.
--    Le service_role n'a aucun droit direct sur la table : il ne peut ni écrire une autre date, ni lire les
--    lignes autrement que par les deux fonctions de lecture et de purge.
-- 3. public.purge_dossier_ai_request_outcomes(p_now) : jours de plus de 90 jours, appelée par la tâche
--    data-retention (src/lib/data-retention-job.ts, hebdomadaire) : une ligne vit donc au plus 97 jours.
-- 4. public.admin_pilotage_dossier_ai_requests(p_now) : page admin « Pilotage », service_role seul. Sommes des
--    30 derniers jours civils complets de Paris, hors le jour de p_now (un rechargement de la carte ne date pas
--    une demande du jour à la minute), par opération et issue : [{ operation, outcome, count }], les
--    combinaisons sans demande absentes. Une seule fenêtre, comme la carte des paiements (20261221100000) : une
--    fenêtre de 7 jours incluse dans celle de 30 jours redonnerait par différence des valeurs masquées. Nombres
--    exacts : le site masque côté serveur toute valeur de 0 à 4, et celles qui la redonneraient par différence
--    (src/lib/admin-dossier-ai-pilotage.ts).
--
-- ORDRE DE DÉPLOIEMENT : migration additive. Code d'abord possible : tant qu'elle n'est pas appliquée,
-- l'écriture échoue (ligne « request_outcome_write_failed » au journal, la réponse au compte ne change pas), la
-- carte du pilotage répond « non mesuré » et la purge de la tâche data-retention échoue si elle passe, comme
-- les autres purges.
--
-- Verrous : création d'une table vide et de fonctions. Aucune table existante n'est touchée.
--
-- Retour arrière : drop function public.admin_pilotage_dossier_ai_requests(timestamptz);
--   drop function public.purge_dossier_ai_request_outcomes(timestamptz);
--   drop function public.record_dossier_ai_request_outcome(text, text);
--   drop table public.dossier_ai_request_outcomes;
begin;

set local lock_timeout = '5s';

-- 1. Compteurs ------------------------------------------------------------------------------------------------------
create table if not exists public.dossier_ai_request_outcomes (
  day date not null,
  operation text not null
    constraint dossier_ai_request_outcomes_operation_check
    check (operation in ('dossier_question', 'listing_gaps')),
  -- Liste fermée : la réunion des listes par opération de DOSSIER_AI_REQUEST_OUTCOMES
  -- (src/lib/dossier-ai-request-outcomes.server.ts). Les deux vont ensemble.
  outcome text not null
    constraint dossier_ai_request_outcomes_outcome_check
    check (
      outcome in (
        'served',
        'served_cached',
        'withheld',
        'pending',
        'excluded',
        'no_documents',
        'invalid_question',
        'no_access',
        'quota_reached',
        'not_configured',
        'failed'
      )
    ),
  count integer not null constraint dossier_ai_request_outcomes_count_check check (count > 0),
  constraint dossier_ai_request_outcomes_pkey primary key (day, operation, outcome)
);

comment on table public.dossier_ai_request_outcomes is
  'Décompte quotidien des demandes aux lectures par IA de la fiche : jour civil de Paris, opération, issue, nombre. Ni compte, ni vente, ni texte, ni heure dans les colonnes. Écrite par public.record_dossier_ai_request_outcome, lue par public.admin_pilotage_dossier_ai_requests, purgée après 90 jours par public.purge_dossier_ai_request_outcomes. Aucun droit direct pour un rôle de l''API.';
comment on column public.dossier_ai_request_outcomes.day is
  'Jour civil de Paris de la demande, calculé en base (statement_timestamp()) : jamais envoyé par le site.';

alter table public.dossier_ai_request_outcomes enable row level security;

-- Aucune politique, aucun droit pour les rôles de l'API : tout passe par les fonctions ci-dessous.
revoke all on table public.dossier_ai_request_outcomes
  from public, anon, authenticated, service_role;

-- 2. Écriture -------------------------------------------------------------------------------------------------------
create or replace function public.record_dossier_ai_request_outcome(
  p_operation text,
  p_outcome text
)
returns void
language sql
volatile
security definer
set search_path = ''
as $function$
  insert into public.dossier_ai_request_outcomes as tally (day, operation, outcome, count)
  values ((pg_catalog.statement_timestamp() at time zone 'Europe/Paris')::date, p_operation, p_outcome, 1)
  on conflict (day, operation, outcome)
  do update set count = tally.count + 1;
$function$;

revoke all on function public.record_dossier_ai_request_outcome(text, text)
  from public, anon, authenticated;
grant execute on function public.record_dossier_ai_request_outcome(text, text) to service_role;

comment on function public.record_dossier_ai_request_outcome(text, text) is
  'Compte une demande aux lectures par IA de la fiche pour le jour civil de Paris en cours (calculé ici, aucune date en paramètre). Appelée par le site une fois la réponse envoyée ; réservée au service_role.';

-- 3. Purge ----------------------------------------------------------------------------------------------------------
create or replace function public.purge_dossier_ai_request_outcomes(
  p_now timestamptz default statement_timestamp()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Conservation : trois fenêtres de 30 jours du pilotage.
  retention_days constant integer := 90;
  deleted_count integer;
begin
  delete from public.dossier_ai_request_outcomes tally
  where tally.day
    < (coalesce(p_now, pg_catalog.statement_timestamp()) at time zone 'Europe/Paris')::date - retention_days;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$function$;

revoke all on function public.purge_dossier_ai_request_outcomes(timestamptz)
  from public, anon, authenticated;
grant execute on function public.purge_dossier_ai_request_outcomes(timestamptz) to service_role;

comment on function public.purge_dossier_ai_request_outcomes(timestamptz) is
  'Supprime les décomptes des demandes aux lectures par IA de plus de 90 jours (jour civil de Paris). Appelée par la tâche data-retention ; réservée au service_role.';

-- 4. Lecture du pilotage --------------------------------------------------------------------------------------------
create or replace function public.admin_pilotage_dossier_ai_requests(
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
    select tally.operation, tally.outcome, pg_catalog.sum(tally.count)::bigint as count
    from public.dossier_ai_request_outcomes tally, today
    where tally.day >= today.day - 30
      and tally.day < today.day
    group by tally.operation, tally.outcome
  )
  select pg_catalog.jsonb_build_object(
    'last_30_days',
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'operation', sums.operation,
            'outcome', sums.outcome,
            'count', sums.count
          )
          order by sums.operation, sums.outcome
        )
        from sums
      ),
      '[]'::jsonb
    )
  );
$function$;

revoke all on function public.admin_pilotage_dossier_ai_requests(timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_pilotage_dossier_ai_requests(timestamptz) to service_role;

comment on function public.admin_pilotage_dossier_ai_requests(timestamptz) is
  'Demandes aux lectures par IA de la fiche pour la page Pilotage (service_role seul) : sommes des 30 derniers jours civils complets de Paris (hors aujourd''hui) par opération et issue. Des nombres seulement.';

notify pgrst, 'reload schema';

commit;
