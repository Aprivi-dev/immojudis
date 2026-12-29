begin;

set local lock_timeout = '5s';

-- Un déblocage ne s'ouvre plus une fois la vente passée.
--
-- RÈGLE. « Passée » suit celle de la fiche (saleOverStatus, src/lib/sale-over-notice.ts) : la clôture du calendrier d'offres
-- qui s'applique, hors tribunal ; sinon le minuit qui suit le jour de la vente, sur son lieu (sale_procedure.sale_timezone,
-- Paris sans fuseau). Un calendrier dont le jour de vente n'est ni l'ouverture ni la clôture ne s'applique pas. Une vente
-- reportée ou sans date n'est jamais « passée » ici : son statut en décide ailleurs. Les deux règles changent ensemble.
-- La règle s'ajoute à sale_is_unlockable dans les quatre fonctions qui ouvrent ou annoncent un déblocage :
-- current_user_can_unlock_sale (« unlockable » de get_sale_unlock_status, lu aussi par le déblocage automatique),
-- unlock_sale_at, redeem_sale_unlock_credit et reserve_sale_unlock_purchase. Pour les trois dernières, une vente déjà
-- débloquée garde sa réponse.
--
-- INCHANGÉ. sale_is_unlockable : elle sert aussi à lire une vente débloquée (current_user_unlocked_sale) et à accorder un
-- achat payé (grant_purchased_sale_unlock). Un déblocage existant reste lisible aussi longtemps qu'avant, et un paiement
-- encaissé donne toujours la vente ou un crédit. L'affichage au catalogue et la conservation ne changent pas.
--
-- VERROU. Création et remplacement de fonctions : aucune table verrouillée, aucune ligne écrite.
-- RETOUR ARRIÈRE. Rejouer unlock_sale_at (20261120100000), reserve_sale_unlock_purchase et redeem_sale_unlock_credit
-- (20261122100000), current_user_can_unlock_sale (20261025130000), puis drop function app_private.sale_is_over(uuid),
-- app_private.sale_is_over_at(text, timestamptz, text, jsonb, timestamptz).

-- Garde de départ : chaque fonction porte le corps connu, ou celui de cette migration (rejeu).
do $guard$
declare
  known record;
  found_md5 text;
begin
  for known in
    select * from (values
      ('app_private.current_user_can_unlock_sale(uuid)', '729c5d83ed11be73daf46b98022c2331', 'a413dd28ffd96eb3ca0f780a1a1cceea'),
      ('app_private.unlock_sale_at(uuid,timestamptz)', '46b8df54bea20a84ded71aa9bd4f7edc', 'c6675e4b8d528ef6c96cf9e336566044'),
      ('public.redeem_sale_unlock_credit(uuid)', '21381495d7a5b646d4a0c92678d500a2', '951841d14fd51df631afbdd0c54a2dd4'),
      ('public.reserve_sale_unlock_purchase(uuid,uuid)', '6449ce178cff33908b2ef5bb2b403179', '2293225fd3ff154a84ed91a9442baf0b')
    ) as listed(signature, before_md5, after_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = to_regprocedure(known.signature);
    if found_md5 is distinct from known.before_md5 and found_md5 is distinct from known.after_md5 then
      raise exception using
        errcode = '55000',
        message = format('Unexpected body for %s (md5 %s).', known.signature, found_md5);
    end if;
  end loop;
end
$guard$;

create or replace function app_private.sale_is_over_at(
  p_status text, p_sale_date timestamptz, p_venue_type text, p_procedure jsonb, p_now timestamptz
)
returns boolean
language plpgsql
stable
set search_path to ''
as $function$
declare
  v_zone text := coalesce(p_procedure->>'sale_timezone', 'Europe/Paris');
  v_schedule jsonb;
  v_opens timestamptz;
  v_closes timestamptz;
  v_opening date;
  v_closing date;
  v_day date;
  v_ended_day date;
begin
  if p_sale_date is null or not isfinite(p_sale_date) or p_status = 'postponed' then
    return false;
  end if;

  begin
    perform p_now at time zone v_zone;
  exception when invalid_parameter_value then
    v_zone := 'Europe/Paris';
  end;

  -- Un jour sans heure est enregistré à minuit UTC : il se lit tel quel, quel que soit le lieu.
  if (p_sale_date at time zone 'UTC')::time = time '00:00' then
    v_day := (p_sale_date at time zone 'UTC')::date;
  else
    v_day := (p_sale_date at time zone v_zone)::date;
  end if;
  -- À 0 h 00 pile sur le lieu, une fin appartient aussi au jour qui s'achève.
  v_ended_day := case when (p_sale_date at time zone v_zone)::time = time '00:00' then v_day - 1 else v_day end;

  if p_venue_type is distinct from 'tribunal' then
    foreach v_schedule in array array[p_procedure->'sale_window', p_procedure->'sale_session'] loop
      if (v_schedule->>'opens_at') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
         and (v_schedule->>'closes_at') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$' then
        begin
          v_opens := (v_schedule->>'opens_at')::timestamptz;
          v_closes := (v_schedule->>'closes_at')::timestamptz;
        exception when data_exception then
          continue;
        end;
        continue when v_closes <= v_opens;
        -- Une ouverture écrite à minuit UTC est aussi un jour sans heure, sauf écrite avec le décalage d'un lieu.
        if (v_opens at time zone 'UTC')::time = time '00:00' and (v_schedule->>'opens_at') ~ '(Z|[+-]00:00)$' then
          v_opening := (v_opens at time zone 'UTC')::date;
        else
          v_opening := (v_opens at time zone v_zone)::date;
        end if;
        v_closing := ((v_closes - interval '1 microsecond') at time zone v_zone)::date;
        if v_day in (v_opening, v_closing) or v_ended_day = v_closing or p_sale_date = v_closes then
          return p_now >= v_closes;
        end if;
      end if;
    end loop;
  end if;

  return v_day < (p_now at time zone v_zone)::date;
end;
$function$;

revoke all on function app_private.sale_is_over_at(text, timestamptz, text, jsonb, timestamptz)
  from public, anon, authenticated;

create or replace function app_private.sale_is_over(p_sale_id uuid)
returns boolean
language sql
stable security definer
set search_path to ''
as $function$
  select coalesce(
    (
      select app_private.sale_is_over_at(
        sale.status, sale.sale_date, sale.sale_venue_type, sale.sale_procedure, pg_catalog.now()
      )
      from public.auction_sales sale
      where sale.id = p_sale_id
    ),
    false
  );
$function$;

revoke all on function app_private.sale_is_over(uuid) from public, anon, authenticated;

create or replace function app_private.current_user_can_unlock_sale(p_sale_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
as $function$
  select coalesce(
    (select auth.uid()) is not null
    and p_sale_id is not null
    and app_private.sale_is_unlockable(p_sale_id)
    and not app_private.sale_is_over(p_sale_id),
    false
  );
$function$;

comment on function app_private.current_user_can_unlock_sale(uuid) is
  'True when a signed-in account could unlock this sale now (online, ready for Analyse and not over, like unlock_sale). Boolean only; used by get_sale_unlock_status.';

create or replace function app_private.unlock_sale_at(p_sale_id uuid, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_limit integer := app_private.free_sale_unlock_limit();
  -- Legacy keys period_start / period_end: the application deployed before 20261120100000 requires
  -- them. They no longer describe the quota; remove them in a later migration once the application
  -- is deployed.
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_used integer;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Connexion requise.';
  end if;
  if p_sale_id is null then
    raise exception using errcode = 'P0002', message = 'Vente introuvable.';
  end if;

  select period.period_start, period.period_end
    into v_period_start, v_period_end
  from app_private.sale_unlock_period(p_now) period;

  -- An Analyse account (or an administrator) already reads every sale: nothing to unlock,
  -- nothing consumed.
  if app_private.current_user_has_premium_access() then
    return pg_catalog.jsonb_build_object(
      'sale_id', p_sale_id,
      'unlocked', true,
      'already_unlocked', false,
      'analysis_access', true,
      'consumed', false,
      'limit', null,
      'used', 0,
      'remaining', null,
      'period_start', v_period_start,
      'period_end', v_period_end
    );
  end if;

  if not app_private.sale_is_unlockable(p_sale_id) then
    raise exception using errcode = 'P0002', message = 'Vente introuvable ou plus en ligne.';
  end if;

  -- One unlock at a time per account, so two simultaneous clicks cannot exceed the quota
  -- (same pattern as app_private.enforce_favorite_quota).
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || v_user_id::text, 0)
  );

  v_used := app_private.sale_unlocks_used(v_user_id, p_now);

  -- Idempotent: a sale unlocked less than 24 months ago is returned as is and consumes nothing.
  if exists (
    select 1
    from public.user_sale_unlocks unlock_row
    where unlock_row.user_id = v_user_id
      and unlock_row.sale_id = p_sale_id
      and unlock_row.unlocked_at > p_now - interval '24 months'
  ) then
    return pg_catalog.jsonb_build_object(
      'sale_id', p_sale_id,
      'unlocked', true,
      'already_unlocked', true,
      'analysis_access', false,
      'consumed', false,
      'limit', v_limit,
      'used', v_used,
      'remaining', greatest(v_limit - v_used, 0),
      'period_start', v_period_start,
      'period_end', v_period_end
    );
  end if;

  if app_private.sale_is_over(p_sale_id) then
    raise exception using errcode = 'P0002', message = 'Vente introuvable ou plus en ligne.';
  end if;

  if v_used >= v_limit then
    raise exception using
      errcode = 'P0001',
      message = 'Vous avez déjà utilisé le déblocage de votre compte gratuit.',
      detail = 'sale_unlock_quota_reached';
  end if;

  -- An unlock over 24 months old no longer opens the sale: drop it (the nightly purge would) so
  -- that the account can unlock the sale again, as a new unlock.
  delete from public.user_sale_unlocks
  where user_id = v_user_id
    and sale_id = p_sale_id
    and unlocked_at <= p_now - interval '24 months';

  insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at)
  values (v_user_id, p_sale_id, p_now);

  return pg_catalog.jsonb_build_object(
    'sale_id', p_sale_id,
    'unlocked', true,
    'already_unlocked', false,
    'analysis_access', false,
    'consumed', true,
    'limit', v_limit,
    'used', v_used + 1,
    'remaining', v_limit - v_used - 1,
    'period_start', v_period_start,
    'period_end', v_period_end
  );
end;
$function$;

create or replace function public.redeem_sale_unlock_credit(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_now timestamptz := pg_catalog.now();
  v_limit integer := app_private.free_sale_unlock_limit();
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_used integer;
  v_purchase_id uuid;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Connexion requise.';
  end if;
  if p_sale_id is null then
    raise exception using errcode = 'P0002', message = 'Vente introuvable.';
  end if;

  select period.period_start, period.period_end
    into v_period_start, v_period_end
  from app_private.sale_unlock_period(v_now) period;

  if app_private.current_user_has_premium_access() then
    return pg_catalog.jsonb_build_object(
      'sale_id', p_sale_id,
      'unlocked', true,
      'already_unlocked', false,
      'analysis_access', true,
      'consumed', false,
      'limit', null,
      'used', 0,
      'remaining', null,
      'credits', 0,
      'period_start', v_period_start,
      'period_end', v_period_end
    );
  end if;

  if not app_private.sale_is_unlockable(p_sale_id) then
    raise exception using errcode = 'P0002', message = 'Vente introuvable ou plus en ligne.';
  end if;

  -- Same lock as unlock_sale_at: one unlock at a time per account, whatever its source.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || v_user_id::text, 0)
  );

  v_used := app_private.sale_unlocks_used(v_user_id, v_now);

  if exists (
    select 1
    from public.user_sale_unlocks unlock_row
    where unlock_row.user_id = v_user_id
      and unlock_row.sale_id = p_sale_id
      and unlock_row.unlocked_at > v_now - interval '24 months'
  ) then
    return pg_catalog.jsonb_build_object(
      'sale_id', p_sale_id,
      'unlocked', true,
      'already_unlocked', true,
      'analysis_access', false,
      'consumed', false,
      'limit', v_limit,
      'used', v_used,
      'remaining', greatest(v_limit - v_used, 0),
      'credits', app_private.sale_unlock_credits_available(v_user_id),
      'period_start', v_period_start,
      'period_end', v_period_end
    );
  end if;

  if app_private.sale_is_over(p_sale_id) then
    raise exception using errcode = 'P0002', message = 'Vente introuvable ou plus en ligne.';
  end if;

  select available.purchase_id
    into v_purchase_id
  from app_private.sale_unlock_credit_purchases(v_user_id) available
  order by available.paid_at, available.purchase_id
  limit 1;

  if v_purchase_id is null then
    raise exception using
      errcode = 'P0001',
      message = 'Vous n''avez pas de crédit de déblocage disponible.',
      detail = 'sale_unlock_no_credit';
  end if;

  perform 1 from public.sale_unlock_purchases purchase where purchase.id = v_purchase_id for update;

  delete from public.user_sale_unlocks unlock_row
  where unlock_row.purchase_id = v_purchase_id;

  -- An unlock over 24 months old no longer opens the sale (see unlock_sale_at).
  delete from public.user_sale_unlocks unlock_row
  where unlock_row.user_id = v_user_id
    and unlock_row.sale_id = p_sale_id
    and unlock_row.unlocked_at <= v_now - interval '24 months';

  insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id)
  values (v_user_id, p_sale_id, v_now, 'credit', v_purchase_id);

  return pg_catalog.jsonb_build_object(
    'sale_id', p_sale_id,
    'unlocked', true,
    'already_unlocked', false,
    'analysis_access', false,
    'consumed', true,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'credits', app_private.sale_unlock_credits_available(v_user_id),
    'period_start', v_period_start,
    'period_end', v_period_end
  );
end;
$$;

create or replace function public.reserve_sale_unlock_purchase(p_user_id uuid, p_sale_id uuid)
 RETURNS TABLE(purchase_id uuid, existing_session_id text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 set search_path = ''
as $$
#variable_conflict use_column
declare
  v_purchase_id uuid;
  v_session_id text;
begin
  if p_user_id is null or p_sale_id is null then
    raise exception using errcode = '22023', message = 'Invalid sale unlock purchase reservation.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_sale_unlocks:' || p_user_id::text, 0)
  );

  if app_private.has_active_analysis_access(p_user_id) then
    raise exception using
      errcode = 'P0001',
      message = 'Votre compte a déjà accès à toutes les ventes.',
      detail = 'analysis_access';
  end if;
  if app_private.sale_unlocks_used(p_user_id, pg_catalog.now()) < app_private.free_sale_unlock_limit() then
    raise exception using
      errcode = 'P0001',
      message = 'Votre déblocage gratuit est encore disponible.',
      detail = 'free_unlock_available';
  end if;
  if app_private.sale_unlock_credits_available(p_user_id) > 0 then
    raise exception using
      errcode = 'P0001',
      message = 'Vous avez un crédit de déblocage à utiliser.',
      detail = 'credit_available';
  end if;
  if exists (
    select 1
    from public.user_sale_unlocks unlock_row
    where unlock_row.user_id = p_user_id
      and unlock_row.sale_id = p_sale_id
      and unlock_row.unlocked_at > pg_catalog.now() - interval '24 months'
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'Cette vente est déjà débloquée.',
      detail = 'already_unlocked';
  end if;
  if not app_private.sale_is_unlockable(p_sale_id) or app_private.sale_is_over(p_sale_id) then
    raise exception using
      errcode = 'P0001',
      message = 'Vente introuvable ou plus en ligne.',
      detail = 'sale_not_unlockable';
  end if;

  select purchase.id, purchase.checkout_session_id
    into v_purchase_id, v_session_id
  from public.sale_unlock_purchases purchase
  where purchase.user_id = p_user_id
    and purchase.sale_id = p_sale_id
    and purchase.state = 'pending';

  if v_purchase_id is null then
    insert into public.sale_unlock_purchases (user_id, sale_id, amount_cents, currency, state)
    values (
      p_user_id,
      p_sale_id,
      app_private.sale_unlock_purchase_amount_cents(),
      app_private.sale_unlock_purchase_currency(),
      'pending'
    )
    returning id into v_purchase_id;
  end if;

  return query select v_purchase_id, v_session_id;
end;
$$;

commit;
