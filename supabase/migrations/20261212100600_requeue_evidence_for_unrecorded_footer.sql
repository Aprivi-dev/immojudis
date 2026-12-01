begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261212100600 : réponses des dossiers dont le message envoyé n'enregistre aucun prestataire d'IA, lues par le
-- prestataire actuel (décision du propriétaire du 01/12/2026).
--
-- Le pied des messages de l'agent nomme le prestataire d'IA qui lira la réponse ; depuis le 22/11/2026, l'envoi
-- l'enregistre dans metadata.ai_provider_id (src/lib/information-agent/send.ts). Le worker des pièces et l'arbitre
-- (services/data-pipeline) comptaient un message sans cette clé comme Replicate et refusaient l'appel de Claude
-- (AI_PROVIDER_MISMATCH) : les réponses et pièces de ces dossiers n'étaient jamais lues. Désormais
-- (footer_allows_provider, services/data-pipeline/src/information_agent_evidence_rows.py), un pied sans prestataire
-- enregistré est lu par le prestataire actuel ; un prestataire enregistré et différent reste refusé.
--
--   1. app_private.information_agent_footer_ai_provider(dossier) : prestataire enregistré dans le dernier message
--      sortant du dossier, sans les blancs de tête et de fin (espace et codes 9 à 13 : tabulation, saut de ligne,
--      tabulation verticale, saut de page, retour chariot), en minuscules ; nul sans valeur (aucun message sortant,
--      clé absente, valeur d'un autre type qu'un texte, ou faite de ces blancs seulement). Même lecture, mêmes blancs,
--      que fetch_footer_ai_provider (Python, FOOTER_BLANKS) ; le test pgTAP 931 et test_llm_provider_switch.py fixent
--      les mêmes cas.
--   2. public.list_information_agent_facts_to_arbitrate : définition complète de 20261212100200, un seul changement.
--      Un verdict AI_PROVIDER_MISMATCH d'un dossier sans prestataire enregistré (écrit sous l'ancienne règle) ne
--      compte plus parmi les 3 verdicts permis d'un fait. Sans ce changement, un fait déjà jugé trois fois
--      « indisponible » pour ce motif n'était plus jamais choisi (les verdicts sont en ajout seul). Le délai d'une
--      heure après le verdict précédent vaut toujours pour tous les verdicts ; un AI_PROVIDER_MISMATCH d'un dossier
--      dont le message enregistre un autre prestataire compte toujours.
--   3. app_private.requeue_evidence_extractions_for_unrecorded_footer() : remet en file, comme une pièce reçue (essais
--      à zéro, erreur et fin effacées, sur le modèle de 20261212100500), les extractions refusées pour ce motif. Le
--      worker relit la pièce depuis le bucket privé (lecture terminée : aucune reprise rangée), puis l'IA la lit.
--
-- Lignes remises en file (3), à TOUTES ces conditions :
--   * extraction terminée (status 'completed') ;
--   * lecture par l'IA du texte (metadata.semantic.error_code) ou de la photo (metadata.photo_semantic.error_code)
--     refusée pour AI_PROVIDER_MISMATCH ;
--   * dernier message sortant du dossier sans prestataire enregistré (1) ; un prestataire enregistré et différent
--     reste refusé et n'est pas remis en file ;
--   * pièce non rejetée (information_agent_evidence_assets.review_status <> 'rejected') et non opposée : ni opposition
--     au dossier (metadata.last_inbound_contact_opposed), ni contact opposé, ni message du dossier traité par un
--     administrateur comme une opposition ou un mauvais destinataire (mêmes conditions que 20261212100500) ;
--   * fichier toujours présent dans son bucket (storage.objects).
-- Les faits déjà proposés, acceptés ou publiés ne bougent pas : seule la ligne d'extraction est touchée, et le worker
-- n'ajoute un fait déjà proposé qu'une fois (on_conflict, ignore-duplicates).
--
-- ORDRE DE DÉPLOIEMENT : après la mise en ligne du worker et de l'arbitre qui appliquent la nouvelle règle
-- (footer_allows_provider). Avant, le worker d'avant relirait la pièce et la refuserait de nouveau (sans dommage : un
-- rejeu de la fonction 3 après la mise en ligne la remet en file), et l'arbitre d'avant inscrirait au plus un verdict
-- AI_PROVIDER_MISMATCH par heure et par fait de ces dossiers, sans appel du modèle.
-- Rejouable : relue par le nouveau worker, une pièce de ces dossiers ne porte plus AI_PROVIDER_MISMATCH et n'est plus
-- choisie.
-- RETOUR ARRIÈRE : recréer public.list_information_agent_facts_to_arbitrate dans sa définition de 20261212100200,
-- puis supprimer app_private.requeue_evidence_extractions_for_unrecorded_footer() et
-- app_private.information_agent_footer_ai_provider(uuid) (une pièce relue reste lue).

-- Gardes de départ. La liste des faits à juger porte le corps de 20261212100200 (point de départ vérifié par rejeu
-- depuis zéro) ou celui de cette migration (rejeu) : elle est remplacée en entier plus bas.
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid =
     to_regprocedure('public.list_information_agent_facts_to_arbitrate(text,integer)');
  if found_md5 is distinct from '68ea43be78d35f65cf14fef4b4334d02'
    and found_md5 is distinct from '7790020cd718d381b634d77292cbf6b6'
  then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for public.list_information_agent_facts_to_arbitrate(text,integer) (md5 %s).',
        found_md5
      );
  end if;
end;
$guard$;

-- La fonction de relance est absente (première application) ou porte le corps de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid =
     to_regprocedure('app_private.requeue_evidence_extractions_for_unrecorded_footer()');
  if found_md5 is not null and found_md5 is distinct from '9b82059fb993701d1a3c1334109543c8' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.requeue_evidence_extractions_for_unrecorded_footer() (md5 %s).',
        found_md5
      );
  end if;
end;
$guard$;

-- 1. Prestataire enregistré dans le pied du dernier message sortant du dossier ----------------------------------------
create or replace function app_private.information_agent_footer_ai_provider(p_case_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when pg_catalog.jsonb_typeof(message.metadata -> 'ai_provider_id') = 'string'
    then nullif(
      pg_catalog.lower(
        pg_catalog.btrim(
          message.metadata ->> 'ai_provider_id',
          ' ' || pg_catalog.chr(9) || pg_catalog.chr(10) || pg_catalog.chr(11) || pg_catalog.chr(12)
            || pg_catalog.chr(13)
        )
      ),
      ''
    )
  end
  from public.information_agent_messages message
  where message.case_id = p_case_id
    and message.direction = 'outbound'
  order by message.created_at desc
  limit 1;
$$;

revoke all on function app_private.information_agent_footer_ai_provider(uuid)
  from public, anon, authenticated, service_role;

-- 2. Faits à juger par Haiku ------------------------------------------------------------------------------------------
-- Définition de 20261212100200, avec un seul changement : le décompte des 3 verdicts permis (ci-dessus).
create or replace function public.list_information_agent_facts_to_arbitrate(
  p_prompt_version text,
  p_limit integer
)
returns table (
  fact_id uuid,
  case_id uuid,
  message_id uuid,
  sale_id uuid,
  fact_key text,
  value numeric,
  value_text text,
  evidence_asset_id uuid,
  source_page integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mode text;
begin
  if p_prompt_version is null or p_prompt_version !~ '^auto_publication_arbiter_v[0-9]{1,4}$' then
    raise exception using errcode = '22023', message = 'Invalid prompt version.';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception using errcode = '22023', message = 'The limit must be between 1 and 200.';
  end if;
  select settings.mode into v_mode
  from public.information_agent_auto_publication_settings settings
  where settings.singleton;
  if v_mode is null or v_mode not in ('simulation', 'auto') then
    return;
  end if;

  return query
  select fact.id, fact.case_id, fact.message_id, fact.sale_id, fact.fact_key, candidate.value_number,
    candidate.value_text, fact.evidence_asset_id, fact.source_page
  from public.information_agent_fact_candidates fact
  cross join lateral (
    select app_private.information_agent_auto_publication_judged_value(fact.fact_key, fact.proposed_value) as value
  ) judged
  cross join lateral (
    select
      case when pg_catalog.jsonb_typeof(judged.value) = 'number' then (judged.value #>> '{}')::numeric end
        as value_number,
      case when pg_catalog.jsonb_typeof(judged.value) = 'string' then judged.value #>> '{}' end as value_text
  ) candidate
  join public.information_agent_messages message on message.id = fact.message_id
  join public.information_agent_cases case_row on case_row.id = fact.case_id
  where fact.status = 'pending'
    and fact.reviewed_by is null
    and (app_private.information_agent_auto_publication_closed_lists() -> 'fields') ? fact.fact_key
    and (
      p_prompt_version <> 'auto_publication_arbiter_v1'
      or (fact.fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count') and fact.evidence_asset_id is null)
    )
    and fact.created_at >= pg_catalog.statement_timestamp() - interval '45 days'
    and judged.value is not null
    -- Minimisation : rien n'est envoyé à Haiku pour une réponse qui ne peut pas être publiée.
    and message.direction = 'inbound'
    and (message.metadata ->> 'imported_manually') = 'false'
    and coalesce(message.metadata ->> 'channel', 'email') = 'email'
    and (message.metadata ->> 'sender_matches_recipient') = 'true'
    and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'
    and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'
    and case_row.recipient_kind = 'source_lawyer'
    and case_row.status in ('replied', 'review')
    and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'
    and not exists (
      select 1 from public.information_agent_contacts contact
      where contact.normalized_email = case_row.normalized_recipient_email
        and contact.opposition_status = 'opposed'
    )
    and cardinality(app_private.information_agent_auto_publication_sale_blocks(fact.sale_id, fact.fact_key)) = 0
    and app_private.information_agent_message_evidence_state(fact.message_id) is null
    -- Source du fait : corps, ou pièce jointe lue en entier par l'IA, citation retrouvée ; aucune autre valeur.
    and cardinality(app_private.information_agent_auto_publication_source_blocks(fact.id)) = 0
    and not exists (
      select 1 from public.information_agent_auto_publication_arbitrations verdict
      where verdict.fact_id = fact.id and verdict.prompt_version = p_prompt_version
        and verdict.value is not distinct from candidate.value_number
        and verdict.value_text is not distinct from candidate.value_text
        and (
          verdict.status in ('completed', 'skipped')
          or verdict.recorded_at > pg_catalog.statement_timestamp() - interval '1 hour'
        )
    )
    and (
      select count(*) from public.information_agent_auto_publication_arbitrations verdict
      where verdict.fact_id = fact.id and verdict.prompt_version = p_prompt_version
        and verdict.value is not distinct from candidate.value_number
        and verdict.value_text is not distinct from candidate.value_text
        -- Verdict de l'ancienne règle (avant le 01/12/2026) : un pied sans prestataire enregistré comptait comme
        -- Replicate. Il ne compte plus parmi les 3 permis : le fait est jugé par le prestataire actuel.
        and not (
          verdict.error_code is not distinct from 'AI_PROVIDER_MISMATCH'
          and app_private.information_agent_footer_ai_provider(fact.case_id) is null
        )
    ) < 3
  order by fact.created_at asc, fact.id asc
  limit p_limit;
end;
$$;

revoke all on function public.list_information_agent_facts_to_arbitrate(text, integer)
  from public, anon, authenticated;
grant execute on function public.list_information_agent_facts_to_arbitrate(text, integer)
  to service_role;

-- 3. Relance des pièces refusées pour un pied sans prestataire enregistré ---------------------------------------------
-- Remet en file les extractions terminées refusées pour AI_PROVIDER_MISMATCH d'un dossier sans prestataire enregistré
-- (conditions ci-dessus) ; rend le nombre de lignes remises.
create or replace function app_private.requeue_evidence_extractions_for_unrecorded_footer()
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_requeued integer;
begin
  update public.information_agent_evidence_extractions extraction
     set status = 'queued',
         attempts = 0,
         available_at = statement_timestamp(),
         locked_at = null,
         completed_at = null,
         error_code = null,
         error_message = null,
         updated_at = statement_timestamp()
    from public.information_agent_evidence_assets asset
    join public.information_agent_cases case_row on case_row.id = asset.case_id
   where asset.id = extraction.asset_id
     and extraction.status = 'completed'
     and (
       extraction.metadata #>> '{semantic,error_code}' = 'AI_PROVIDER_MISMATCH'
       or extraction.metadata #>> '{photo_semantic,error_code}' = 'AI_PROVIDER_MISMATCH'
     )
     and app_private.information_agent_footer_ai_provider(case_row.id) is null
     and asset.review_status <> 'rejected'
     and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'
     and not exists (
       select 1 from public.information_agent_contacts contact
        where contact.normalized_email = case_row.normalized_recipient_email
          and contact.opposition_status = 'opposed'
     )
     and not exists (
       select 1 from public.information_agent_messages other
        where other.case_id = case_row.id
          and coalesce(other.metadata ->> 'admin_handled_action', '') in ('record_opposition', 'wrong_recipient')
     )
     and exists (
       select 1 from storage.objects stored_object
        where stored_object.bucket_id = asset.storage_bucket
          and stored_object.name = asset.storage_path
     );
  get diagnostics v_requeued = row_count;
  return v_requeued;
end;
$function$;

revoke all on function app_private.requeue_evidence_extractions_for_unrecorded_footer()
  from public, anon, authenticated, service_role;

select app_private.requeue_evidence_extractions_for_unrecorded_footer();

notify pgrst, 'reload schema';

commit;
