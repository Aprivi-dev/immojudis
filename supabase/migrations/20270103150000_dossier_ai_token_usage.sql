begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270103150000 : mesurer les jetons des lectures par IA de la fiche. Mesure seulement : aucun plafond, aucun appel
-- de plus, aucun changement de modèle.
--
-- 1. public.dossier_ai_call_outcomes (7 jours) : le modèle et les jetons de chaque appel, vides quand le fournisseur
--    n'a pas rendu de réponse (délai dépassé, refus de l'appel). Une réponse coupée ou illisible est facturée : ses
--    jetons sont gardés avec son issue.
-- 2. public.dossier_ai_token_usage_daily : le cumul par jour civil de Paris, opération et modèle, qui survit à la
--    purge des appels. Ni compte, ni vente, ni texte, ni heure.
-- 3. public.record_dossier_ai_call : seule écriture du site désormais. L'appel et son cumul vont dans la même
--    transaction : l'un ne peut pas manquer sans l'autre. Le jour est calculé ici, le site n'envoie aucune date.
-- 4. public.purge_dossier_ai_token_usage : jours de plus de 13 mois (un mois se compare au même mois de l'année
--    précédente), appelée par la tâche data-retention (src/lib/data-retention-job.ts).
--
-- Les jetons d'entrée ne comprennent pas ceux du cache : le total envoyé au modèle est la somme de input_tokens,
-- cache_read_tokens et cache_write_tokens, que le fournisseur facture à trois tarifs différents.
--
-- Lecture, dans l'éditeur SQL (aucun écran ne l'affiche) :
--   select date_trunc('month', day)::date as mois, operation, model, sum(calls) as appels,
--          sum(input_tokens) as entree, sum(output_tokens) as sortie,
--          sum(cache_read_tokens) as cache_lu, sum(cache_write_tokens) as cache_ecrit
--     from public.dossier_ai_token_usage_daily group by 1, 2, 3 order by 1 desc, 2, 3;
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, comme le fait la branche production. L'ancien code continue d'écrire
-- (colonnes ajoutées vides). Le nouveau code sans la migration n'enregistrerait plus l'issue des appels (ligne
-- « call_outcome_write_failed » au journal, réponse au compte inchangée) : l'alerte dossier_ai.calls.failing serait
-- aveugle et la tâche data-retention échouerait.
--
-- Verrous : ajout de colonnes sans valeur par défaut et de contraintes sur une table de quelques lignes.
--
-- Retour arrière, une fois l'ancien code en ligne :
--   drop function public.purge_dossier_ai_token_usage(timestamptz);
--   drop function public.record_dossier_ai_call(text, text, integer, text, integer, integer, integer, integer);
--   drop table public.dossier_ai_token_usage_daily;
--   alter table public.dossier_ai_call_outcomes drop column model, drop column input_tokens,
--     drop column output_tokens, drop column cache_read_tokens, drop column cache_write_tokens;

-- 1. Jetons de chaque appel -----------------------------------------------------------------------------------------
alter table public.dossier_ai_call_outcomes
  add column if not exists model text
    constraint dossier_ai_call_outcomes_model_check check (char_length(model) between 1 and 100),
  add column if not exists input_tokens integer
    constraint dossier_ai_call_outcomes_input_tokens_check check (input_tokens >= 0),
  add column if not exists output_tokens integer
    constraint dossier_ai_call_outcomes_output_tokens_check check (output_tokens >= 0),
  add column if not exists cache_read_tokens integer
    constraint dossier_ai_call_outcomes_cache_read_tokens_check check (cache_read_tokens >= 0),
  add column if not exists cache_write_tokens integer
    constraint dossier_ai_call_outcomes_cache_write_tokens_check check (cache_write_tokens >= 0);

comment on table public.dossier_ai_call_outcomes is
  'Issue de chaque appel au modèle des lectures par IA de la fiche (askDossierAi) : opération, issue, statut HTTP du fournisseur, modèle, jetons, date. Aucune donnée personnelle (ni compte, ni adresse, ni vente, ni texte). Écrite par public.record_dossier_ai_call ; lue par public.evaluate_dossier_ai_health ; purgée après 7 jours par public.purge_dossier_ai_call_outcomes.';
comment on column public.dossier_ai_call_outcomes.model is
  'Modèle qui a répondu, tel que le fournisseur le nomme ; vide, comme les jetons, quand il n''a pas rendu de réponse.';

-- 2. Cumul journalier -----------------------------------------------------------------------------------------------
create table if not exists public.dossier_ai_token_usage_daily (
  day date not null,
  operation text not null
    constraint dossier_ai_token_usage_daily_operation_check
    check (operation in ('listing_gaps', 'dossier_question')),
  model text not null
    constraint dossier_ai_token_usage_daily_model_check check (char_length(model) between 1 and 100),
  calls integer not null constraint dossier_ai_token_usage_daily_calls_check check (calls > 0),
  input_tokens bigint not null
    constraint dossier_ai_token_usage_daily_input_tokens_check check (input_tokens >= 0),
  output_tokens bigint not null
    constraint dossier_ai_token_usage_daily_output_tokens_check check (output_tokens >= 0),
  cache_read_tokens bigint not null
    constraint dossier_ai_token_usage_daily_cache_read_tokens_check check (cache_read_tokens >= 0),
  cache_write_tokens bigint not null
    constraint dossier_ai_token_usage_daily_cache_write_tokens_check check (cache_write_tokens >= 0),
  constraint dossier_ai_token_usage_daily_pkey primary key (day, operation, model)
);

comment on table public.dossier_ai_token_usage_daily is
  'Jetons des lectures par IA de la fiche, cumulés par jour civil de Paris, opération et modèle. Ni compte, ni vente, ni texte, ni heure. Écrite par public.record_dossier_ai_call, purgée après 13 mois par public.purge_dossier_ai_token_usage. Aucun droit direct pour un rôle de l''API.';
comment on column public.dossier_ai_token_usage_daily.calls is
  'Appels auxquels le modèle a répondu, réponses coupées ou illisibles comprises. Un appel sans réponse (délai dépassé, refus) n''y est pas : ses jetons ne sont pas connus.';

alter table public.dossier_ai_token_usage_daily enable row level security;

-- Aucune politique, aucun droit pour les rôles de l'API : tout passe par les fonctions ci-dessous.
revoke all on table public.dossier_ai_token_usage_daily from public, anon, authenticated, service_role;

-- 3. Écriture -------------------------------------------------------------------------------------------------------
create or replace function public.record_dossier_ai_call(
  p_operation text,
  p_outcome text,
  p_provider_status integer default null,
  p_model text default null,
  p_input_tokens integer default null,
  p_output_tokens integer default null,
  p_cache_read_tokens integer default null,
  p_cache_write_tokens integer default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  insert into public.dossier_ai_call_outcomes (
    operation, outcome, provider_status, model,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
  )
  values (
    p_operation, p_outcome, p_provider_status, p_model,
    p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens
  );

  if p_model is null then
    return;
  end if;

  insert into public.dossier_ai_token_usage_daily as tally (
    day, operation, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
  )
  values (
    (pg_catalog.statement_timestamp() at time zone 'Europe/Paris')::date, p_operation, p_model, 1,
    coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0),
    coalesce(p_cache_read_tokens, 0), coalesce(p_cache_write_tokens, 0)
  )
  on conflict (day, operation, model) do update set
    calls = tally.calls + 1,
    input_tokens = tally.input_tokens + excluded.input_tokens,
    output_tokens = tally.output_tokens + excluded.output_tokens,
    cache_read_tokens = tally.cache_read_tokens + excluded.cache_read_tokens,
    cache_write_tokens = tally.cache_write_tokens + excluded.cache_write_tokens;
end;
$function$;

revoke all on function public.record_dossier_ai_call(
  text, text, integer, text, integer, integer, integer, integer
) from public, anon, authenticated;
grant execute on function public.record_dossier_ai_call(
  text, text, integer, text, integer, integer, integer, integer
) to service_role;

comment on function public.record_dossier_ai_call(
  text, text, integer, text, integer, integer, integer, integer
) is
  'Garde l''issue, le modèle et les jetons d''un appel au modèle des lectures par IA de la fiche, et ajoute ses jetons au cumul du jour civil de Paris. Appelée par le site une fois la réponse envoyée ; réservée au service_role.';

-- 4. Purge ----------------------------------------------------------------------------------------------------------
create or replace function public.purge_dossier_ai_token_usage(
  p_now timestamptz default statement_timestamp()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  retention constant interval := interval '13 months';
  deleted_count integer;
begin
  delete from public.dossier_ai_token_usage_daily tally
  where tally.day
    < ((coalesce(p_now, pg_catalog.statement_timestamp()) at time zone 'Europe/Paris')::date - retention)::date;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$function$;

revoke all on function public.purge_dossier_ai_token_usage(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_dossier_ai_token_usage(timestamptz) to service_role;

comment on function public.purge_dossier_ai_token_usage(timestamptz) is
  'Supprime les cumuls journaliers de jetons des lectures par IA de plus de 13 mois (jour civil de Paris). Appelée par la tâche data-retention ; réservée au service_role.';

notify pgrst, 'reload schema';

commit;
