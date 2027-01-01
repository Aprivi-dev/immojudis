begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Pilote automatique de l'agent d'information : adresses que l'agent retrouve lui-même.
--
-- Quand l'annonce ne donne aucune adresse, l'agent cherche celle de l'avocat poursuivant dans une autre annonce du même
-- avocat ou sur le site de son cabinet (src/lib/information-agent/autopilot-address-search.ts), puis peut lui écrire.
--
--   1. allow_searched_addresses : réglage FERMÉ par défaut. Rien ne change à l'application de cette migration.
--   2. update_information_agent_autopilot_settings : reprise EN ENTIER de 20270105002500, avec cette clé et la fermeture
--      de l'alerte du 3 ; mêmes droits.
--   3. close_information_agent_autopilot_searched_addresses (service_role) : ferme ce seul réglage après un « mauvais
--      destinataire » ou un rebond définitif ; journal et alerte critique, refermée par la décision d'un administrateur.
--      Un dossier déjà traité pour ce motif ne referme pas un réglage rouvert depuis.
--   4. Journal : évènement « address_search », une ligne par vente cherchée (vente, code du résultat, empreinte des sites
--      qui ont refusé la lecture ; ni nom, ni adresse, ni contenu). C'est aussi la mémoire de la recherche.
--   5. Première collecte (article 14) : une adresse retrouvée pour une vente n'a pas été collectée avec cette vente, mais
--      le jour de la recherche. Toute autre annonce en base qui la cite compte toujours, à sa propre date.
--
-- DÉPLOIEMENT : appliquer AVANT le code. Le code précédent fonctionne sur cette base.
-- Verrous : ACCESS EXCLUSIVE bref sur les réglages (une ligne) et sur le journal (contrainte validée, petite table).
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : reprendre les fonctions de 20270105002500,
-- 20261110230000 et 20270104230100, puis supprimer la colonne et les deux fonctions créées ici ; la contrainte peut rester.

-- 1. Réglage ----------------------------------------------------------------------------------------------------------
alter table public.information_agent_autopilot_settings
  add column if not exists allow_searched_addresses boolean not null default false;

comment on column public.information_agent_autopilot_settings.allow_searched_addresses is
  'Le pilote peut chercher l''adresse d''un avocat (autre annonce du même avocat, site de son cabinet) et lui écrire.';

-- 2. RPC d'administration ---------------------------------------------------------------------------------------------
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
  v_allowed text[] := array['cap_total_override', 'allow_licitor_decoded', 'art14_rule_enabled', 'art14_max_age_days', 'acting_admin_id', 'autopilot_recipient_types', 'allow_searched_addresses'];
  v_types jsonb := p_changes -> 'autopilot_recipient_types';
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

  if p_changes ? 'autopilot_recipient_types' then
    if pg_catalog.jsonb_typeof(v_types) <> 'object' or v_types = '{}'::jsonb then
      raise exception using errcode = '22023', message = 'Types de destinataires : un objet {type: vrai ou faux} est attendu.';
    end if;
    -- L'avocat ne se ferme pas : il n'est pas dans la liste.
    if exists (
      select 1 from pg_catalog.jsonb_each(v_types) as change(recipient_type, is_open)
      where change.recipient_type not in ('notary', 'state_service', 'judicial_officer', 'sale_organizer', 'court_registry')
        or pg_catalog.jsonb_typeof(change.is_open) <> 'boolean'
    ) then
      raise exception using errcode = '22023', message = 'Type de destinataire inconnu ou non réglable, ou valeur autre que vrai ou faux.';
    end if;
  end if;

  select * into v_before from public.information_agent_autopilot_settings where singleton for update;

  update public.information_agent_autopilot_settings s
  set cap_total_override = case when p_changes ? 'cap_total_override'
        then nullif(p_changes ->> 'cap_total_override', '')::integer else s.cap_total_override end,
      allow_licitor_decoded = case when p_changes ? 'allow_licitor_decoded'
        then (p_changes ->> 'allow_licitor_decoded')::boolean else s.allow_licitor_decoded end,
      allow_searched_addresses = case when p_changes ? 'allow_searched_addresses'
        then (p_changes ->> 'allow_searched_addresses')::boolean else s.allow_searched_addresses end,
      art14_rule_enabled = case when p_changes ? 'art14_rule_enabled'
        then (p_changes ->> 'art14_rule_enabled')::boolean else s.art14_rule_enabled end,
      art14_max_age_days = case when p_changes ? 'art14_max_age_days'
        then (p_changes ->> 'art14_max_age_days')::integer else s.art14_max_age_days end,
      acting_admin_id = case when p_changes ? 'acting_admin_id'
        then nullif(p_changes ->> 'acting_admin_id', '')::uuid else s.acting_admin_id end,
      autopilot_recipient_types = array(
        select known.recipient_type
        from pg_catalog.unnest(array['lawyer', 'notary', 'state_service', 'judicial_officer', 'sale_organizer', 'court_registry'])
          with ordinality as known(recipient_type, rank)
        where coalesce(
          (v_types ->> known.recipient_type)::boolean,
          known.recipient_type = any (s.autopilot_recipient_types)
        )
        order by known.rank
      ),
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

  -- Décision d'un administrateur sur un type : l'alerte de ce type se referme tout de suite. Le premier appel date
  -- l'accalmie de deux heures, le second constate qu'elle est écoulée.
  if v_types is not null then
    for v_key in select pg_catalog.jsonb_object_keys(v_types) loop
      perform app_private.sync_operational_alert(
        'information_agent.autopilot.recipient_type_suspended.' || v_key, 'cron', 'critical', '{}'::jsonb, false,
        pg_catalog.statement_timestamp() - interval '2 hours'
      );
      perform app_private.sync_operational_alert(
        'information_agent.autopilot.recipient_type_suspended.' || v_key, 'cron', 'critical', '{}'::jsonb, false,
        pg_catalog.statement_timestamp()
      );
    end loop;
  end if;
  -- Même règle pour les adresses retrouvées par recherche.
  if p_changes ? 'allow_searched_addresses' then
    perform app_private.sync_operational_alert(
      'information_agent.autopilot.searched_addresses_closed', 'cron', 'critical', '{}'::jsonb, false,
      pg_catalog.statement_timestamp() - interval '2 hours'
    );
    perform app_private.sync_operational_alert(
      'information_agent.autopilot.searched_addresses_closed', 'cron', 'critical', '{}'::jsonb, false,
      pg_catalog.statement_timestamp()
    );
  end if;
  return v_after;
end;
$$;

revoke all on function public.update_information_agent_autopilot_settings(jsonb, text) from public, anon, authenticated;
grant execute on function public.update_information_agent_autopilot_settings(jsonb, text) to authenticated, service_role;

-- 3. RPC de service ---------------------------------------------------------------------------------------------------
create or replace function public.close_information_agent_autopilot_searched_addresses(
  p_reason text,
  p_case_id uuid,
  p_source text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open boolean;
  v_now timestamptz := pg_catalog.statement_timestamp();
begin
  if p_reason is null or p_reason !~ '^[a-z0-9_]{8,80}$' then
    raise exception using errcode = '22023', message = 'Code de motif invalide.';
  end if;
  if p_case_id is null then
    raise exception using errcode = '22023', message = 'Dossier obligatoire.';
  end if;
  select allow_searched_addresses into v_open
  from public.information_agent_autopilot_settings where singleton for update;
  if exists (
    select 1 from public.information_agent_autopilot_events event
    where event.kind = 'settings_changed' and event.action = 'close_searched_addresses'
      and event.reason = p_reason and event.details ->> 'caseId' = p_case_id::text
  ) then
    return false;
  end if;
  if v_open then
    update public.information_agent_autopilot_settings
    set allow_searched_addresses = false, updated_at = v_now
    where singleton;
    perform app_private.sync_operational_alert(
      'information_agent.autopilot.searched_addresses_closed', 'cron', 'critical',
      pg_catalog.jsonb_build_object('reason', p_reason), true, v_now
    );
  end if;
  perform app_private.autopilot_log_event(
    'settings_changed', null, 'close_searched_addresses',
    pg_catalog.jsonb_build_object('allow_searched_addresses', v_open),
    pg_catalog.jsonb_build_object('allow_searched_addresses', false),
    p_reason, null, pg_catalog.jsonb_build_object('caseId', p_case_id, 'source', p_source, 'removed', v_open)
  );
  return v_open;
end;
$$;

revoke all on function public.close_information_agent_autopilot_searched_addresses(text, uuid, text) from public, anon, authenticated;
grant execute on function public.close_information_agent_autopilot_searched_addresses(text, uuid, text) to service_role;

-- 4. Journal ----------------------------------------------------------------------------------------------------------
alter table public.information_agent_autopilot_events
  drop constraint information_agent_autopilot_events_kind_check;
alter table public.information_agent_autopilot_events
  add constraint information_agent_autopilot_events_kind_check check (
    kind in (
      'mode_changed', 'settings_changed', 'emergency_stop', 'auto_stop', 'auto_pause', 'auto_resume', 'aipd_attested',
      'run', 'skip', 'would_send', 'sent', 'send_error', 'wrong_recipient', 'address_search'
    )
  );

create or replace function public.record_information_agent_autopilot_event(
  p_kind text,
  p_run_id uuid default null,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_kind not in ('run', 'skip', 'would_send', 'sent', 'send_error', 'wrong_recipient', 'address_search') then
    raise exception using errcode = '22023', message = 'Type d''évènement inconnu.';
  end if;
  perform app_private.autopilot_log_event(p_kind, null, p_kind, null, null, null, p_run_id, p_details);
end;
$$;

revoke all on function public.record_information_agent_autopilot_event(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_information_agent_autopilot_event(text, uuid, jsonb) to service_role;

-- 5. Première collecte ------------------------------------------------------------------------------------------------
create or replace function app_private.information_agent_searched_address(p_email text, p_sale_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.information_agent_contacts contact
    where contact.normalized_email = pg_catalog.lower(pg_catalog.btrim(p_email))
      and contact.scope_sale_id = p_sale_id
      and contact.source_kind in ('other_listing', 'firm_website')
  );
$$;

revoke all on function app_private.information_agent_searched_address(text, uuid) from public, anon, authenticated;
grant execute on function app_private.information_agent_searched_address(text, uuid) to service_role;

create or replace function public.information_agent_first_collected_at(p_email text, p_sale_id uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when pg_catalog.bool_or(citing.collected_at is null) then null
    else least(min(citing.collected_at), app_private.information_agent_recorded_first_collection(p_email))
  end
  from (
    select least(sale.first_seen_at, sale.created_at) as collected_at
    from (select p_sale_id as id) current_sale
    left join public.auction_sales sale on sale.id = current_sale.id
    where not app_private.information_agent_searched_address(p_email, p_sale_id)
    union all
    select least(sale.first_seen_at, sale.created_at)
    from public.auction_sales sale
    where app_private.information_agent_sale_addresses(sale.lawyer_contact, sale.description, sale.raw_payload)
      @> array[pg_catalog.lower(pg_catalog.btrim(p_email))]
  ) citing;
$$;

create or replace function public.information_agent_known_first_collections(p_emails text[], p_sale_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_object_agg(known.email, known.collected_at), '{}'::jsonb)
  from (
    select asked.email,
           least(
             min(least(sale.first_seen_at, sale.created_at)),
             app_private.information_agent_recorded_first_collection(asked.email)
           ) as collected_at
    from rows from (pg_catalog.unnest(p_emails), pg_catalog.unnest(p_sale_ids)) as asked(email, sale_id)
    left join public.auction_sales sale on sale.id = asked.sale_id
      and not app_private.information_agent_searched_address(asked.email, asked.sale_id)
    where asked.email is not null
    group by asked.email
  ) known
  where known.collected_at is not null;
$$;

notify pgrst, 'reload schema';

commit;
