-- Pilote de l'agent d'information : ouvrir la prochaine étape, une seule par lancement.
--
-- N'est pas une réparation : ce fichier allume un réglage de public.information_agent_autopilot_settings, ce qu'une migration
-- n'a pas le droit de faire. Ordre fixe, dans la table steps ci-dessous. Mode d'emploi, et ce qu'il faut regarder entre deux
-- étapes : docs/runbooks/information-agent.md, « Ouvrir les destinataires l'un après l'autre ».
--
-- Par défaut, le fichier CONTRÔLE et n'écrit rien (la transaction est annulée) :
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270105100100_open_next_information_agent_step.sql
-- Application, après lecture du contrôle : la même commande avec -v apply=1
--
-- JOURNAL PUBLIC : état des étapes, mode du pilote, motif de refus pris dans une liste fermée, date de la dernière ouverture.
-- Jamais un nom, une adresse ni un nombre d'envois.
--
-- REFUS (P0001, rien n'est écrit) : pilote hors du mode réel, arrêté ou en pause ; ou réglage que le pilote a fermé lui-même
-- et que personne n'a rouvert. Celui-là se rouvre à l'écran, par un administrateur, motif à l'appui.
--
-- OUVRIR NE SUFFIT PAS À ENVOYER : les conditions propres à un type (texte approuvé, version de la politique de
-- confidentialité) restent contrôlées par le code à chaque passage. L'ordre de la file (étape 1), lui, change aussitôt.
--
-- Un réglage dont la colonne n'existe pas encore est signalé et passé. Relancé quand tout est ouvert, le fichier n'écrit rien.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
set local statement_timeout = '1min';

-- « for update » : ni le pilote ni un administrateur ne change un réglage entre le contrôle et l'ouverture.
-- En jsonb : une colonne absente se lit comme une valeur nulle.
create temporary table pilot on commit drop as
select to_jsonb(setting) as settings
  from public.information_agent_autopilot_settings setting
 where setting.singleton
   for update;

-- Vrai : ouvert ; faux : fermé ; nul : ces valeurs ne parlent pas de ce réglage.
create or replace function pg_temp.step_is_open(p_settings jsonb, p_setting text, p_recipient_type text) returns boolean
language sql immutable as $$
  select case when p_recipient_type is null
    then (p_settings ->> p_setting)::boolean
    else p_settings -> p_setting ? p_recipient_type
  end
$$;

create temporary table steps on commit drop as
select step.*,
       pg_temp.step_is_open(pilot.settings, step.setting, step.recipient_type) as is_open,
       -- Le système n'a pas d'auteur au journal : une fermeture sans auteur vient du pilote.
       exists (
         select 1 from public.information_agent_autopilot_events event
          where event.kind = 'settings_changed' and event.actor is null
            and pg_temp.step_is_open(event.before_values, step.setting, step.recipient_type)
            and not pg_temp.step_is_open(event.after_values, step.setting, step.recipient_type)
       ) as was_closed_by_pilot
  from pilot
 cross join (values
    (1, 'prioritise_buyer_sales', null, 'ventes débloquées ou suivies d''abord'),
    (2, 'autopilot_recipient_types', 'state_service', 'services de l''État'),
    (3, 'autopilot_recipient_types', 'sale_organizer', 'organisateurs de vente'),
    (4, 'autopilot_recipient_types', 'notary', 'notaires'),
    (5, 'autopilot_recipient_types', 'judicial_officer', 'commissaires de justice'),
    (6, 'allow_searched_addresses', null, 'adresses retrouvées par recherche'),
    (7, 'autopilot_recipient_types', 'court_registry', 'greffes des tribunaux')
  ) as step (position, setting, recipient_type, label);

create temporary table decision on commit drop as
select next_step.*,
       case
         when next_step.position is null then null
         when pilot.settings ->> 'auto_stopped_at' is not null then 'pilote arrêté'
         when pilot.settings ->> 'mode' is distinct from 'live' then 'pilote hors du mode réel'
         when pilot.settings ->> 'technical_pause_at' is not null
           or (pilot.settings ->> 'paused_until')::timestamptz > statement_timestamp() then 'pilote en pause'
         when exists (select 1 from steps where not is_open and was_closed_by_pilot)
           then 'réglage fermé par le pilote, à rouvrir à l''écran'
       end as refusal
  from pilot
  left join lateral (
    select position, setting, recipient_type, label from steps where not is_open order by position limit 1
  ) next_step on true;

select position as etape, label as reglage,
       case
         when is_open then 'ouverte'
         when is_open is null then 'passée : réglage absent de la base'
         when was_closed_by_pilot then 'fermée par le pilote'
         else 'fermée'
       end as etat
  from steps
 order by position;

select pilot.settings ->> 'mode' as mode_du_pilote,
       coalesce(decision.label, 'aucune : rien à ouvrir') as prochaine_etape,
       coalesce(decision.refusal, 'aucun') as refus,
       coalesce((
         select to_char(max(event.at) at time zone 'Europe/Paris', 'YYYY-MM-DD')
           from public.information_agent_autopilot_events event
          where event.action = 'open_next_step'
       ), 'aucune') as derniere_ouverture
  from pilot cross join decision;

\if :apply
  do $open$
  declare
    v_step record;
    v_before jsonb;
    v_after jsonb;
    -- Ce que le journal des réglages ne reprend pas, comme update_information_agent_autopilot_settings.
    c_not_logged constant text[] := array[
      'singleton', 'updated_by', 'updated_at', 'aipd_attested_at', 'aipd_version', 'simulation_started_at',
      'paused_until', 'auto_stopped_at', 'auto_stop_reason', 'mode'
    ];
  begin
    select * into strict v_step from decision;
    if v_step.position is null then
      return;
    end if;
    if v_step.refusal is not null then
      raise exception 'Ouverture refusée (%) : rien n''est écrit.', v_step.refusal;
    end if;

    select settings into strict v_before from pilot;
    -- Une colonne absente ne gêne pas : PL/pgSQL n'analyse que la branche exécutée.
    if v_step.setting = 'prioritise_buyer_sales' then
      update public.information_agent_autopilot_settings
         set prioritise_buyer_sales = true, updated_at = statement_timestamp() where singleton;
    elsif v_step.setting = 'allow_searched_addresses' then
      update public.information_agent_autopilot_settings
         set allow_searched_addresses = true, updated_at = statement_timestamp() where singleton;
    else
      -- Ordre canonique des types : celui de update_information_agent_autopilot_settings.
      update public.information_agent_autopilot_settings setting
         set autopilot_recipient_types = array(
               select known.recipient_type
                 from unnest(array['lawyer', 'notary', 'state_service', 'judicial_officer', 'sale_organizer', 'court_registry'])
                   with ordinality as known (recipient_type, rank)
                where known.recipient_type = any (setting.autopilot_recipient_types)
                   or known.recipient_type = v_step.recipient_type
                order by known.rank
             ),
             updated_at = statement_timestamp()
       where setting.singleton;
    end if;
    select to_jsonb(setting) into strict v_after
      from public.information_agent_autopilot_settings setting where setting.singleton;

    perform app_private.autopilot_log_event(
      'settings_changed', null, 'open_next_step', v_before - c_not_logged, v_after - c_not_logged,
      'Ouverture par étapes, lancée par le propriétaire : ' || v_step.label, null, '{}'::jsonb
    );
  end;
  $open$;

  select coalesce(label, 'aucune : rien à ouvrir') as etape_ouverte from decision;
  commit;
  \echo Application terminee : une etape au plus par lancement.
\else
  rollback;
  \echo Controle seulement : relancer avec -v apply=1 pour ouvrir la prochaine etape.
\endif

-- RETOUR ARRIÈRE : Administration, Agent IA, Pilote, « Réglages du pilote » : décocher le réglage, motif à l'appui. L'étape 1
-- n'a pas de case :
--   update public.information_agent_autopilot_settings set prioritise_buyer_sales = false where singleton;
-- Une étape refermée par un administrateur redevient la prochaine : ne pas relancer l'application tant qu'elle doit rester fermée.
