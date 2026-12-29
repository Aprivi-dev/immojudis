-- 20261230100000 : refus du webhook Stripe comptés par heure et par motif (public.record_stripe_webhook_rejection),
-- alertes stripe.webhook.rejected et stripe.webhook.unrecovered (public.evaluate_stripe_webhook_signals). Compteur
-- (incrément, motif refusé par la contrainte, purge à 30 jours à la création de la ligne de l'heure, droits) ; seuils
-- et fenêtres à la borne ; gravités ; membres en empreinte et « Incident aggravé » ; borne de 100 membres ; détail
-- sans rien d'autre que des nombres et des instants. La garde de taille de l'index (plus de 100 000 lignes) agit à
-- l'application de la migration : elle ne se rejoue pas ici.
begin;

-- Horodatages du détail (JSON) lus en UTC, quel que soit le fuseau du serveur.
set local timezone = 'UTC';

select plan(45);

create function pg_temp.reset() returns void
language sql as $$
  delete from app_private.stripe_webhook_rejections;
  delete from public.stripe_webhook_events;
  delete from public.operational_alerts
  where alert_key in ('stripe.webhook.rejected', 'stripe.webhook.unrecovered');
$$;

-- Une tranche horaire de refus, écrite directement (la fonction d'écriture ne prend que l'heure courante).
create function pg_temp.reject(p_hour timestamptz, p_reason text, p_count integer) returns void
language sql as $$
  insert into app_private.stripe_webhook_rejections (hour_start, reason, rejection_count, last_rejected_at)
  values (p_hour, p_reason, p_count, p_hour + interval '5 minutes');
$$;

-- Les tranches présentes, « motif:compteur », de la plus ancienne à la plus récente.
create function pg_temp.rejection_rows() returns text[]
language sql as $$
  select coalesce(array_agg(reason || ':' || rejection_count order by hour_start, reason), '{}')
  from app_private.stripe_webhook_rejections;
$$;

create function pg_temp.failed(
  p_event_id text,
  p_event_type text,
  p_received_at timestamptz,
  p_updated_at timestamptz,
  p_status text default 'failed'
) returns void
language sql as $$
  insert into public.stripe_webhook_events (
    event_id, event_type, livemode, processing_status, attempt_count, received_at, updated_at
  ) values (p_event_id, p_event_type, true, p_status, 4, p_received_at, p_updated_at);
$$;

create function pg_temp.evaluate(p_now timestamptz) returns void
language plpgsql as $$
begin
  perform public.evaluate_stripe_webhook_signals(p_now);
end;
$$;

-- « status:severity » de l'alerte, « none » sans ligne.
create function pg_temp.alert(p_key text) returns text
language sql as $$
  select coalesce(
    (select status || ':' || severity from public.operational_alerts where alert_key = p_key),
    'none'
  );
$$;

create function pg_temp.details(p_key text) returns jsonb
language sql as $$
  select details from public.operational_alerts where alert_key = p_key;
$$;

create function pg_temp.members(p_key text) returns text[]
language sql as $$
  select array_agg(member order by member)
  from public.operational_alerts, unnest(notification_members) as member
  where alert_key = p_key;
$$;

create function pg_temp.notification(p_key text) returns text
language sql as $$
  select notification_event || ':' || notification_status || ':v' || notification_version
  from public.operational_alerts
  where alert_key = p_key;
$$;

-- Remise de la notification en attente (comme complete_operational_alert_notification réussi).
create function pg_temp.deliver(p_key text) returns void
language sql as $$
  update public.operational_alerts
  set notification_status = 'delivered', notified_at = statement_timestamp(), notification_claimed_at = null
  where alert_key = p_key;
$$;

select pg_temp.reset();

-- Droits et réglages ------------------------------------------------------------------------------------------------

select ok(
  (
    select bool_and(prosecdef and proconfig = array['search_path=""'])
    from pg_proc
    where oid in (
      'public.record_stripe_webhook_rejection(text)'::regprocedure,
      'public.evaluate_stripe_webhook_signals(timestamptz)'::regprocedure
    )
  ),
  'les deux fonctions sont security definer, search_path vide'
);

select ok(
  has_function_privilege('service_role', 'public.record_stripe_webhook_rejection(text)', 'execute')
    and has_function_privilege('service_role', 'public.evaluate_stripe_webhook_signals(timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.record_stripe_webhook_rejection(text)', 'execute')
    and not has_function_privilege('authenticated', 'public.record_stripe_webhook_rejection(text)', 'execute')
    and not has_function_privilege('anon', 'public.evaluate_stripe_webhook_signals(timestamptz)', 'execute')
    and not has_function_privilege(
      'authenticated', 'public.evaluate_stripe_webhook_signals(timestamptz)', 'execute'
    ),
  'service_role seul exécute les deux fonctions'
);

select ok(
  (select relrowsecurity from pg_class where oid = 'app_private.stripe_webhook_rejections'::regclass)
    and not exists (
      select 1 from pg_policies where schemaname = 'app_private' and tablename = 'stripe_webhook_rejections'
    ),
  'la table des refus a la RLS activée, sans politique'
);

select ok(
  not has_table_privilege('anon', 'app_private.stripe_webhook_rejections', 'select,insert,update,delete')
    and not has_table_privilege(
      'authenticated', 'app_private.stripe_webhook_rejections', 'select,insert,update,delete'
    )
    and not has_table_privilege(
      'service_role', 'app_private.stripe_webhook_rejections', 'select,insert,update,delete'
    ),
  'aucun rôle de l''API n''accède directement à la table des refus'
);

select is(
  (
    select array_agg(attname::text order by attnum)
    from pg_attribute
    where attrelid = 'app_private.stripe_webhook_rejections'::regclass and attnum > 0 and not attisdropped
  ),
  array['hour_start', 'reason', 'rejection_count', 'last_rejected_at'],
  'la table ne garde que la tranche, le motif, le compteur et l''instant du dernier refus'
);

set local role anon;
select throws_ok(
  $$select public.record_stripe_webhook_rejection('signature_missing')$$,
  '42501',
  null,
  'un visiteur ne peut pas écrire un refus'
);
reset role;

set local role authenticated;
select throws_ok(
  $$select public.evaluate_stripe_webhook_signals()$$,
  '42501',
  null,
  'un compte connecté ne peut pas lancer l''évaluation'
);
reset role;

-- Compteur ----------------------------------------------------------------------------------------------------------
-- Les écritures d'un même test partent d'une seule instruction : statement_timestamp(), donc l'heure, est le même
-- pour toutes, même si l'exécution chevauche un changement d'heure. Fuseau de session décalé d'une demi-heure : la
-- tranche doit rester l'heure UTC.

set local timezone = 'Asia/Kolkata';
select public.record_stripe_webhook_rejection(reason)
from (values ('signature_invalid'), ('signature_invalid'), ('signature_invalid'), ('mode_mismatch')) as rejected (reason);
set local timezone = 'UTC';

select is(
  (select rejection_count from app_private.stripe_webhook_rejections where reason = 'signature_invalid'),
  3,
  'trois refus du même motif dans la même heure font une seule ligne au compteur 3'
);

select ok(
  (
    select count(distinct hour_start) = 1
      and bool_and(hour_start = date_trunc('hour', last_rejected_at, 'UTC'))
      and bool_and(last_rejected_at <= statement_timestamp())
    from app_private.stripe_webhook_rejections
  ),
  'la ligne porte la tranche horaire UTC du refus et l''instant du dernier refus'
);

select is(
  (select count(*)::integer from app_private.stripe_webhook_rejections),
  2,
  'un autre motif a sa propre ligne'
);

select throws_ok(
  $$select public.record_stripe_webhook_rejection('ip_blocked')$$,
  '23514',
  null,
  'un motif hors de la contrainte de la table est refusé'
);

select throws_ok(
  $$select public.record_stripe_webhook_rejection(null)$$,
  '23502',
  null,
  'un motif absent est refusé'
);

select is(
  (select coalesce(sum(rejection_count), 0)::integer from app_private.stripe_webhook_rejections),
  4,
  'un motif refusé n''écrit rien'
);

create function pg_temp.later_rejection_of_the_hour() returns text
language plpgsql as $$
declare
  current_hour constant timestamptz := date_trunc('hour', statement_timestamp(), 'UTC');
begin
  delete from app_private.stripe_webhook_rejections;
  insert into app_private.stripe_webhook_rejections (hour_start, reason, rejection_count, last_rejected_at)
  values (current_hour, 'signature_invalid', 1, current_hour);
  perform public.record_stripe_webhook_rejection('signature_invalid');
  return (
    select rejection_count || ':' || (last_rejected_at = statement_timestamp())
    from app_private.stripe_webhook_rejections
  );
end;
$$;

select is(
  pg_temp.later_rejection_of_the_hour(),
  '2:true',
  'un refus suivant de la même heure incrémente le compteur et avance l''instant du dernier refus'
);

-- Purge : seulement quand l'écriture crée la ligne de l'heure. Chaque scénario tient en une instruction.
select pg_temp.reset();

create function pg_temp.second_rejection_of_the_hour() returns text[]
language plpgsql as $$
begin
  perform public.record_stripe_webhook_rejection('signature_missing');
  perform pg_temp.reject(
    date_trunc('hour', statement_timestamp(), 'UTC') - interval '30 days 1 hour', 'signature_invalid', 5
  );
  perform public.record_stripe_webhook_rejection('signature_missing');
  return pg_temp.rejection_rows();
end;
$$;

select is(
  pg_temp.second_rejection_of_the_hour(),
  array['signature_invalid:5', 'signature_missing:2'],
  'un second refus dans la même heure ne purge pas : la tranche de plus de 30 jours reste'
);

-- Heure suivante : la ligne de l'heure en cours passe à l'heure précédente, et le refus suivant crée la sienne.
create function pg_temp.first_rejection_of_the_next_hour() returns text[]
language plpgsql as $$
begin
  update app_private.stripe_webhook_rejections
  set hour_start = hour_start - interval '1 hour'
  where hour_start = date_trunc('hour', statement_timestamp(), 'UTC');
  perform pg_temp.reject(
    date_trunc('hour', statement_timestamp(), 'UTC') - interval '29 days', 'signature_missing', 7
  );
  perform public.record_stripe_webhook_rejection('signature_missing');
  return pg_temp.rejection_rows();
end;
$$;

select is(
  pg_temp.first_rejection_of_the_next_hour(),
  array['signature_missing:7', 'signature_missing:2', 'signature_missing:1'],
  'le premier refus de l''heure suivante supprime les tranches de plus de 30 jours et garde les plus récentes'
);

-- stripe.webhook.rejected -------------------------------------------------------------------------------------------
-- Passage à 10:30 : tranches de 10:00 et 09:00 dans la fenêtre, 08:00 hors fenêtre, 11:00 pas encore commencée.

select pg_temp.reset();
select pg_temp.reject('2026-12-20 10:00+00', 'signature_invalid', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(pg_temp.alert('stripe.webhook.rejected'), 'none', 'une signature invalide n''ouvre rien');

select pg_temp.reject('2026-12-20 09:00+00', 'signature_invalid', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  -- Critique : un secret mal posé fait refuser toutes les livraisons (20270105000900).
  'open:critical',
  'deux signatures invalides sur l''heure en cours et la précédente ouvrent l''alerte en critique'
);

select is(
  pg_temp.details('stripe.webhook.rejected'),
  '{"mode_mismatch": 0, "signature_invalid": 2, "signature_missing": 0, "last_rejected_at": "2026-12-20T10:05:00+00:00"}'::jsonb,
  'détail : un nombre par motif et l''instant du dernier refus, rien d''autre'
);

select pg_temp.reset();
select pg_temp.reject('2026-12-20 10:00+00', 'signature_invalid', 1);
select pg_temp.reject('2026-12-20 08:00+00', 'signature_invalid', 5);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'none',
  'une tranche commencée il y a plus de 2 heures n''est pas comptée'
);

select pg_temp.reset();
select pg_temp.reject('2026-12-20 11:00+00', 'mode_mismatch', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'none',
  'une tranche qui commence après l''instant évalué n''est pas comptée'
);

select pg_temp.reset();
select pg_temp.reject('2026-12-20 10:00+00', 'signature_missing', 1000);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(pg_temp.alert('stripe.webhook.rejected'), 'none', 'les signatures absentes n''ouvrent pas l''alerte');
select is(
  public.evaluate_stripe_webhook_signals('2026-12-20 10:30+00') #>> '{rejected,signature_missing}',
  '1000',
  'les signatures absentes sont comptées dans le détail'
);

select pg_temp.reset();
select pg_temp.reject('2026-12-20 09:00+00', 'mode_mismatch', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'open:critical',
  'un seul refus de mode dans la fenêtre ouvre l''alerte en critique'
);

select pg_temp.reject('2026-12-20 10:00+00', 'signature_invalid', 4);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'open:critical',
  'un refus de mode et des signatures invalides : une seule alerte, critique'
);

select pg_temp.reset();
select pg_temp.reject('2026-12-20 08:00+00', 'mode_mismatch', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'none',
  'un refus de mode d''une tranche hors fenêtre n''ouvre rien'
);

-- Résolution : deux heures saines, par app_private.sync_operational_alert.
select pg_temp.reset();
select pg_temp.reject('2026-12-20 10:00+00', 'mode_mismatch', 1);
select pg_temp.evaluate('2026-12-20 10:30+00');
select pg_temp.evaluate('2026-12-20 12:00+00');
select pg_temp.evaluate('2026-12-20 14:00+00');
select is(
  pg_temp.alert('stripe.webhook.rejected'),
  'resolved:critical',
  'l''alerte se referme deux heures après la sortie du dernier refus de la fenêtre'
);

-- stripe.webhook.unrecovered ----------------------------------------------------------------------------------------
-- Passage à 10:30. Empreintes attendues (12 premiers caractères hexadécimaux du SHA-256 de l'identifiant) :
-- evt_late ac4f76b90c9f, evt_a eff4ea5d5a29, evt_b 924e31c4983a, evt_105 e8de72d957ed, evt_005 6566ecadefcc.

select pg_temp.reset();
select pg_temp.failed('evt_recent', 'charge.refunded', '2026-12-20 09:00+00', '2026-12-20 09:31+00');
select pg_temp.failed('evt_one_hour', 'charge.refunded', '2026-12-20 09:00+00', '2026-12-20 09:30+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.unrecovered'),
  'none',
  'un échec dont la dernière tentative a une heure ou moins reste à stripe.webhook.unhealthy'
);

select pg_temp.failed('evt_late', 'charge.refunded', '2026-12-20 09:00+00', '2026-12-20 09:29:59+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.unrecovered'),
  'open:critical',
  'un échec dont la dernière tentative a plus d''une heure ouvre l''alerte'
);
select is(
  pg_temp.members('stripe.webhook.unrecovered'),
  array['evt:ac4f76b90c9f'],
  'seul l''échec de plus d''une heure est membre, par son empreinte et non son identifiant'
);

select pg_temp.reset();
select pg_temp.failed('evt_week', 'charge.refunded', '2026-12-13 10:30+00', '2026-12-13 12:00+00');
select pg_temp.failed('evt_done', 'charge.refunded', '2026-12-20 01:00+00', '2026-12-20 02:00+00', 'processed');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.unrecovered'),
  'none',
  'un échec reçu il y a 7 jours ou plus, et un événement traité, n''ouvrent rien'
);

select pg_temp.failed('evt_six_days', 'charge.refunded', '2026-12-13 10:30:01+00', '2026-12-13 12:00+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.unrecovered'),
  'open:critical',
  'un échec reçu depuis moins de 7 jours ouvre l''alerte'
);

select pg_temp.reset();
select pg_temp.failed('evt_other', 'payment_intent.created', '2026-12-20 01:30+00', '2026-12-20 02:00+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.alert('stripe.webhook.unrecovered'),
  'open:critical',
  'tout échec non rattrapé ouvre l''alerte en critique, quel que soit son type'
);

select pg_temp.failed('evt_dispute', 'charge.dispute.closed', '2026-12-20 01:00+00', '2026-12-20 03:00+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.details('stripe.webhook.unrecovered'),
  '{"failed_events": 2, "failed_by_event_type": {"charge.dispute.closed": 1, "payment_intent.created": 1}, "oldest_received_at": "2026-12-20T01:00:00+00:00"}'::jsonb,
  'détail : nombre, nombre par type, réception du plus ancien ; aucun identifiant d''événement'
);

-- Membres et « Incident aggravé ».
select pg_temp.reset();
select pg_temp.failed('evt_a', 'charge.refunded', '2026-12-20 01:00+00', '2026-12-20 02:00+00');
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  pg_temp.notification('stripe.webhook.unrecovered'),
  'opened:pending:v1',
  'le premier échec ouvre l''alerte'
);

select pg_temp.deliver('stripe.webhook.unrecovered');
select pg_temp.evaluate('2026-12-20 11:00+00');
select is(
  pg_temp.notification('stripe.webhook.unrecovered'),
  'opened:delivered:v1',
  'le même échec ne renotifie pas'
);

select pg_temp.failed('evt_b', 'invoice.payment_failed', '2026-12-20 03:00+00', '2026-12-20 04:00+00');
select pg_temp.evaluate('2026-12-20 11:30+00');
select is(
  pg_temp.notification('stripe.webhook.unrecovered'),
  'escalated:pending:v2',
  'un nouvel échec sur une alerte ouverte et notifiée envoie « Incident aggravé »'
);
select is(
  pg_temp.members('stripe.webhook.unrecovered'),
  array['evt:924e31c4983a', 'evt:eff4ea5d5a29'],
  'l''empreinte du nouvel échec rejoint l''ensemble notifié'
);

-- Borne : 100 membres, les reçus le plus récemment.
select pg_temp.reset();
select pg_temp.failed(
  format('evt_%s', lpad(n::text, 3, '0')),
  'charge.refunded',
  '2026-12-20 00:00+00'::timestamptz + make_interval(mins => n),
  '2026-12-20 08:00+00'
)
from generate_series(1, 105) as n;
select pg_temp.evaluate('2026-12-20 10:30+00');
select is(
  cardinality(pg_temp.members('stripe.webhook.unrecovered')),
  100,
  'au plus 100 membres'
);
select ok(
  'evt:e8de72d957ed' = any(pg_temp.members('stripe.webhook.unrecovered'))
    and not ('evt:6566ecadefcc' = any(pg_temp.members('stripe.webhook.unrecovered'))),
  'les membres sont les échecs reçus le plus récemment'
);
select ok(
  (
    select bool_and(member ~ '^evt:[0-9a-f]{12}$')
    from unnest(pg_temp.members('stripe.webhook.unrecovered')) as member
  ),
  'chaque membre est une empreinte « evt: » suivie de 12 caractères hexadécimaux'
);
select is(
  (pg_temp.details('stripe.webhook.unrecovered') ->> 'failed_events')::integer,
  105,
  'le détail compte tous les échecs, au-delà des 100 membres'
);
select is(
  pg_temp.details('stripe.webhook.unrecovered') ->> 'oldest_received_at',
  '2026-12-20T00:01:00+00:00',
  'le détail porte la réception du plus ancien échec, hors des 100 membres compris'
);

-- Index ---------------------------------------------------------------------------------------------------------------

select is(
  (
    select pg_get_expr(indpred, indrelid)
    from pg_index
    where indexrelid = 'public.stripe_webhook_events_failed_received_at_idx'::regclass
  ),
  '(processing_status = ''failed''::text)',
  'l''index ne porte que les événements en échec'
);

select is(
  (
    select array_agg(attname::text)
    from pg_index
    join pg_attribute on attrelid = indrelid and attnum = any(indkey)
    where indexrelid = 'public.stripe_webhook_events_failed_received_at_idx'::regclass
  ),
  array['received_at'],
  'l''index porte sur l''instant de réception'
);

select * from finish();

rollback;
