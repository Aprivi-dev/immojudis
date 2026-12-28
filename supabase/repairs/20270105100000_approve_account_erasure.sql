-- Approuver l'effacement d'un compte demandé par son titulaire, sans ouvrir l'administration.
--
-- Ce fichier n'efface rien. Il écrit une marque dans la demande (metadata.erasure_approval) et rien d'autre : ni statut, ni
-- identité, ni suppression. La tâche operational-health (toutes les 30 minutes) exécute ensuite l'effacement, avec le même code
-- et les mêmes contrôles que le bouton de Conformité (src/lib/privacy-erasure-approval.ts). L'effacement est définitif.
-- Mode d'emploi : docs/runbooks/demandes-de-droits.md, « Effacement approuvé sans ouvrir l'administration ».
--
-- Par défaut, le fichier CONTRÔLE et n'écrit rien (la transaction est annulée) :
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270105100000_approve_account_erasure.sql
-- Application, après lecture du contrôle : la même commande avec -v apply=1
--
-- JOURNAL PUBLIC : seulement « aucune », « une seule » ou « plusieurs », « oui » ou « non ». Jamais un nombre plus précis, une
-- date ni un identifiant.
--
-- DEMANDE PRÊTE : une demande d'effacement ouverte, dont un administrateur a vérifié l'identité dans Conformité, déposée par le
-- titulaire d'un compte qui existe encore et n'est pas administrateur, seule demande ouverte de ce compte, sans approbation en
-- attente. Un compte sans profil a un rôle inconnu : sa demande n'est pas prête, sauf si son effacement a déjà commencé.
--
-- PLUSIEURS DEMANDES PRÊTES : l'application refuse (P0001) et n'écrit rien, le journal public ne pouvant pas dire laquelle
-- serait approuvée. Les traiter dans Conformité.
--
-- Une approbation vaut 24 heures (ERASURE_APPROVAL_VALIDITY_HOURS, src/lib/privacy-erasure-approval.ts). Expirée, refusée,
-- abandonnée ou retirée, elle se redonne en relançant ce fichier.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
set local statement_timeout = '1min';

-- « for update » : les demandes ne peuvent plus changer entre le contrôle et la marque.
create temporary table ready_requests on commit drop as
select request.id
  from public.data_subject_requests request
 where request.request_type = 'erasure'
   and request.status in ('received', 'identity_verification', 'in_review')
   and request.identity_status = 'verified'
   and request.user_id is not null
   and request.metadata ->> 'source' is distinct from 'information_agent_professional_link'
   and not exists (
     select 1 from public.user_profiles profile
      where profile.user_id = request.user_id and profile.user_role = 'admin'
   )
   and (
     exists (select 1 from public.user_profiles profile where profile.user_id = request.user_id)
     or request.metadata #>> '{erasure,account_id}' = request.user_id::text
   )
   and not exists (
     select 1 from public.data_subject_requests other
      where other.user_id = request.user_id and other.id <> request.id
        and other.status in ('received', 'identity_verification', 'in_review')
   )
   -- En attente : approuvée depuis moins de 24 heures, ou effacement commencé depuis l'approbation.
   and (
     request.metadata #>> '{erasure_approval,status}' = 'approved'
     and (
       (request.metadata #>> '{erasure_approval,approved_at}')::timestamptz > statement_timestamp() - interval '24 hours'
       or (request.metadata #>> '{erasure,started_at}')::timestamptz
          >= (request.metadata #>> '{erasure_approval,approved_at}')::timestamptz
     )
   ) is not true
 order by request.id
   for update of request;

select case count(*) when 0 then 'aucune' when 1 then 'une seule' else 'plusieurs' end as demandes_pretes
  from ready_requests;

\if :apply
  do $single$
  begin
    if (select count(*) from ready_requests) > 1 then
      raise exception 'Plusieurs demandes prêtes : rien n''est écrit, les traiter dans Conformité.';
    end if;
  end;
  $single$;

  with approved as (
    update public.data_subject_requests request
       set metadata = request.metadata || jsonb_build_object(
             'erasure_approval',
             jsonb_build_object('status', 'approved', 'approved_at', statement_timestamp(), 'attempts', 0)
           )
      from ready_requests
     where request.id = ready_requests.id
    returning request.id
  )
  select case when exists (select 1 from approved) then 'oui' else 'non' end as approuvee;
  commit;
  \echo Application terminee : une demande approuvee est executee par operational-health, sous 30 minutes environ.
\else
  select 'non' as approuvee;
  rollback;
  \echo Controle seulement : relancer avec -v apply=1 pour approuver.
\endif

-- RETOUR ARRIÈRE, avant le passage suivant d'operational-health seulement : ouvrir la demande dans Conformité et l'enregistrer,
-- même sans rien changer. L'approbation est retirée.
