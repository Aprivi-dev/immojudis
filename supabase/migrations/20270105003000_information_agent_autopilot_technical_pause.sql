begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Pilote automatique de l'agent d'information : une panne technique met le pilote en pause au lieu de l'arrêter.
--
-- Règle. Une cause technique (liste fermée de public.halt_information_agent_autopilot, seule définition) garde le mode
-- et l'horloge de simulation ; le pilote reprend seul quand la base constate que la cause a disparu. Toute autre cause,
-- et toute cause inconnue, reste un arrêt complet levé par un administrateur. Au plus une reprise automatique par
-- 7 jours glissants : ensuite, ou après 72 heures de panne, l'arrêt est complet.
--
-- 1. Réglages : cause et début de la pause technique ; tout changement de mode l'efface (déclencheur).
-- 2. Journal : évènements « auto_pause » et « auto_resume », auteur nul (système).
-- 3. Fonctions de service : halt_information_agent_autopilot et review_information_agent_autopilot_technical_pause.
--    Aucune n'écrit le mode « live » ; le passage en réel reste à set_information_agent_autopilot_mode.
-- 4. Compteurs : public.information_agent_autopilot_stats, reprise EN ENTIER de 20261209100100 ; changent seulement le
--    départ des erreurs d'API consécutives et celui des échecs d'envoi sur 24 heures.
--
-- DÉPLOIEMENT : appliquer AVANT le code. L'ancien code continue de fonctionner (arrêt complet, comme avant).
-- Verrous : ACCESS EXCLUSIVE bref sur les réglages (une ligne) et sur le journal (contrainte validée, petite table).
-- RETOUR ARRIÈRE : revenir à l'ancien code, puis vider les deux colonnes ; le reste peut demeurer.

-- 1. Réglages ---------------------------------------------------------------------------------------------------------
alter table public.information_agent_autopilot_settings
  add column technical_pause_reason text,
  add column technical_pause_at timestamptz,
  add constraint information_agent_autopilot_settings_technical_pause_check
    check ((technical_pause_reason is null) = (technical_pause_at is null));

comment on column public.information_agent_autopilot_settings.technical_pause_reason is
  'Cause de la pause technique en cours, nulle sinon. Tant qu''elle est posée, le pilote n''envoie rien ; paused_until est la prochaine date de reprise possible.';

create function app_private.clear_information_agent_autopilot_technical_pause()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.technical_pause_reason := null;
  new.technical_pause_at := null;
  return new;
end;
$$;

revoke all on function app_private.clear_information_agent_autopilot_technical_pause() from public, anon, authenticated;

-- Un arrêt ou une relance, d'un administrateur ou du système, l'emporte toujours sur la reprise automatique.
create trigger information_agent_autopilot_settings_clear_technical_pause
  before update on public.information_agent_autopilot_settings
  for each row when (new.mode is distinct from old.mode)
  execute function app_private.clear_information_agent_autopilot_technical_pause();

-- 2. Journal ----------------------------------------------------------------------------------------------------------
alter table public.information_agent_autopilot_events
  drop constraint information_agent_autopilot_events_kind_check;
alter table public.information_agent_autopilot_events
  add constraint information_agent_autopilot_events_kind_check check (
    kind in (
      'mode_changed', 'settings_changed', 'emergency_stop', 'auto_stop', 'auto_pause', 'auto_resume', 'aipd_attested',
      'run', 'skip', 'would_send', 'sent', 'send_error', 'wrong_recipient'
    )
  );

-- 3. Pause et reprise -------------------------------------------------------------------------------------------------
create function public.halt_information_agent_autopilot(
  p_reason text,
  p_details jsonb,
  p_resume_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.information_agent_autopilot_settings%rowtype;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_resume_at timestamptz;
  -- Seule liste des causes techniques. Une cause absente d'ici demande un humain.
  v_technical boolean := coalesce(p_reason in ('api_errors', 'email_failed', 'unverified_send'), false);
begin
  select * into v_settings from public.information_agent_autopilot_settings where singleton for update;
  -- Même panne vue par un second passage : ni nouvelle pause, ni arrêt.
  if v_technical and v_settings.technical_pause_at is not null then
    return;
  end if;
  if not v_technical
     or v_settings.mode = 'off'
     or p_resume_at is null
     or exists (
       select 1 from public.information_agent_autopilot_events e
       where e.kind = 'auto_resume' and e.at > v_now - interval '7 days'
     ) then
    perform public.record_information_agent_autopilot_auto_stop(p_reason, p_details);
    return;
  end if;

  v_resume_at := greatest(v_now, least(p_resume_at, v_now + interval '7 days'));
  update public.information_agent_autopilot_settings
  set technical_pause_reason = p_reason, technical_pause_at = v_now, paused_until = v_resume_at, updated_at = v_now
  where singleton;
  perform app_private.autopilot_log_event(
    'auto_pause', null, 'pause',
    pg_catalog.jsonb_build_object('mode', v_settings.mode),
    pg_catalog.jsonb_build_object('mode', v_settings.mode, 'paused_until', v_resume_at),
    p_reason, null, coalesce(p_details, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.halt_information_agent_autopilot(text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.halt_information_agent_autopilot(text, jsonb, timestamptz) to service_role;

comment on function public.halt_information_agent_autopilot(text, jsonb, timestamptz) is
  'Le pilote s''interrompt : pause jusqu''à p_resume_at pour une cause technique (liste fermée), arrêt complet (record_information_agent_autopilot_auto_stop) pour toute autre cause ou si une reprise automatique a eu lieu depuis moins de 7 jours. Réservée à service_role.';

create function public.review_information_agent_autopilot_technical_pause()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.information_agent_autopilot_settings%rowtype;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_stats jsonb;
  v_cleared boolean;
begin
  select * into v_settings from public.information_agent_autopilot_settings where singleton for update;
  if v_settings.technical_pause_at is null then
    return 'none';
  end if;

  v_stats := public.information_agent_autopilot_stats(v_now);
  v_cleared := (v_stats ->> 'unverified_open')::integer = 0
    and (v_stats ->> 'stuck_sending')::integer = 0
    -- La simulation n'envoie rien. En réel, une sonde partie et revenue depuis la panne prouve que l'envoi marche.
    and (
      v_settings.mode = 'simulation'
      or exists (
        select 1 from public.information_agent_roundtrip_probes probe
        where probe.sent_at >= v_settings.technical_pause_at and probe.proven_at is not null
      )
    );

  if not v_cleared and v_now >= v_settings.technical_pause_at + interval '72 hours' then
    perform public.record_information_agent_autopilot_auto_stop(
      v_settings.technical_pause_reason, pg_catalog.jsonb_build_object('paused_hours', 72)
    );
    return 'stopped';
  end if;
  if v_settings.paused_until > v_now then
    return 'paused';
  end if;
  if not v_cleared then
    update public.information_agent_autopilot_settings
    set paused_until = v_now + interval '1 hour', updated_at = v_now
    where singleton;
    return 'paused';
  end if;

  -- paused_until garde la fin réelle de la pause : l'alerte du pilote muet ne compte pas ce temps.
  update public.information_agent_autopilot_settings
  set technical_pause_reason = null, technical_pause_at = null, paused_until = v_now, updated_at = v_now
  where singleton;
  perform app_private.autopilot_log_event(
    'auto_resume', null, 'resume',
    pg_catalog.jsonb_build_object('mode', v_settings.mode, 'paused_at', v_settings.technical_pause_at),
    pg_catalog.jsonb_build_object('mode', v_settings.mode),
    v_settings.technical_pause_reason, null, '{}'::jsonb
  );
  return 'resumed';
end;
$$;

revoke all on function public.review_information_agent_autopilot_technical_pause() from public, anon, authenticated;
grant execute on function public.review_information_agent_autopilot_technical_pause() to service_role;

comment on function public.review_information_agent_autopilot_technical_pause() is
  'Pause technique du pilote : reprise si la cause a disparu et que la date est atteinte (resumed), sinon attente (paused) ou, après 72 heures, arrêt complet (stopped) ; none sans pause technique. L''appelant arrête d''abord le pilote si une autre cause est présente. Réservée à service_role.';

-- 4. Compteurs --------------------------------------------------------------------------------------------------------
create or replace function public.information_agent_autopilot_stats(p_now timestamptz default statement_timestamp())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_day_start timestamptz := ((p_now at time zone 'Europe/Paris')::date)::timestamp at time zone 'Europe/Paris';
  v_first timestamptz;
  -- Dernière réactivation journalisée après un arrêt automatique (mode « simulation » ou « live ») ; -infinity : aucune.
  v_reactivated timestamptz;
  -- Départ des signaux techniques : cette réactivation, ou la dernière reprise automatique après une pause technique.
  v_technical_since timestamptz;
  v_result jsonb;
begin
  select min(entry.created_at) into v_first
  from public.email_send_log entry where entry.mode = 'autopilot' and entry.category = 'agent';

  select coalesce(pg_catalog.max(e.at), '-infinity'::timestamptz) into v_reactivated
  from public.information_agent_autopilot_events e
  where e.kind = 'mode_changed' and e.after_values ->> 'mode' in ('simulation', 'live')
    and coalesce((e.before_values ->> 'auto_stopped')::boolean, false);

  select greatest(v_reactivated, pg_catalog.max(e.at)) into v_technical_since
  from public.information_agent_autopilot_events e where e.kind = 'auto_resume';

  with sent as (
    select m.id, m.sale_id, m.approved_at, pg_catalog.lower(pg_catalog.split_part(m.recipient_email, '@', 2)) as domain
    from public.information_agent_missions m
    where m.approved_at is not null
      and m.approved_at >= p_now - interval '8 days'
      and (m.status in ('sending', 'sent', 'replied', 'review', 'completed')
           or (m.status = 'failed' and m.metadata ->> 'send_outcome' = 'unverified'))
  ),
  ap as (
    select entry.status, entry.bounce_type, entry.created_at, entry.last_event_at, entry.to_address
    from public.email_send_log entry where entry.mode = 'autopilot' and entry.category = 'agent'
  ),
  ap_first100 as (select * from ap order by created_at asc limit 100),
  ap_first30 as (select * from ap order by created_at asc limit 30),
  ap_mature as (
    select * from (select * from ap where created_at <= p_now - interval '48 hours' order by created_at desc limit 100) latest
  ),
  manual as (
    select entry.to_address, entry.status, entry.bounce_type
    from public.email_send_log entry
    where entry.mode = 'manual' and entry.category = 'agent'
      -- Adresses de test de Resend, domaines internes et comptes administrateurs écartés ; les compteurs ci-dessous
      -- comptent des destinataires distincts.
      and pg_catalog.split_part(entry.to_address, '@', 2) <> 'resend.dev'
      and not exists (
        select 1 from public.information_agent_internal_domains internal
        where internal.domain = pg_catalog.split_part(entry.to_address, '@', 2)
      )
      and not exists (
        select 1 from public.user_profiles profile
        where profile.user_role = 'admin' and pg_catalog.lower(profile.email) = entry.to_address
      )
  )
  select pg_catalog.jsonb_build_object(
    'sent_today_total', (select pg_catalog.count(*) from sent where approved_at >= v_day_start),
    'sent_last_hour_total', (select pg_catalog.count(*) from sent where approved_at >= p_now - interval '1 hour'),
    'last_send_at', (select pg_catalog.max(approved_at) from sent),
    'today_by_domain', (select coalesce(pg_catalog.jsonb_object_agg(domain, n), '{}'::jsonb)
      from (select domain, pg_catalog.count(*) as n from sent where approved_at >= v_day_start group by domain) d),
    'week_by_domain', (select coalesce(pg_catalog.jsonb_object_agg(domain, n), '{}'::jsonb)
      from (select domain, pg_catalog.count(*) as n from sent where approved_at >= p_now - interval '7 days' group by domain) d),
    'today_by_court', (select coalesce(pg_catalog.jsonb_object_agg(court, n), '{}'::jsonb)
      from (select s.tribunal_code as court, pg_catalog.count(*) as n
            from sent join public.auction_sales s on s.id = sent.sale_id
            where sent.approved_at >= v_day_start and s.tribunal_code is not null group by s.tribunal_code) c),
    'recent_domains', (select coalesce(pg_catalog.jsonb_agg(distinct domain), '[]'::jsonb)
      from sent where approved_at >= p_now - interval '15 minutes'),
    'first_autopilot_send_at', v_first,
    'autopilot_total', (select pg_catalog.count(*) from ap),
    'first100_complaints', (select pg_catalog.count(*) from ap_first100 where status = 'complained'),
    'first30_permanent_bounces', (select pg_catalog.count(*) from ap_first30 where status = 'bounced' and coalesce(bounce_type, '') = 'permanent'),
    'mature_total', (select pg_catalog.count(*) from ap_mature),
    'mature_permanent_bounces', (select pg_catalog.count(*) from ap_mature where status = 'bounced' and coalesce(bounce_type, '') = 'permanent'),
    'last24h_sent', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '24 hours' and created_at <= p_now - interval '1 hour'),
    'last24h_delayed', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '24 hours' and created_at <= p_now - interval '1 hour' and status = 'delayed'),
    'last24h_delivered', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '24 hours' and created_at <= p_now - interval '1 hour' and status = 'delivered'),
    'last24h_failed', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '24 hours' and created_at <= p_now - interval '1 hour' and status = 'failed'
      and coalesce(last_event_at, created_at) >= v_technical_since),
    'complaints_14d', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '14 days' and status = 'complained'),
    'sent_14d', (select pg_catalog.count(*) from ap where created_at >= p_now - interval '14 days'),
    'oppositions_14d', (select pg_catalog.count(distinct contact.normalized_email)
      from public.information_agent_contacts contact
      where contact.scope_sale_id is null and contact.opposition_status = 'opposed'
        and contact.opposed_at >= p_now - interval '14 days'
        and contact.normalized_email in (select to_address from ap)),
    'weeks', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('week', w.week, 'sent', w.sent,
        'complaints', w.complaints, 'permanent_bounces', w.permanent_bounces) order by w.week), '[]'::jsonb)
      from (select pg_catalog.floor(extract(epoch from (created_at - v_first)) / 604800)::integer as week,
                   pg_catalog.count(*)::integer as sent,
                   (pg_catalog.count(*) filter (where status = 'complained'))::integer as complaints,
                   (pg_catalog.count(*) filter (where status = 'bounced' and coalesce(bounce_type, '') = 'permanent'))::integer as permanent_bounces
            from ap where v_first is not null group by 1) w),
    -- Depuis le dernier envoi réussi ET depuis la dernière réactivation ou reprise.
    'consecutive_api_errors', (select pg_catalog.count(*) from public.information_agent_autopilot_events e
      where e.kind = 'send_error' and e.details ->> 'status' is distinct from '429'
        and e.at > coalesce((select pg_catalog.max(at) from public.information_agent_autopilot_events where kind = 'sent'), '-infinity'::timestamptz)
        and e.at >= v_technical_since),
    -- Sur 7 jours glissants ET depuis la dernière réactivation après un arrêt automatique.
    'rejected_7d', (select pg_catalog.count(*) from public.information_agent_autopilot_events e
      where e.kind = 'skip' and e.at >= p_now - interval '7 days' and e.at >= v_reactivated
        and e.details ->> 'code' in ('policy_rejected', 'content_rejected')),
    'unverified_open', (select pg_catalog.count(*) from public.information_agent_missions m
      where m.metadata ->> 'send_outcome' = 'unverified' and m.status in ('sending', 'failed')),
    'stuck_sending', (select pg_catalog.count(*) from public.information_agent_missions m
      where m.status = 'sending' and m.sent_at is null and coalesce(m.approved_at, m.updated_at) < p_now - interval '30 minutes'),
    'manual_real_sends', (select pg_catalog.count(distinct to_address) from manual),
    'manual_complaints', (select pg_catalog.count(distinct to_address) from manual where status = 'complained'),
    'manual_permanent_bounces', (select pg_catalog.count(distinct to_address) from manual where status = 'bounced' and coalesce(bounce_type, '') = 'permanent'),
    'would_send_days', (select pg_catalog.count(distinct (e.at at time zone 'Europe/Paris')::date)
      from public.information_agent_autopilot_events e
      where e.kind = 'would_send'
        and e.at >= coalesce((select simulation_started_at from public.information_agent_autopilot_settings where singleton), p_now)),
    -- Jours effectifs de simulation, avec au moins un envoi simulé d'un passage planifié ET aucun passage
    -- en erreur ce jour-là (évènement `run` dont le détail porte une clé `error_<code>`, quel que soit le passage).
    -- Mêmes jours de Paris, même début que ci-dessus.
    'clean_simulation_days', (select pg_catalog.count(distinct (e.at at time zone 'Europe/Paris')::date)
      from public.information_agent_autopilot_events e
      where e.kind = 'would_send'
        and e.at >= coalesce((select simulation_started_at from public.information_agent_autopilot_settings where singleton), p_now)
        -- RÈGLE LIÉE : `AUTOPILOT_MANUAL_RUN_MARK` (autopilot-rules.ts). Un passage lancé à la main écrit sa trace
        -- `run` de début, marquée `manual` et du même run_id, avant ses envois simulés : ceux-ci ne comptent pas.
        and not exists (
          select 1 from public.information_agent_autopilot_events m
          where m.run_id = e.run_id and m.kind = 'run' and m.details ->> 'manual' = 'true'
        )
        and not exists (
          select 1 from public.information_agent_autopilot_events r
          where r.kind = 'run'
            and (r.at at time zone 'Europe/Paris')::date = (e.at at time zone 'Europe/Paris')::date
            and exists (
              select 1
              from pg_catalog.jsonb_object_keys(
                case when pg_catalog.jsonb_typeof(r.details) = 'object' then r.details else '{}'::jsonb end
              ) detail_key
              where pg_catalog.starts_with(detail_key, 'error_')
            )
        )),
    'anomalies_since_simulation', (select pg_catalog.count(*) from public.information_agent_autopilot_events e
      where e.kind in ('auto_stop', 'send_error')
        and e.at >= coalesce((select simulation_started_at from public.information_agent_autopilot_settings where singleton), p_now))
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.information_agent_autopilot_stats(timestamptz) from public, anon, authenticated;
grant execute on function public.information_agent_autopilot_stats(timestamptz) to service_role;

comment on function public.information_agent_autopilot_stats(timestamptz) is
  'Compteurs du pilote automatique de l''agent d''information (plafonds, arrêts automatiques, contrôle de préparation). Les rejets de politique sur 7 jours se comptent depuis la dernière réactivation journalisée après un arrêt automatique (mode « simulation » ou « live », before_values.auto_stopped vrai) ; les erreurs d''API consécutives et les échecs d''envoi sur 24 heures, depuis cette réactivation ou la dernière reprise automatique. clean_simulation_days : jours de Paris depuis le début de la simulation avec un envoi simulé d''un passage planifié (pas d''un passage lancé à la main) et aucun passage en erreur. Les envois manuels réels comptent des destinataires distincts, hors adresses de test de Resend, domaines internes (information_agent_internal_domains) et comptes administrateurs. Aucune adresse. Réservée à service_role.';

notify pgrst, 'reload schema';

commit;
