begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Relecture des pièces de l'agent d'information dont la lecture par l'IA n'est pas complète (30/11/2026, filtre des
-- pages avant la lecture par l'IA).
--
-- Remise en file de 20261212100400, retirée de main avant toute application (PR #590 : sur le vrai cahier de 169
-- pages, le « requérant » de la page 3 excluait les pages 3 à 169 comme procès-verbal) ; elle revient ici, inchangée
-- sur le fond, une fois la détection corrigée (PR #591 : « requérant » et « assisté de » sont des formules faibles,
-- indicateur de page pv_weak_formula, qui ne comptent qu'après une page de procès-verbal ou de bail).
--
-- Le worker (services/data-pipeline/src/information_agent_evidence.py) filtre maintenant les pages d'une pièce avant
-- sa lecture par l'IA (information_agent_evidence_page_filter.py, interrupteur INFORMATION_AGENT_PAGE_FILTER) : un
-- long cahier des conditions de vente (169 pages) que l'IA n'avait pas fini de lire tient dans ses passages. Ces
-- lignes repartent en file comme une pièce reçue (essais à zéro, erreur et fin effacées) : le worker relit le PDF
-- depuis le bucket privé (metadata.reading terminée : ni next_page ni model_next_page, donc aucune reprise de la
-- lecture rangée), recalcule les indicateurs d'annexe de chaque page (pv_weak_formula compris) et ses signaux, puis
-- l'IA lit les pages retenues.
--
-- Lignes remises en file, à TOUTES ces conditions :
--   * extraction terminée (status 'completed') ;
--   * lecture par l'IA non complète (metadata.reading.complete différent de true, absent compris), ou lecture des
--     annexes absente (metadata.reading sans first_annex_page : lue avant leur contrôle, jamais publiable) ;
--   * pièce pas encore lue avec le filtre des pages (metadata.reading.scope différent de 'filtered_v1') : une pièce
--     relue avec le filtre et restée incomplète (consigne repérée, plus de 300 pages, IA en échec…) n'est jamais
--     relancée par cette migration, qui ne tourne donc pas en boucle ;
--   * pièce non rejetée (information_agent_evidence_assets.review_status <> 'rejected') et non opposée : ni opposition
--     au dossier (metadata.last_inbound_contact_opposed), ni contact opposé, ni message du dossier traité par un
--     administrateur comme une opposition ou un mauvais destinataire (mêmes conditions que
--     app_private.get_sale_lawyer_pieces, 20261212100000) ;
--   * pièce d'un type publiable : cahier des conditions de vente ou conditions de vente (ni procès-verbal, ni bail, ni
--     corps du message, ni type nul) ; ou pièce classée diagnostics_techniques dont le nom de fichier ou le début du
--     texte conservé porte le titre d'un cahier (« cahier des conditions de vente », « cahier des charges ») : le
--     classement d'avant rangeait en diagnostic un cahier dont la désignation cite la loi Carrez ; le worker la relit
--     et la reclasse (classify_document_type, sur le nom du fichier et les 4 000 premiers caractères lus) ;
--   * fichier toujours présent dans son bucket (storage.objects).
-- Les faits déjà proposés, acceptés ou publiés ne bougent pas : seule la ligne d'extraction est touchée, et le worker
-- n'ajoute un fait déjà proposé qu'une fois (on_conflict, ignore-duplicates).
--
-- ORDRE DE DÉPLOIEMENT : après la mise en ligne du worker qui filtre les pages avec la détection corrigée (PR #591 ;
-- sinon la relecture referait la même lecture partielle, ou exclurait le corps du cahier) et après 20261212100300.
-- Une pièce déjà lue avec le filtre avant la détection corrigée porte reading.scope = 'filtered_v1' et n'est pas
-- remise en file ici. Rejouable : une ligne remise en file n'est plus 'completed' ; relue,
-- elle porte reading.scope = 'filtered_v1' et n'est plus jamais choisie, même restée incomplète. ATTENTION : relue
-- filtre éteint (INFORMATION_AGENT_PAGE_FILTER=false), ou sans lecture des annexes, une pièce ne porte pas cette
-- marque ; un rejeu manuel de la fonction la remettrait alors en file une nouvelle fois.
-- RETOUR ARRIÈRE : sans objet (une pièce relue reste lue ; la fonction ne sert qu'à cette relance et à son test).

-- Garde de départ : la fonction est absente (première application) ou porte le corps de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid =
     to_regprocedure('app_private.requeue_evidence_extractions_for_page_filter()');
  if found_md5 is not null and found_md5 is distinct from '412feb137d9c5c29b7a0eabde389f449' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.requeue_evidence_extractions_for_page_filter() (md5 %s).',
        found_md5
      );
  end if;
end;
$guard$;

-- Remet en file les extractions terminées dont la lecture par l'IA n'est pas complète (conditions ci-dessus) ; rend
-- le nombre de lignes remises.
create or replace function app_private.requeue_evidence_extractions_for_page_filter()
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
       coalesce(extraction.metadata #> '{reading,complete}', 'false'::jsonb) <> 'true'::jsonb
       or not coalesce(extraction.metadata -> 'reading' ? 'first_annex_page', false)
     )
     and coalesce(extraction.metadata #>> '{reading,scope}', '') <> 'filtered_v1'
     and (
       extraction.document_kind in ('cahier_conditions_vente', 'conditions_vente')
       or (
         extraction.document_kind = 'diagnostics_techniques'
         and pg_catalog.lower(
           pg_catalog.translate(
             asset.original_filename || ' ' || pg_catalog.left(coalesce(extraction.extracted_text, ''), 4000),
             '_-.', '   '
           )
         ) ~ 'cahier\s+des\s+(conditions\s+de\s+(la\s+)?vente|charges)'
       )
     )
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

revoke all on function app_private.requeue_evidence_extractions_for_page_filter()
  from public, anon, authenticated, service_role;

select app_private.requeue_evidence_extractions_for_page_filter();

notify pgrst, 'reload schema';

commit;
