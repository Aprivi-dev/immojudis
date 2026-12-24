begin;

set local lock_timeout = '5s';

-- Vente dont les sources donnent des dates différentes : close 30 jours après la plus tardive.
--
-- POURQUOI. Un désaccord sur la date (raw_payload.source_conflicts, champ sale_date) laissait une vente à venir sans
-- aucune échéance, pour toujours : ni statut « past », ni purge, même des mois après la dernière des dates annoncées.
--
-- LA RÈGLE. Une vente à venir ou de statut inconnu passe à « past » 30 jours après la plus tardive de toutes les dates
-- connues : la date gardée par la vente, celles des désaccords, la clôture du créneau de la vente. Une de ces dates peut être
-- l'OUVERTURE d'une vente en ligne dont la clôture n'est pas connue : la marge couvre ses enchères.
-- Restent sans échéance, comme avant : une date en désaccord absente ou illisible, un créneau illisible, un
-- source_conflicts qui n'est pas un tableau, une vente reportée, une vente sans date.
-- Les ventes « past » et « quarantined » gardent leur règle (20261029100200) : le désaccord y est ignoré.
-- Même règle en Python : retention_deadline dans services/data-pipeline/src/admission.py.
--
-- LA VISIBILITÉ NE CHANGE PAS. La date limite du catalogue (catalogue_expiry_deadline) d'une vente en désaccord reste nulle
-- tant que la vente est à venir : le catalogue suit toujours la seule date retenue (catalogue_expiry_fallback). Elle n'est
-- écrite qu'avec le statut « past », et la purge s'en sert alors comme pour toute vente passée.
--
-- LES VENTES DÉJÀ EN BASE. La migration n'écrit aucune ligne, mais l'échéance se recalcule dès que la collecte réécrit la
-- ligne (déclencheur zzzz_auction_sales_retention_deadline_update) : une vente en désaccord dont la marge est écoulée est
-- alors close puis supprimée SANS passer par le comptage du rattrapage ni par sa limite. Les autres attendent le
-- rattrapage : public.mark_elapsed_auction_sales recalculait l'échéance de toute la table à chaque passage et les aurait
-- closes d'un coup ; elle lit désormais l'échéance enregistrée.
-- ORDRE DE LANCEMENT : 1. appliquer cette migration hors collecte ; 2. aussitôt, avant la collecte suivante, lancer le
-- comptage de supabase/repairs/20270104125100_close_past_disputed_sales.sql ; 3. le relire ; 4. l'appliquer.
--
-- Verrous : remplacement de fonctions, aucune table touchée.
--
-- RETOUR ARRIÈRE : rejouer sale_retention_deadline de 20261029100200 et mark_elapsed_auction_sales de 20260912113935, puis
--   drop function app_private.latest_disputed_date(jsonb);
--   drop function app_private.unknown_end_margin();
-- Une échéance déjà écrite reste jusqu'à la prochaine écriture de la ligne. Une vente purgée ne revient pas.

-- 1. Les dates en désaccord ------------------------------------------------------------------------------------------
-- En heures : « 30 days » dépendrait du fuseau de la session au changement d'heure.
create or replace function app_private.unknown_end_margin()
returns interval language sql immutable security invoker set search_path = '' as $$
  select interval '720 hours';
$$;
revoke all on function app_private.unknown_end_margin() from public, anon, authenticated;
grant execute on function app_private.unknown_end_margin() to service_role;

create or replace function app_private.latest_disputed_date(p_raw jsonb)
returns timestamptz language plpgsql stable security invoker set search_path = '' as $$
declare
  v_conflicts jsonb := p_raw->'source_conflicts';
  v_text text;
  v_latest timestamptz;
begin
  if coalesce(jsonb_typeof(v_conflicts), 'null') = 'null' then return null; end if;
  if jsonb_typeof(v_conflicts) <> 'array' then return 'infinity'; end if;
  for v_text in
    select stated.value
      from jsonb_array_elements(v_conflicts) as conflict(entry)
     cross join lateral (values (conflict.entry->>'selected'), (conflict.entry->>'alternative')) as stated(value)
     where jsonb_typeof(conflict.entry) = 'object' and conflict.entry->>'field' = 'sale_date'
  loop
    -- « 2026-09-10 12:00:00+00:00 » : ce que la fusion des sources écrit. Sans fuseau, l'heure est en UTC.
    if v_text is null or v_text !~ '^[12][0-9]{3}-[0-9]{2}-[0-9]{2}([ T]([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])?)?$' then
      return 'infinity';
    end if;
    begin
      v_latest := greatest(v_latest, case
        when v_text ~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then v_text::timestamptz
        else v_text::timestamp at time zone 'UTC'
      end);
    exception when invalid_datetime_format or datetime_field_overflow then
      return 'infinity';
    end;
  end loop;
  return v_latest;
end;
$$;
revoke all on function app_private.latest_disputed_date(jsonb) from public, anon, authenticated;
grant execute on function app_private.latest_disputed_date(jsonb) to service_role;
comment on function app_private.latest_disputed_date(jsonb) is
  $$La plus tardive des dates de vente en désaccord (raw_payload.source_conflicts) ; nulle sans désaccord, infinie si l'une est absente ou illisible.$$;

-- 2. Échéance de garde (retention_deadline) --------------------------------------------------------------------------
-- Même corps que 20261029100200, avec les dates en désaccord.
create or replace function app_private.sale_retention_deadline(
  p_sale_date timestamptz, p_status text, p_procedure jsonb, p_raw jsonb
) returns timestamptz language plpgsql stable security invoker set search_path = '' as $$
declare
  schedule jsonb;
  start_at timestamptz;
  end_at timestamptz;
  v_raw jsonb := case
    when jsonb_typeof(p_raw) = 'object' then p_raw || '{}'::jsonb
    else p_raw
  end;
  raw_date text := coalesce(v_raw->>'sale_date', '');
  raw_precision text := lower(coalesce(
    nullif(btrim(v_raw->>'date_precision'), ''),
    nullif(btrim(v_raw->>'sale_date_precision'), ''),
    ''
  ));
  -- Une vente passée ou en quarantaine n'attend plus rien : ni conflit de date à instruire, ni fenêtre
  -- en ligne à comprendre. Elle suit la règle des ventes à venir (échéance après l'audience).
  v_terminal boolean := lower(coalesce(p_status, '')) in ('past', 'quarantined');
  -- La plus tardive des dates en désaccord ; nulle sans désaccord, infinie si l'une est inconnue.
  v_disputed timestamptz;
  v_grace interval := interval '24 hours';
begin
  if lower(coalesce(v_raw->>'status','')) ~ '(postponed|reported|report[eé]e?)' then return null; end if;
  if not v_terminal then
    v_disputed := app_private.latest_disputed_date(v_raw);
    if v_disputed is not null then
      v_disputed := greatest(v_disputed, p_sale_date);
      if p_sale_date is null or v_disputed = 'infinity' then return null; end if;
      v_grace := v_grace + app_private.unknown_end_margin();
    end if;
  end if;
  if lower(coalesce(p_status,'')) in ('postponed','reported','reportee','reporté','reportée') then return null; end if;
  foreach schedule in array array[p_procedure->'sale_window', p_procedure->'sale_session', v_raw->'source_sale_schedule'] loop
    if schedule is not null and schedule <> 'null'::jsonb then
      begin
        if (schedule->>'opens_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
          or (schedule->>'closes_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
          or schedule->>'opens_at' is null or schedule->>'closes_at' is null then
          if not v_terminal then return null; end if;
        else
          start_at := (schedule->>'opens_at')::timestamptz;
          end_at := (schedule->>'closes_at')::timestamptz;
          if not isfinite(start_at) or not isfinite(end_at) or end_at <= start_at then
            if not v_terminal then return null; end if;
          else
            return greatest(end_at, v_disputed) + v_grace;
          end if;
        end if;
      exception when invalid_datetime_format or datetime_field_overflow then
        if not v_terminal then return null; end if;
      end;
    end if;
  end loop;
  if p_sale_date is null or not isfinite(p_sale_date) then return null; end if;
  if raw_precision in ('day', 'date', 'day_only', 'date_only', 'unknown_time', 'time_unknown')
     or (raw_date <> '' and raw_date !~ '[0-9]{1,2}[[:space:]]*([hH]|:[0-9]{2})') then
    -- Legacy collectors stored an identified date-only value at UTC midnight.
    -- Move to the following Paris midnight, then add 24 elapsed hours.
    end_at := ((p_sale_date at time zone 'Europe/Paris')::date + 1)::timestamp at time zone 'Europe/Paris';
  else
    end_at := p_sale_date;
  end if;
  return greatest(end_at, v_disputed) + v_grace;
end;
$$;
revoke all on function app_private.sale_retention_deadline(timestamptz,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function app_private.sale_retention_deadline(timestamptz,text,jsonb,jsonb) to service_role;

-- 3. Statut « past » : l'échéance enregistrée, comme la purge ----------------------------------------------------------
create or replace function public.mark_elapsed_auction_sales()
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  changed integer;
begin
  update public.auction_sales
     set status = 'past', updated_at = now()
   where status in ('active', 'upcoming', 'unknown')
     and retention_deadline_materialized
     and retention_deadline < now() + interval '24 hours';
  get diagnostics changed = row_count;
  return changed;
end;
$$;
revoke all on function public.mark_elapsed_auction_sales() from public, anon, authenticated;
grant execute on function public.mark_elapsed_auction_sales() to service_role;

notify pgrst, 'reload schema';

commit;
