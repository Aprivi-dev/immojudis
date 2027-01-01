begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- DÉPLOIEMENT : appliquer les migrations AVANT le code.
-- Pilote automatique de l'agent d'information : types de destinataires auxquels il peut écrire.
--
--   1. public.information_agent_autopilot_settings.autopilot_recipient_types : types ouverts. Par défaut, l'avocat
--      poursuivant seul : rien ne change à l'application de cette migration. La contrainte n'admet que les six types
--      connus, sans doublon ni valeur nulle, et l'avocat toujours présent (pour tout arrêter : l'arrêt du pilote).
--      RÈGLE LIÉE : mêmes valeurs que INFORMATION_AGENT_QUESTION_AUDIENCES
--      (src/lib/information-agent/recipient-questions.ts) ; les deux changent ensemble.
--   2. public.update_information_agent_autopilot_settings : reprise EN ENTIER de sa définition de 20261110230000, avec
--      la clé autopilot_recipient_types et la fermeture de l'alerte ci-dessous ; mêmes droits.
--   3. public.suspend_information_agent_autopilot_recipient_type (service_role) : retire un type après une réponse
--      « mauvais destinataire », sans arrêter le pilote ; journalise et ouvre l'alerte critique
--      information_agent.autopilot.recipient_type_suspended, refermée quand un administrateur enregistre les types.
--
-- Verrous : ACCESS EXCLUSIVE bref sur public.information_agent_autopilot_settings (une ligne).
--
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : reprendre la fonction de 20261110230000, puis
--   drop function public.suspend_information_agent_autopilot_recipient_type(text, text, jsonb);
--   alter table public.information_agent_autopilot_settings drop column autopilot_recipient_types;

-- 1. Réglage ------------------------------------------------------------------------------------------------------
alter table public.information_agent_autopilot_settings
  add column if not exists autopilot_recipient_types text[] not null default '{lawyer}'::text[];

alter table public.information_agent_autopilot_settings
  drop constraint if exists information_agent_autopilot_settings_recipient_types_check;
alter table public.information_agent_autopilot_settings
  add constraint information_agent_autopilot_settings_recipient_types_check check (
    autopilot_recipient_types @> array['lawyer']
    -- Une valeur nulle n'est contenue dans aucune liste.
    and autopilot_recipient_types <@ array['lawyer', 'notary', 'state_service', 'judicial_officer', 'sale_organizer', 'other']
    -- Autant d'éléments que de types présents : aucun doublon.
    and pg_catalog.cardinality(autopilot_recipient_types) =
      (autopilot_recipient_types @> array['lawyer'])::integer +
      (autopilot_recipient_types @> array['notary'])::integer +
      (autopilot_recipient_types @> array['state_service'])::integer +
      (autopilot_recipient_types @> array['judicial_officer'])::integer +
      (autopilot_recipient_types @> array['sale_organizer'])::integer +
      (autopilot_recipient_types @> array['other'])::integer
  );

comment on column public.information_agent_autopilot_settings.autopilot_recipient_types is
  'Types de destinataires auxquels le pilote peut écrire. L''avocat poursuivant (lawyer) est toujours présent.';

comment on table public.information_agent_autopilot_exclusions is
  'Destinataires à ne plus traiter en automatique (mauvais destinataire) : clés d''identité professionnelle de l''agent, ou adresse exacte (address|…) quand aucune personne n''est identifiée. Ils repassent en validation manuelle. Conservation : 24 mois.';

-- 2. RPC d'administration -----------------------------------------------------------------------------------------
create or replace function public.update_information_agent_autopilot_settings(p_changes jsonb, p_reason text)
returns public.information_agent_autopilot_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.information_agent_autopilot_settings%rowtype;
  v_after public.information_agent_autopilot_settings%rowtype;
  v_actor uuid := (select auth.uid());
  v_key text;
  v_allowed text[] := array['cap_total_override', 'allow_licitor_decoded', 'art14_rule_enabled', 'art14_max_age_days', 'acting_admin_id', 'autopilot_recipient_types'];
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Admin access required.';
  end if;
  if p_reason is null or pg_catalog.char_length(pg_catalog.btrim(p_reason)) < 8 then
    raise exception using errcode = '22023', message = 'Motif obligatoire (8 caractères au moins).';
  end if;
  if p_changes is null or pg_catalog.jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    raise exception using errcode = '22023', message = 'Aucun réglage à modifier.';
  end if;
  for v_key in select pg_catalog.jsonb_object_keys(p_changes) loop
    if not (v_key = any (v_allowed)) then
      raise exception using errcode = '22023', message = 'Réglage inconnu : ' || v_key;
    end if;
  end loop;
  if p_changes ? 'acting_admin_id'
     and not exists (
       select 1 from public.user_profiles profile
       where profile.user_id = nullif(p_changes ->> 'acting_admin_id', '')::uuid and profile.user_role = 'admin'
     ) then
    raise exception using errcode = '22023', message = 'L''administrateur d''exécution doit être un administrateur.';
  end if;

  if p_changes ? 'autopilot_recipient_types'
     and pg_catalog.jsonb_typeof(p_changes -> 'autopilot_recipient_types') <> 'array' then
    raise exception using errcode = '22023', message = 'Les types de destinataires doivent être une liste.';
  end if;

  select * into v_before from public.information_agent_autopilot_settings where singleton for update;

  update public.information_agent_autopilot_settings s
  set cap_total_override = case when p_changes ? 'cap_total_override'
        then nullif(p_changes ->> 'cap_total_override', '')::integer else s.cap_total_override end,
      allow_licitor_decoded = case when p_changes ? 'allow_licitor_decoded'
        then (p_changes ->> 'allow_licitor_decoded')::boolean else s.allow_licitor_decoded end,
      art14_rule_enabled = case when p_changes ? 'art14_rule_enabled'
        then (p_changes ->> 'art14_rule_enabled')::boolean else s.art14_rule_enabled end,
      art14_max_age_days = case when p_changes ? 'art14_max_age_days'
        then (p_changes ->> 'art14_max_age_days')::integer else s.art14_max_age_days end,
      acting_admin_id = case when p_changes ? 'acting_admin_id'
        then nullif(p_changes ->> 'acting_admin_id', '')::uuid else s.acting_admin_id end,
      autopilot_recipient_types = case when p_changes ? 'autopilot_recipient_types'
        then array(select pg_catalog.jsonb_array_elements_text(p_changes -> 'autopilot_recipient_types'))
        else s.autopilot_recipient_types end,
      updated_by = v_actor,
      updated_at = pg_catalog.statement_timestamp()
  where s.singleton
  returning * into v_after;

  perform app_private.autopilot_log_event(
    'settings_changed', v_actor, 'update_settings',
    pg_catalog.to_jsonb(v_before) - 'singleton' - 'updated_by' - 'updated_at' - 'aipd_attested_at' - 'aipd_version'
      - 'simulation_started_at' - 'paused_until' - 'auto_stopped_at' - 'auto_stop_reason' - 'mode',
    pg_catalog.to_jsonb(v_after) - 'singleton' - 'updated_by' - 'updated_at' - 'aipd_attested_at' - 'aipd_version'
      - 'simulation_started_at' - 'paused_until' - 'auto_stopped_at' - 'auto_stop_reason' - 'mode',
    p_reason, null, '{}'::jsonb
  );

  -- Décision d'un administrateur sur les types : l'alerte d'un type retiré par le pilote se referme tout de suite. Le
  -- premier appel date l'accalmie de deux heures, le second constate qu'elle est écoulée.
  if p_changes ? 'autopilot_recipient_types' then
    perform app_private.sync_operational_alert(
      'information_agent.autopilot.recipient_type_suspended', 'cron', 'critical', '{}'::jsonb, false,
      pg_catalog.statement_timestamp() - interval '2 hours'
    );
    perform app_private.sync_operational_alert(
      'information_agent.autopilot.recipient_type_suspended', 'cron', 'critical', '{}'::jsonb, false,
      pg_catalog.statement_timestamp()
    );
  end if;
  return v_after;
end;
$$;

revoke all on function public.update_information_agent_autopilot_settings(jsonb, text) from public, anon, authenticated;
grant execute on function public.update_information_agent_autopilot_settings(jsonb, text) to authenticated, service_role;

-- 3. RPC de service -----------------------------------------------------------------------------------------------
create or replace function public.suspend_information_agent_autopilot_recipient_type(
  p_recipient_type text,
  p_reason text,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before text[];
  v_after text[];
  v_now timestamptz := pg_catalog.statement_timestamp();
begin
  -- L'avocat ne se suspend pas : pour lui, le pilote s'arrête (record_information_agent_autopilot_auto_stop).
  if p_recipient_type is null
     or p_recipient_type not in ('notary', 'state_service', 'judicial_officer', 'sale_organizer', 'other') then
    raise exception using errcode = '22023', message = 'Type de destinataire inconnu ou non suspensif.';
  end if;
  if p_reason is null or p_reason !~ '^[a-z0-9_]{8,80}$' then
    raise exception using errcode = '22023', message = 'Code de motif invalide.';
  end if;
  select autopilot_recipient_types into v_before
  from public.information_agent_autopilot_settings where singleton for update;
  update public.information_agent_autopilot_settings
  set autopilot_recipient_types = pg_catalog.array_remove(autopilot_recipient_types, p_recipient_type),
      updated_at = v_now
  where singleton
  returning autopilot_recipient_types into v_after;
  perform app_private.sync_operational_alert(
    'information_agent.autopilot.recipient_type_suspended', 'cron', 'critical',
    pg_catalog.jsonb_build_object('reason', p_reason, 'recipient_type', p_recipient_type), true, v_now
  );
  perform app_private.autopilot_log_event(
    'settings_changed', null, 'suspend_recipient_type',
    pg_catalog.jsonb_build_object('autopilot_recipient_types', v_before),
    pg_catalog.jsonb_build_object('autopilot_recipient_types', v_after),
    p_reason, null,
    coalesce(p_details, '{}'::jsonb) || pg_catalog.jsonb_build_object('recipient_type', p_recipient_type)
  );
end;
$$;

revoke all on function public.suspend_information_agent_autopilot_recipient_type(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.suspend_information_agent_autopilot_recipient_type(text, text, jsonb) to service_role;

commit;
