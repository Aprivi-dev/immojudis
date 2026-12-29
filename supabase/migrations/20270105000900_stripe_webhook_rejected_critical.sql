begin;

set local lock_timeout = '5s';

-- Refus du webhook Stripe : l'alerte stripe.webhook.rejected est toujours critique.
--
-- RÈGLE. Elle s'ouvre comme avant, dès un mode_mismatch ou à partir de 2 signature_invalid. Un secret de signature mal
-- posé fait refuser toutes les livraisons, donc un paiement ne serait pas enregistré : aussi grave qu'un refus de mode.
-- Le détail de l'alerte garde un nombre par motif, qui distingue les deux cas.
--
-- Corps de public.evaluate_stripe_webhook_signals recopié de 20261230100000 ; seule la gravité change.
--
-- VERROU : aucun sur les tables. RETOUR ARRIÈRE : reprendre la fonction et son commentaire de 20261230100000.

-- Garde de départ : la fonction porte le corps de 20261230100000, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('public.evaluate_stripe_webhook_signals(timestamptz)');
  if found_md5 is null or found_md5 not in ('e8d9e22ac3a73bd8f354fd566664396e', '11f6f0b60562ae57b1da756ec2fcca93') then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for public.evaluate_stripe_webhook_signals (md5 %s).', found_md5);
  end if;
end;
$guard$;

create or replace function public.evaluate_stripe_webhook_signals(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- Refus : tranches horaires commencées depuis moins de 2 heures, soit l'heure en cours et la précédente (entre
  -- 1 et 2 heures de recul). Deux passages d'operational-health au moins voient chaque refus.
  rejection_window_hours constant integer := 2;
  -- Refus signature_invalid à partir desquels l'alerte s'ouvre : un secret tourné ou mal posé fait refuser chaque
  -- livraison ; un refus isolé est du bruit d'Internet. Deux, car un seul événement relivré à intervalles
  -- croissants ne donne pas toujours trois refus dans la fenêtre.
  minimum_invalid_signatures constant integer := 2;
  -- Échec non rattrapé : dernière tentative de plus d'une heure (en deçà, stripe.webhook.unhealthy le compte),
  -- événement reçu depuis moins de 7 jours (au-delà, l'événement ne sort plus de lui-même de l'échec et l'alerte
  -- se referme).
  unrecovered_after constant interval := interval '1 hour';
  unrecovered_received_within constant interval := interval '7 days';
  maximum_members constant integer := 100;
  mode_mismatch_count integer;
  invalid_signature_count integer;
  missing_signature_count integer;
  last_rejected_at timestamptz;
  rejected boolean;
  rejected_details jsonb;
  unrecovered_members text[];
  unrecovered_count integer;
  oldest_received_at timestamptz;
  failures_by_event_type jsonb;
  unrecovered_details jsonb;
begin
  -- stripe.webhook.rejected ------------------------------------------------------------------------------------------
  select
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'mode_mismatch'), 0)::integer,
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'signature_invalid'), 0)::integer,
    coalesce(sum(rejection.rejection_count) filter (where rejection.reason = 'signature_missing'), 0)::integer,
    max(rejection.last_rejected_at)
  into mode_mismatch_count, invalid_signature_count, missing_signature_count, last_rejected_at
  from app_private.stripe_webhook_rejections rejection
  where rejection.hour_start > p_now - pg_catalog.make_interval(hours => rejection_window_hours)
    and rejection.hour_start <= p_now;

  rejected := mode_mismatch_count > 0 or invalid_signature_count >= minimum_invalid_signatures;
  rejected_details := jsonb_build_object(
    'mode_mismatch', mode_mismatch_count,
    'signature_invalid', invalid_signature_count,
    'signature_missing', missing_signature_count,
    'last_rejected_at', last_rejected_at
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.rejected',
    'webhook',
    'critical',
    rejected_details,
    rejected,
    p_now
  );

  -- stripe.webhook.unrecovered ---------------------------------------------------------------------------------------
  with unrecovered as (
    select failed_event.event_id, failed_event.event_type, failed_event.received_at
    from public.stripe_webhook_events failed_event
    where failed_event.processing_status = 'failed'
      and failed_event.updated_at < p_now - unrecovered_after
      and failed_event.received_at > p_now - unrecovered_received_within
  )
  select
    count(*)::integer,
    min(unrecovered.received_at),
    (
      select coalesce(
        array_agg(
          'evt:' || left(encode(pg_catalog.sha256(convert_to(recent.event_id, 'UTF8')), 'hex'), 12)
          order by recent.received_at desc, recent.event_id
        ),
        '{}'::text[]
      )
      from (
        select member_row.event_id, member_row.received_at
        from unrecovered member_row
        order by member_row.received_at desc, member_row.event_id
        limit maximum_members
      ) recent
    ),
    (
      select pg_catalog.jsonb_object_agg(by_type.event_type, by_type.events order by by_type.event_type)
      from (
        select type_row.event_type, count(*)::integer as events
        from unrecovered type_row
        group by type_row.event_type
      ) by_type
    )
  into unrecovered_count, oldest_received_at, unrecovered_members, failures_by_event_type
  from unrecovered;

  unrecovered_details := jsonb_build_object(
    'failed_events', unrecovered_count,
    'failed_by_event_type', coalesce(failures_by_event_type, '{}'::jsonb),
    'oldest_received_at', oldest_received_at
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.unrecovered',
    'webhook',
    'critical',
    unrecovered_details,
    unrecovered_count > 0,
    p_now,
    unrecovered_members
  );

  return jsonb_build_object(
    'rejected', rejected_details || jsonb_build_object('active', rejected),
    'unrecovered', unrecovered_details || jsonb_build_object('active', unrecovered_count > 0)
  );
end;
$function$;

revoke all on function public.evaluate_stripe_webhook_signals(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_stripe_webhook_signals(timestamptz) to service_role;

comment on function public.evaluate_stripe_webhook_signals(timestamptz) is
  'Alertes stripe.webhook.rejected (refus du webhook sur les tranches horaires commencées depuis moins de 2 heures : toujours critique : dès un mode_mismatch, ou à partir de 2 signature_invalid) et stripe.webhook.unrecovered (toujours critique : événement failed dont la dernière tentative a plus d''une heure, reçu depuis moins de 7 jours ; membres : empreintes evt:<12 hex du SHA-256 de event_id>, 100 au plus ; aucun identifiant en clair). Appelée par la tâche operational-health ; séparée d''evaluate_operational_health. Réservée au service_role.';

commit;
