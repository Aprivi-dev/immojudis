begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Envoi « à vérifier » de l'agent d'information, confirmé par le webhook de Resend.
--
-- Chaque demande porte chez Resend une étiquette avec l'identifiant de son dossier. Quand Resend annonce que ce message
-- est parti ou remis, la demande restée « à vérifier » devient « envoyée » (src/lib/information-agent-inbound/send-confirmation.ts).
--
--   1. settle_information_agent_unverified_send : applique au dossier la confirmation déjà reçue. Appelée par l'envoi, quand
--      il vient de marquer la demande « à vérifier » : l'annonce de Resend a pu arriver avant.
--   2. confirm_information_agent_send : garde la confirmation sur le dossier, puis l'applique.
--
-- Une demande déjà confirmée ne change plus : un évènement rejoué est sans effet.
--
-- DÉPLOIEMENT : appliquer AVANT le code. Verrous : aucun sur les tables à l'application. Aucune ligne écrite.
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : supprimer les deux fonctions.

-- 1. Application ------------------------------------------------------------------------------------------------------
create function public.settle_information_agent_unverified_send(p_case_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_mission_id uuid;
  v_confirmation jsonb;
  v_delivery jsonb := '{}';
begin
  select mission.id into v_mission_id
  from public.information_agent_missions mission
  join public.information_agent_cases case_row on case_row.id = mission.case_id
  where mission.case_id = p_case_id
    and mission.id = case_row.initiator_mission_id
    and mission.status = 'failed'
    and mission.metadata ->> 'send_outcome' = 'unverified'
    and mission.provider_message_id is null
    and lower(btrim(mission.recipient_email)) = case_row.normalized_recipient_email
  for update of mission;
  if v_mission_id is null then
    -- Confirmée entre-temps par l'évènement de Resend : demande et dossier portent déjà le même message.
    return exists (
      select 1
      from public.information_agent_cases case_row
      join public.information_agent_missions mission on mission.id = case_row.initiator_mission_id
      where case_row.id = p_case_id
        and mission.case_id = case_row.id
        and mission.status <> 'failed'
        and mission.provider_message_id = case_row.provider_message_id
    );
  end if;

  select case_row.metadata -> 'send_confirmation' into v_confirmation
  from public.information_agent_cases case_row
  -- L'envoi marque la demande, puis le dossier : entre les deux, il appliquera lui-même la confirmation.
  where case_row.id = p_case_id and case_row.provider_message_id is null and case_row.status <> 'sending'
  for update;
  if v_confirmation is null then
    return false;
  end if;
  -- Même marque que markInformationAgentCaseDelivery (src/lib/information-agent-inbound/case-delivery.ts).
  if v_confirmation ->> 'event_type' = 'email.delivered' then
    v_delivery := pg_catalog.jsonb_build_object(
      'delivery', pg_catalog.jsonb_build_object('status', 'delivered', 'at', v_confirmation ->> 'event_at')
    );
  end if;

  update public.information_agent_missions mission
  set status = 'sent',
      sent_at = (v_confirmation ->> 'sent_at')::timestamptz,
      provider_message_id = v_confirmation ->> 'provider_message_id',
      failure_reason = null,
      metadata = (mission.metadata - 'send_outcome') || v_delivery
  where mission.id = v_mission_id;

  -- Une réponse a pu faire avancer le dossier : seul un dossier en échec redevient « envoyé ».
  update public.information_agent_cases case_row
  set status = case when case_row.status = 'failed' then 'sent' else case_row.status end,
      sent_at = (v_confirmation ->> 'sent_at')::timestamptz,
      provider_message_id = v_confirmation ->> 'provider_message_id',
      failure_reason = null,
      metadata = (case_row.metadata - 'send_confirmation') || v_delivery
  where case_row.id = p_case_id;
  return true;
exception
  -- Destinataire opposé ou adresse en rebond définitif depuis l'envoi : la garde des demandes refuse, une personne décide.
  when check_violation then
    return false;
end;
$$;

revoke all on function public.settle_information_agent_unverified_send(uuid) from public, anon, authenticated;
grant execute on function public.settle_information_agent_unverified_send(uuid) to service_role;

comment on function public.settle_information_agent_unverified_send(uuid) is
  'Passe en « envoyée » la demande « à vérifier » de ce dossier si Resend a déjà confirmé son message (identifiant, date et évènement gardés sur le dossier). Vrai si la demande est confirmée, maintenant ou déjà. Rôle de service seul.';

-- 2. Réception --------------------------------------------------------------------------------------------------------
create function public.confirm_information_agent_send(
  p_case_id uuid,
  p_recipient_email text,
  p_provider_message_id text,
  p_sent_at timestamptz,
  p_event_type text,
  p_event_at timestamptz
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(btrim(p_provider_message_id), '') = '' or char_length(p_provider_message_id) > 200 or p_sent_at is null
    or p_event_at is null or coalesce(p_event_type, '') not in ('email.sent', 'email.delivered') then
    raise exception using errcode = '22023', message = 'Invalid send confirmation.';
  end if;
  -- Même ordre de verrous que l'approbation : les demandes, puis le dossier.
  perform 1 from public.information_agent_missions mission where mission.case_id = p_case_id order by mission.id for update;
  -- L'envoi est encore en cours, ou son résultat est inconnu : dans tout autre état, il n'y a rien à confirmer.
  update public.information_agent_cases case_row
  set metadata = case_row.metadata || pg_catalog.jsonb_build_object(
    'send_confirmation',
    case
      -- « Parti » reçu après « remis » ne l'efface pas.
      when p_event_type = 'email.sent'
        and case_row.metadata #>> '{send_confirmation,event_type}' = 'email.delivered'
        and case_row.metadata #>> '{send_confirmation,provider_message_id}' = btrim(p_provider_message_id)
      then case_row.metadata -> 'send_confirmation'
      else pg_catalog.jsonb_build_object(
        'provider_message_id', btrim(p_provider_message_id),
        'sent_at', least(p_sent_at, pg_catalog.statement_timestamp()),
        'event_type', p_event_type,
        'event_at', pg_catalog.to_char(p_event_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    end
  )
  where case_row.id = p_case_id
    and case_row.status in ('sending', 'failed')
    and case_row.provider_message_id is null
    and case_row.normalized_recipient_email = lower(btrim(p_recipient_email));
  if not found then
    return false;
  end if;
  return public.settle_information_agent_unverified_send(p_case_id);
end;
$$;

revoke all on function public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz) from public, anon, authenticated;
grant execute on function public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz) to service_role;

comment on function public.confirm_information_agent_send(uuid, text, text, timestamptz, text, timestamptz) is
  'Resend annonce que le message de ce dossier est parti ou remis : garde son identifiant, sa date et l''évènement, puis confirme la demande « à vérifier ». Sans effet si le destinataire ne concorde pas ou si l''envoi est déjà enregistré. Vrai si la demande a changé. Rôle de service seul.';

notify pgrst, 'reload schema';

commit;
