-- 20261212100000 : pièces transmises par l'avocat poursuivant, mentionnées sans fichier sur la fiche des abonnés.
--
-- Décision du propriétaire du 29/11/2026 : une pièce jointe reçue d'un avocat (cahier des conditions de vente, par
-- exemple) est MENTIONNÉE sur la fiche, jamais servie : son fichier nomme la personne saisie et les créanciers. Les
-- abonnés (offre Analyse, essai de l'offre de lancement et administrateurs compris, ou vente débloquée) lisent
-- « Cahier des conditions de vente transmis par l'avocat poursuivant le JJ/MM/AAAA » et, pour une valeur de la fiche
-- publiée à partir de cette pièce, la page d'où elle vient. Le public et un compte gratuit qui n'a pas débloqué la
-- vente ne reçoivent rien (lignes vides) : la fiche publique, rendue par le serveur et mise en cache, n'en dit rien.
--
-- 1. app_private.get_sale_lawyer_pieces(vente), sans action humaine, rend une ligne par pièce (empreinte du fichier :
--    la même pièce envoyée deux fois ne compte qu'une fois, à sa première réception) :
--      * document_type : le type de la pièce, s'il est dans la liste fermée des types que le pipeline donne aux pièces
--        (services/data-pipeline/src/pdf_document_types.py, hors types génériques pdf et other ;
--        app_private.sale_lawyer_piece_type) ; sinon nul ;
--      * received_on : le jour de réception du message (heure de Paris) ;
--      * page_count : le nombre de pages lu par l'analyse, nul s'il n'est pas connu.
--    Jamais le nom du fichier, son contenu, son chemin, l'adresse de l'expéditeur ni un nom. Une pièce n'est rendue
--    que si :
--      * elle est une pièce (fait « document » créé par le webhook, src/lib/information-agent-inbound/attachments.ts),
--        pas une photo, et un administrateur ne l'a pas rejetée ;
--      * son analyse est terminée (completed) et son type n'est ni un procès-verbal descriptif ni un bail
--        (pv_huissier, bail : même liste que le noyau de publication, 20261119100900) ;
--      * l'expéditeur est authentifié : message entrant de l'adresse contactée (metadata.sender_matches_recipient),
--        DKIM et DMARC « pass » (mêmes clés que public.publish_information_agent_fact_auto, 20261211100000) ;
--      * le dossier visait l'avocat poursuivant (recipient_kind = 'source_lawyer') ;
--      * sans opposition : ni opposition au dossier (metadata.last_inbound_contact_opposed), ni contact opposé, ni
--        message du dossier traité par un administrateur comme une opposition ou un mauvais destinataire ;
--      * la vente est au catalogue public et l'appelant reçoit déjà les pièces de la vente (même règle que
--        document_key, 20261210100000 : public.has_analysis_access() ou app_private.current_user_unlocked_sale).
--    La purge des messages (conservation, effacement RGPD) emporte la pièce : la mention disparaît avec elle.
-- 2. app_private.get_sale_lawyer_fact_pages(vente) : pour une valeur affichée que l'avocat poursuivant a transmise
--    dans une pièce (surface, terrain, nombre de pièces), le type de la pièce (même liste fermée) et sa page, pour la
--    mention « Surface relevée dans le cahier des conditions de vente transmis par l'avocat, page N ». La règle qui
--    décide qu'une valeur vient encore de l'avocat est celle de la mention publique de l'avocat
--    (app_private.get_public_sale_lawyer_fact_sources, 20261119100900), lue telle quelle : rien n'est recopié. La
--    pièce et la page sont celles que le noyau de publication garde dans
--    raw_payload.information_agent_verified_facts (evidence_asset_id, source_page) ; une valeur tirée du corps du
--    message ou sans page connue n'a pas de ligne. fact_key est la colonne affichée (app_surface_m2 pour la surface),
--    comme public.get_public_sale_document_fact_sources. Même règle d'accès qu'au point 1.
--
-- Chaque lecture : security definer à search_path vide dans app_private, enveloppe publique security invoker ;
-- exécutables par authenticated et service_role, jamais par anon ni public. Aucune table n'est modifiée ; aucun
-- fichier n'est servi (le refus de l'auteur « auto » pour une pièce, dans le noyau, ne change pas).
--
-- Verrous : création de fonctions seulement. Aucun verrou de table. Possible pendant un import.
--
-- Ordre de déploiement : appliquer la migration AVANT le code (la fiche des abonnés lit les deux fonctions).
--
-- Retour arrière : déployer d'abord le code de l'application qui n'appelle plus les fonctions, puis
--   drop function if exists public.get_sale_lawyer_fact_pages(uuid);
--   drop function if exists app_private.get_sale_lawyer_fact_pages(uuid);
--   drop function if exists public.get_sale_lawyer_pieces(uuid);
--   drop function if exists app_private.get_sale_lawyer_pieces(uuid);
--   drop function if exists app_private.sale_lawyer_piece_type(text);
begin;

set local lock_timeout = '5s';

-- Type d'une pièce dans les mentions : la liste fermée des types que le pipeline donne aux pièces, hors types
-- génériques (pdf, other) et hors procès-verbal descriptif et bail, jamais mentionnés ; nul sinon. Lue par les deux
-- fonctions ci-dessous ; la fiche nomme chaque type (src/lib/lawyer-pieces-read.ts).
create or replace function app_private.sale_lawyer_piece_type(p_document_kind text)
returns text
language sql
immutable
set search_path = ''
as $function$
  select case
    when p_document_kind in (
      'annonce_vente', 'cadastre', 'cahier_conditions_vente', 'conditions_vente', 'copropriete',
      'diagnostics_techniques', 'procedure_saisie', 'proces_verbal', 'pv_notaire', 'titre_propriete'
    ) then p_document_kind
  end;
$function$;

revoke all on function app_private.sale_lawyer_piece_type(text) from public, anon, authenticated, service_role;

-- 1. Pièces transmises par l'avocat poursuivant -------------------------------------------------------------------
create or replace function app_private.get_sale_lawyer_pieces(p_sale_id uuid)
returns table (document_type text, received_on date, page_count integer)
language sql
stable
security definer
set search_path = ''
as $function$
  select piece.document_type, piece.received_on, piece.page_count
  from (
    select distinct on (asset.sha256)
      app_private.sale_lawyer_piece_type(extraction.document_kind) as document_type,
      (coalesce(message.received_at, message.created_at) at time zone 'Europe/Paris')::date as received_on,
      case when extraction.page_count > 0 then extraction.page_count end as page_count
    from public.information_agent_evidence_assets asset
    join public.information_agent_evidence_extractions extraction on extraction.asset_id = asset.id
    join public.information_agent_messages message on message.id = asset.message_id
    join public.information_agent_cases case_row on case_row.id = asset.case_id
    where asset.sale_id = p_sale_id
      and app_private.auction_sale_is_publicly_visible(asset.sale_id)
      and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(asset.sale_id))
      -- Une pièce, pas une photo (choix du webhook), qu'aucun administrateur n'a rejetée.
      and exists (
        select 1 from public.information_agent_fact_candidates fact
        where fact.evidence_asset_id = asset.id and fact.fact_key = 'document'
      )
      and asset.review_status <> 'rejected'
      -- Analyse terminée ; ni procès-verbal descriptif ni bail.
      and extraction.status = 'completed'
      and coalesce(extraction.document_kind, '') not in ('pv_huissier', 'bail')
      -- Expéditeur authentifié : l'adresse contactée, DKIM et DMARC « pass ».
      and message.direction = 'inbound'
      and (message.metadata ->> 'sender_matches_recipient') = 'true'
      and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'
      and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'
      -- Dossier adressé à l'avocat poursuivant, sans opposition.
      and case_row.recipient_kind = 'source_lawyer'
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
    order by asset.sha256, coalesce(message.received_at, message.created_at), asset.id
  ) piece
  order by piece.received_on, piece.document_type nulls last, piece.page_count nulls last;
$function$;

comment on function app_private.get_sale_lawyer_pieces(uuid) is
  'Pièces transmises par l''avocat poursuivant (expéditeur authentifié, sans opposition, analyse terminée, ni procès-verbal descriptif ni bail), mentionnées sans fichier : type de la pièce (liste fermée), jour de réception, nombre de pages. Seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée). Ni nom de fichier, ni contenu, ni chemin, ni adresse, ni nom.';

revoke all on function app_private.get_sale_lawyer_pieces(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_lawyer_pieces(uuid) to authenticated, service_role;

create or replace function public.get_sale_lawyer_pieces(p_sale_id uuid)
returns table (document_type text, received_on date, page_count integer)
language sql
stable
set search_path = ''
as $function$
  select piece.document_type, piece.received_on, piece.page_count
  from app_private.get_sale_lawyer_pieces(p_sale_id) piece;
$function$;

revoke all on function public.get_sale_lawyer_pieces(uuid) from public, anon;
grant execute on function public.get_sale_lawyer_pieces(uuid) to authenticated, service_role;

comment on function public.get_sale_lawyer_pieces(uuid) is
  'Pièces transmises par l''avocat poursuivant, mentionnées sans fichier sur la fiche des abonnés : type, jour de réception, nombre de pages. Vide pour un compte qui ne reçoit pas les pièces de la vente ; jamais exécutable par anon.';

-- 2. Page des valeurs transmises par l'avocat dans une pièce ------------------------------------------------------
create or replace function app_private.get_sale_lawyer_fact_pages(p_sale_id uuid)
returns table (fact_key text, document_type text, page_number integer)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    case source.fact_key when 'surface_m2' then 'app_surface_m2' else source.fact_key end as fact_key,
    app_private.sale_lawyer_piece_type(extraction.document_kind) as document_type,
    (entry.value ->> 'source_page')::integer as page_number
  from app_private.get_public_sale_lawyer_fact_sources(p_sale_id) source
  join public.auction_sales s on s.id = p_sale_id
  cross join lateral (
    select s.raw_payload -> 'information_agent_verified_facts' -> source.fact_key as value
  ) entry
  -- Pièce encore conservée : son type ; purgée depuis, la page reste et le type est nul.
  left join public.information_agent_evidence_extractions extraction
    on extraction.asset_id = case
      when (entry.value ->> 'evidence_asset_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (entry.value ->> 'evidence_asset_id')::uuid
    end
  where source.fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count')
    and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(s.id))
    and pg_catalog.jsonb_typeof(entry.value) = 'object'
    and (entry.value ->> 'evidence_asset_id') is not null
    and (entry.value ->> 'source_page') ~ '^[1-9][0-9]{0,4}$'
  order by 1;
$function$;

comment on function app_private.get_sale_lawyer_fact_pages(uuid) is
  'Valeurs affichées (app_surface_m2, land_surface_m2, rooms_count) que l''avocat poursuivant a transmises dans une pièce, encore attribuées à l''avocat par la mention publique : type de la pièce (liste fermée) et page. Seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée). Ni valeur, ni fichier, ni adresse.';

revoke all on function app_private.get_sale_lawyer_fact_pages(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_lawyer_fact_pages(uuid) to authenticated, service_role;

create or replace function public.get_sale_lawyer_fact_pages(p_sale_id uuid)
returns table (fact_key text, document_type text, page_number integer)
language sql
stable
set search_path = ''
as $function$
  select page.fact_key, page.document_type, page.page_number
  from app_private.get_sale_lawyer_fact_pages(p_sale_id) page;
$function$;

revoke all on function public.get_sale_lawyer_fact_pages(uuid) from public, anon;
grant execute on function public.get_sale_lawyer_fact_pages(uuid) to authenticated, service_role;

comment on function public.get_sale_lawyer_fact_pages(uuid) is
  'Valeurs de la fiche transmises par l''avocat poursuivant dans une pièce : colonne affichée, type de la pièce et page, pour la mention « relevée dans … transmis par l''avocat, page N ». Vide pour un compte qui ne reçoit pas les pièces de la vente ; jamais exécutable par anon.';

notify pgrst, 'reload schema';

commit;
