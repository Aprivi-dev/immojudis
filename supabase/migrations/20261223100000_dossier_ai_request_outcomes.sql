-- Mesure anonyme de l'usage des lectures par IA de la fiche (audit n° 68, palier P3, validé par le
-- propriétaire ; conditions P3 1 à 14 de l'avis juridique-rgpd du 13/12/2026).
--
-- POURQUOI. « Interroger le dossier » (POST /api/sales/[id]/dossier-question) et « Ce que l'annonce ne dit
-- pas » (GET /api/sales/[id]/listing-gaps) n'avaient que la trace des pannes du modèle
-- (public.dossier_ai_call_outcomes, 7 jours, pour l'alerte). Rien ne comptait les demandes servies, servies
-- depuis le résultat gardé, retenues par nos contrôles ou refusées avant l'appel. Une table à part plutôt que
-- dossier_ai_call_outcomes : l'alerte y compte comme panne toute issue autre que « succeeded ».
--
-- 1. public.dossier_ai_request_outcomes : des compteurs, une ligne par jour civil de Paris, opération, issue et
--    type d'accès. Colonnes exactes : day, operation, outcome, access_kind, count. AUCUNE donnée personnelle :
--    ni compte, ni adresse, ni vente, ni question, ni réponse, ni heure, ni numéro croissant. Le jour seul, et
--    non l'instant, pour que la table ne se recoupe pas avec public.account_product_events (compte, vente,
--    heure). Écrite par le site (src/lib/dossier-ai-request-outcomes.server.ts) une fois la réponse envoyée,
--    jamais pour un compte administrateur.
--    access_kind : 'analyse' (l'offre ouvre la lecture des pièces) ou 'unlocked_sale' (vente débloquée) ; nul
--    si et seulement si l'issue est 'invalid_question' ou 'no_access', les deux refus qui précèdent la
--    connaissance du droit (contrainte dossier_ai_request_outcomes_access_kind_check).
--    Clé : unique NULLS NOT DISTINCT sur (day, operation, outcome, access_kind), qui sert aussi de cible à
--    « on conflict ». Pas de clé primaire : PostgreSQL impose NOT NULL à ses colonnes, et access_kind doit
--    pouvoir être nul. Une valeur de remplacement (« none ») aurait permis une clé primaire, au prix d'un faux
--    type d'accès dans les lignes : NULLS NOT DISTINCT garde le nul et rend deux lignes au nul identiques
--    pour la clé (deux demandes « no_access » du même jour incrémentent la même ligne).
-- 2. public.record_dossier_ai_request_outcome(operation, outcome, access_kind) : seule écriture, service_role
--    seul. Le jour est calculé ici, (statement_timestamp() at time zone 'Europe/Paris')::date : la fonction ne
--    prend aucune date, le site ne peut pas en envoyer. insert … on conflict do update set count = count + 1.
--    Le service_role n'a aucun droit direct sur la table : il ne peut ni écrire une autre date, ni lire les
--    lignes autrement que par les deux fonctions de lecture et de purge.
-- 3. public.purge_dossier_ai_request_outcomes(p_now) : jours de plus de 90 jours, appelée par la tâche
--    data-retention (src/lib/data-retention-job.ts, hebdomadaire) : une ligne vit donc au plus 97 jours.
-- 4. public.admin_pilotage_dossier_ai_requests(p_now) : page admin « Pilotage », service_role seul. Sommes des
--    30 derniers jours civils de Paris (le jour de p_now compris) par opération et issue, tous types d'accès
--    confondus : [{ operation, outcome, count }], les combinaisons sans demande absentes. Une seule fenêtre,
--    comme la carte des paiements (20261221100000) : une fenêtre de 7 jours incluse dans celle de 30 jours
--    redonnerait par différence des valeurs masquées. Nombres exacts : le site masque côté serveur toute
--    valeur de 0 à 4, et celles qui la redonneraient par différence (src/lib/admin-dossier-ai-pilotage.ts).
--
-- Un accès par l'offre et un accès par vente débloquée ne sont pas distingués à l'affichage (plus de petites
-- cases à masquer) : la colonne reste pour une lecture ultérieure, après avis.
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
--   drop function public.record_dossier_ai_request_outcome(text, text, text);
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
  access_kind text
    constraint dossier_ai_request_outcomes_access_kind_value_check
    check (access_kind in ('analyse', 'unlocked_sale')),
  count integer not null constraint dossier_ai_request_outcomes_count_check check (count > 0),
  constraint dossier_ai_request_outcomes_access_kind_check
    check ((access_kind is null) = (outcome in ('invalid_question', 'no_access'))),
  constraint dossier_ai_request_outcomes_key
    unique nulls not distinct (day, operation, outcome, access_kind)
);

comment on table public.dossier_ai_request_outcomes is
  'Décompte quotidien des demandes aux lectures par IA de la fiche : jour civil de Paris, opération, issue, type d''accès, nombre. Aucune donnée personnelle (ni compte, ni vente, ni texte, ni heure). Écrite par public.record_dossier_ai_request_outcome, lue par public.admin_pilotage_dossier_ai_requests, purgée après 90 jours par public.purge_dossier_ai_request_outcomes. Aucun droit direct pour un rôle de l''API.';
comment on column public.dossier_ai_request_outcomes.day is
  'Jour civil de Paris de la demande, calculé en base (statement_timestamp()) : jamais envoyé par le site.';
comment on column public.dossier_ai_request_outcomes.access_kind is
  'analyse (offre) ou unlocked_sale (vente débloquée) ; nul si et seulement si l''issue est invalid_question ou no_access (refus avant la lecture du droit).';

alter table public.dossier_ai_request_outcomes enable row level security;

-- Aucune politique, aucun droit pour les rôles de l'API : tout passe par les fonctions ci-dessous.
revoke all on table public.dossier_ai_request_outcomes
  from public, anon, authenticated, service_role;

-- 2. Écriture -------------------------------------------------------------------------------------------------------
create or replace function public.record_dossier_ai_request_outcome(
  p_operation text,
  p_outcome text,
  p_access_kind text
)
returns void
language sql
volatile
security definer
set search_path = ''
as $function$
  insert into public.dossier_ai_request_outcomes as tally (day, operation, outcome, access_kind, count)
  values (
    (pg_catalog.statement_timestamp() at time zone 'Europe/Paris')::date,
    p_operation,
    p_outcome,
    p_access_kind,
    1
  )
  on conflict (day, operation, outcome, access_kind)
  do update set count = tally.count + 1;
$function$;

revoke all on function public.record_dossier_ai_request_outcome(text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_dossier_ai_request_outcome(text, text, text) to service_role;

comment on function public.record_dossier_ai_request_outcome(text, text, text) is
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
  where tally.day < (p_now at time zone 'Europe/Paris')::date - retention_days;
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
    where tally.day > today.day - 30
      and tally.day <= today.day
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
  'Demandes aux lectures par IA de la fiche pour la page Pilotage (service_role seul) : sommes des 30 derniers jours civils de Paris par opération et issue, types d''accès confondus. Des nombres seulement.';

notify pgrst, 'reload schema';

commit;
