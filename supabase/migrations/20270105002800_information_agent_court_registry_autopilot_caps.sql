begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- DÉPLOIEMENT : appliquer les migrations AVANT le code.
-- Envoi automatique aux greffes du référentiel : plafonds garantis par la base.
--
-- app_private.guard_information_agent_mission_contact : reprise EN ENTIER de sa définition de 20261110230000. Seul
-- ajout : une demande au greffe (metadata.address_origin = 'court_registry_fallback') qui passe en « sending » prend un
-- verrou commun à tous les greffes, puis est refusée
--   * si un autre message est parti au même tribunal depuis moins de 7 jours et que l'un des deux est automatique ;
--   * si elle est automatique et que trois messages sont déjà partis aux greffes ce jour (heure de Paris).
-- Les envois manuels comptent toujours ; entre eux, ils gardent leurs seules limites (court-registry.ts). Tant que le
-- pilote n'écrit pas aux greffes, rien ne change.
-- RÈGLE LIÉE : mêmes valeurs dans src/lib/information-agent/autopilot-rules.ts (AUTOPILOT_COURT_REGISTRY_WEEK_CAP et
-- AUTOPILOT_RECIPIENT_TYPE_DAY_CAP) ; même définition d'un envoi parti que information_agent_autopilot_stats.
--
-- Retour arrière, par une nouvelle migration : reprendre la fonction de 20261110230000.

create or replace function app_private.guard_information_agent_mission_contact()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  should_check boolean;
  v_automatic boolean := coalesce(new.metadata ->> 'trigger' = 'autopilot', false);
  v_court text;
  v_now timestamptz;
begin
  if (tg_op = 'INSERT' or new.recipient_email is distinct from old.recipient_email)
     and not app_private.information_agent_email_is_valid(new.recipient_email) then
    raise exception using
      errcode = '23514',
      message = 'Aucune adresse email de contact : l''agent ne peut pas écrire.';
  end if;

  if tg_op = 'INSERT' then
    should_check := true;
  else
    should_check := old.status not in ('sending', 'sent')
      or new.recipient_email is distinct from old.recipient_email
      or new.recipient_identity_keys is distinct from old.recipient_identity_keys
      or new.sale_id is distinct from old.sale_id;
  end if;

  if new.status in ('sending', 'sent')
     and should_check
     and (
       app_private.information_agent_contact_is_blocked(new.sale_id, new.recipient_email)
       or app_private.information_agent_identity_is_blocked(new.recipient_identity_keys)
     ) then
    raise exception using
      errcode = '23514',
      message = 'Information-agent contact is opposed or permanently bounced.';
  end if;

  if new.status = 'sending'
     and (tg_op = 'INSERT' or old.status is distinct from 'sending')
     and new.metadata ->> 'trigger' = 'autopilot'
     and coalesce(
       (select settings.mode from public.information_agent_autopilot_settings settings where settings.singleton),
       'off'
     ) <> 'live' then
    raise exception using
      errcode = '23514',
      message = 'Autopilot send refused: the autopilot is not in live mode.';
  end if;

  if new.status = 'sending'
     and (tg_op = 'INSERT' or old.status is distinct from 'sending')
     and new.metadata ->> 'address_origin' = 'court_registry_fallback' then
    v_court := new.metadata #>> '{court_registry_fallback,court_code}';
    if v_automatic and v_court is null then
      raise exception using errcode = '23514', message = 'Court registry send refused: unknown court.';
    end if;
    -- Un seul verrou pour tous les greffes : le plafond du jour leur est commun.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('information-agent:court-registry-send', 0)
    );
    -- Heure lue APRÈS le verrou : celle de l'instruction peut dater d'avant l'attente.
    v_now := pg_catalog.clock_timestamp();
    if exists (
      select 1 from public.information_agent_missions sent
      where sent.id <> new.id
        and sent.approved_at > v_now - interval '7 days'
        and sent.metadata ->> 'address_origin' = 'court_registry_fallback'
        and sent.metadata #>> '{court_registry_fallback,court_code}' = v_court
        and (v_automatic or sent.metadata ->> 'trigger' = 'autopilot')
        and (
          sent.status in ('approved', 'sending', 'sent', 'replied', 'review', 'completed')
          or (sent.status = 'failed' and sent.metadata ->> 'send_outcome' = 'unverified')
        )
    ) then
      raise exception using
        errcode = '23514',
        message = 'Court registry send refused: this court was already contacted within 7 days.';
    end if;
    if v_automatic and (
      select pg_catalog.count(*) from public.information_agent_missions sent
      where sent.id <> new.id
        and sent.approved_at >= pg_catalog.date_trunc('day', v_now at time zone 'Europe/Paris') at time zone 'Europe/Paris'
        and sent.metadata ->> 'address_origin' = 'court_registry_fallback'
        and (
          sent.status in ('approved', 'sending', 'sent', 'replied', 'review', 'completed')
          or (sent.status = 'failed' and sent.metadata ->> 'send_outcome' = 'unverified')
        )
    ) >= 3 then
      raise exception using
        errcode = '23514',
        message = 'Court registry send refused: daily limit reached.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function app_private.guard_information_agent_mission_contact()
from public, anon, authenticated;

commit;
