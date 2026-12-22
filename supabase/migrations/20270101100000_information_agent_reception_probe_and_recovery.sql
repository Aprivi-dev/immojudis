-- Agent d'information : preuve automatique de la réception, réponses sans jeton, alertes de blocage et d'attente.
--
-- 1. Sonde d'aller-retour. Le pilote envoie un message à une adresse du domaine de réception, avec un jeton signé
--    (src/lib/information-agent/roundtrip-probe-token.ts) ; le webhook réel le reçoit, vérifie signature, échéance,
--    expéditeur et authentification, puis inscrit la preuve ici.
--    - public.information_agent_roundtrip_probes : une ligne par sonde. Aucune adresse, aucun contenu.
--    - public.claim_information_agent_roundtrip_probe : réserve une sonde AVANT l'envoi, au plus une par 24 heures, et
--      fixe son échéance (2 heures).
--    - public.prove_information_agent_roundtrip_probe : inscrit la preuve, une seule fois, avant l'échéance, avec
--      l'identifiant du message reçu chez le fournisseur.
--    - public.refuse_information_agent_roundtrip_probe : garde la raison d'une sonde non prouvée, pour l'alerte.
--    - public.information_agent_roundtrip_proof : la sonde prouvée devient une troisième nature de preuve (`probe`).
--      Le garde du mode réel (public.set_information_agent_autopilot_mode) et l'application lisent déjà cette seule
--      fonction : ni l'un ni l'autre n'a sa propre liste. La limite de 30 jours ne change pas.
--    - public.purge_information_agent_autopilot, reprise en entier de 20261110230000 : efface aussi les sondes de plus
--      de 90 jours, à chaque purge hebdomadaire.
-- 2. Réponse sans jeton, rattachée par l'adresse exacte de son expéditeur authentifié
--    (`metadata.channel = 'email_without_token'`) : elle ne prouve pas que l'adresse à jeton fonctionne.
--    public.information_agent_roundtrip_reply_proofs, reprise en entier de 20261209100300, ne la compte pas.
--    public.attest_information_agent_roundtrip, reprise en entier de 20261110230000, lit cette même fonction au lieu
--    de sa propre copie des conditions ; elle garde ses exigences propres (dossier de l'administrateur, domaine
--    interne, 24 dernières heures).
-- 3. Reprise des messages non rattachés : quatre colonnes sur public.information_agent_unrouted_messages.
-- 4. Alertes :
--    - information_agent.autopilot.blocked : mode réel sans envoi possible depuis plus de 24 heures. Règle évaluée par
--      l'application (src/lib/information-agent/autopilot-blockage.ts), alerte écrite ici.
--    - information_agent.roundtrip.missing et information_agent.review.waiting, évaluées ici par
--      public.evaluate_information_agent_followup_health. Des nombres, des dates et des codes ; aucun nom, aucun
--      contenu, aucun identifiant. public.information_agent_replies_waiting_review est la seule définition d'une
--      réponse en attente de relecture, lue aussi par le résumé quotidien (src/lib/replies-review-digest.ts).
--
-- DÉPLOIEMENT : appliquer AVANT le code, qui appelle ces fonctions et lit ces colonnes. L'ancien code continue de
-- fonctionner : colonnes nullables ou avec valeur par défaut, mêmes signatures, et il n'envoie aucune sonde.
--
-- Verrous : ACCESS EXCLUSIVE bref sur public.information_agent_unrouted_messages (colonnes sans réécriture ; contrainte validée sur une table de très petite taille). Le reste ne touche que le catalogue.
--
-- RETOUR ARRIÈRE : revenir d'abord à l'ancien code, puis rejouer dans une nouvelle migration la définition de
-- public.information_agent_roundtrip_proof de 20261209100300, elle seule : l'ancien code ne reconnaît pas la nature
-- `probe` et, tant que la fonction la rend, tient l'aller-retour pour non prouvé et n'envoie rien. Garder
-- public.information_agent_roundtrip_reply_proofs telle qu'ici : des réponses sans jeton déjà rattachées restent en
-- base, et l'ancienne définition les prendrait pour des preuves. Le reste peut demeurer.
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. Sondes --------------------------------------------------------------------------------------------------------
create table public.information_agent_roundtrip_probes (
  id bigint generated always as identity primary key,
  sent_at timestamptz not null,
  expires_at timestamptz not null,
  proven_at timestamptz,
  proven_email_id text,
  refusal_code text,
  constraint information_agent_roundtrip_probes_window_check check (expires_at > sent_at),
  -- Aucune preuve sans message reçu.
  constraint information_agent_roundtrip_probes_proof_check check (
    (proven_at is null and proven_email_id is null)
    or (proven_at is not null and char_length(proven_email_id) between 1 and 200)
  ),
  constraint information_agent_roundtrip_probes_refusal_check check (
    refusal_code in (
      'send_failed', 'expired', 'sender_mismatch', 'sender_not_authenticated', 'sender_authentication_missing'
    )
  )
);

create index information_agent_roundtrip_probes_sent_idx
  on public.information_agent_roundtrip_probes (sent_at desc);

alter table public.information_agent_roundtrip_probes enable row level security;
revoke all on table public.information_agent_roundtrip_probes from public, anon, authenticated, service_role;
-- Lecture seule pour le serveur (public.information_agent_roundtrip_proof est SECURITY INVOKER) : les écritures
-- passent par les trois fonctions ci-dessous.
grant select on table public.information_agent_roundtrip_probes to service_role;

comment on table public.information_agent_roundtrip_probes is
  'Sondes automatiques de l''aller-retour de réception de l''agent d''information : envoi réservé, échéance, preuve (message réellement reçu par le webhook) ou raison du refus. Aucune adresse. Conservation : 90 jours (public.purge_information_agent_autopilot).';

create function public.claim_information_agent_roundtrip_probe(
  p_now timestamptz default statement_timestamp()
)
returns table (probe_id bigint, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- Deux réservations simultanées se suivent : la seconde voit la première.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('information_agent_roundtrip_probe', 0)
  );
  return query
  insert into public.information_agent_roundtrip_probes as created (sent_at, expires_at)
  select p_now, p_now + interval '2 hours'
  where not exists (
    select 1 from public.information_agent_roundtrip_probes recent
    where recent.sent_at > p_now - interval '24 hours'
  )
  returning created.id, created.expires_at;
end;
$function$;

create function public.prove_information_agent_roundtrip_probe(
  p_probe_id bigint,
  p_provider_email_id text,
  p_now timestamptz default statement_timestamp()
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if nullif(pg_catalog.btrim(p_provider_email_id), '') is null then
    raise exception using errcode = '22023', message = 'A received message is required to prove a round trip.';
  end if;
  update public.information_agent_roundtrip_probes probe
  set proven_at = p_now,
      proven_email_id = p_provider_email_id,
      refusal_code = null
  where probe.id = p_probe_id
    and probe.proven_at is null
    and p_now between probe.sent_at and probe.expires_at;
  return found;
end;
$function$;

create function public.refuse_information_agent_roundtrip_probe(
  p_probe_id bigint,
  p_refusal_code text
)
returns void
language sql
security definer
set search_path = ''
as $function$
  update public.information_agent_roundtrip_probes probe
  set refusal_code = p_refusal_code
  where probe.id = p_probe_id
    and probe.proven_at is null;
$function$;

revoke all on function public.claim_information_agent_roundtrip_probe(timestamptz)
  from public, anon, authenticated;
revoke all on function public.prove_information_agent_roundtrip_probe(bigint, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.refuse_information_agent_roundtrip_probe(bigint, text)
  from public, anon, authenticated;
grant execute on function public.claim_information_agent_roundtrip_probe(timestamptz) to service_role;
grant execute on function public.prove_information_agent_roundtrip_probe(bigint, text, timestamptz) to service_role;
grant execute on function public.refuse_information_agent_roundtrip_probe(bigint, text) to service_role;

comment on function public.claim_information_agent_roundtrip_probe(timestamptz) is
  'Réserve une sonde d''aller-retour avant son envoi : au plus une par 24 heures (aucune ligne sinon), échéance à 2 heures. Réservée à service_role.';
comment on function public.prove_information_agent_roundtrip_probe(bigint, text, timestamptz) is
  'Inscrit la preuve d''une sonde d''aller-retour reçue par le webhook : une seule fois, avant son échéance, avec l''identifiant du message reçu. Rend vrai si cet appel l''a inscrite. Réservée à service_role.';
comment on function public.refuse_information_agent_roundtrip_probe(bigint, text) is
  'Garde la raison pour laquelle une sonde d''aller-retour n''a pas prouvé la réception (envoi refusé, reçue trop tard, expéditeur différent, non authentifié ou sans verdict d''authentification). Sans effet sur une sonde prouvée. Réservée à service_role.';

-- Reprise en entier de 20261110230000, avec les sondes.
create or replace function public.purge_information_agent_autopilot(p_now timestamptz default statement_timestamp())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_events integer;
  v_exclusions integer;
begin
  -- La date de référence ne peut pas être dans le futur : un appel ne peut pas purger tout le journal d'un coup.
  p_now := least(coalesce(p_now, pg_catalog.statement_timestamp()), pg_catalog.statement_timestamp());
  perform pg_catalog.set_config('app.autopilot_purge', 'on', true);
  delete from public.information_agent_autopilot_events where at < p_now - interval '5 years';
  get diagnostics v_events = row_count;
  delete from public.information_agent_roundtrip_attestations where at < p_now - interval '5 years';
  perform pg_catalog.set_config('app.autopilot_purge', 'off', true);
  delete from public.information_agent_roundtrip_probes where sent_at < p_now - interval '90 days';
  delete from public.information_agent_autopilot_exclusions where created_at < p_now - interval '24 months';
  get diagnostics v_exclusions = row_count;
  return pg_catalog.jsonb_build_object('information_agent_autopilot_events', v_events, 'information_agent_autopilot_exclusions', v_exclusions);
end;
$$;

-- Reprise en entier de 20261209100300, avec la condition sur `channel`.
create or replace function public.information_agent_roundtrip_reply_proofs(p_now timestamptz default statement_timestamp())
returns table (proven_at timestamptz, case_id uuid, message_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(message.received_at, message.created_at), message.case_id, message.id
  from public.information_agent_messages message
  join public.information_agent_cases sent_case on sent_case.id = message.case_id
  where message.direction = 'inbound'
    and message.provider_message_id is not null
    and message.metadata ->> 'imported_manually' = 'false'
    and coalesce(message.metadata ->> 'channel', 'email') = 'email'
    and message.metadata ? 'inbound_processing'
    and coalesce(message.metadata -> 'inbound_processing' ->> 'reason', '') <> 'auto_reply'
    and message.metadata -> 'sender_authentication' ->> 'status' = 'pass'
    and message.metadata ->> 'sender_matches_recipient' = 'true'
    and sent_case.sent_at is not null
    and coalesce(message.received_at, message.created_at) >= sent_case.sent_at
    and coalesce(message.received_at, message.created_at) <= p_now;
$$;

comment on function public.information_agent_roundtrip_reply_proofs(timestamptz) is
  'Réponses réelles qui prouvent l''aller-retour de réception de l''agent : reçues par le webhook à l''adresse à jeton de leur dossier (pas une réponse rattachée par l''adresse de son expéditeur), pas une réponse automatique, expéditeur authentifié et identique au destinataire, dossier envoyé, reçues après l''envoi et pas dans le futur. Seule définition de ces conditions. Réservée à service_role.';

-- Reprise en entier de 20261110230000 : mêmes droits (create or replace les garde), mêmes exigences propres.
create or replace function public.attest_information_agent_roundtrip(p_admin_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := pg_catalog.statement_timestamp();
  v_message uuid;
  v_case uuid;
  v_email text;
begin
  select profile.email into v_email
  from public.user_profiles profile
  where profile.user_id = p_admin_id and profile.user_role = 'admin';
  if p_admin_id is null or not found then
    raise exception using errcode = '42501', message = 'Admin access required.';
  end if;

  -- Preuve : une réponse qui prouve l'aller-retour (conditions : information_agent_roundtrip_reply_proofs, seule
  -- définition), reçue dans les 24 dernières heures, sur un dossier de cet administrateur dont le destinataire est une
  -- adresse d'un domaine interne (liste blanche).
  select reply.message_id, reply.case_id into v_message, v_case
  from public.information_agent_roundtrip_reply_proofs(v_at) reply
  join public.information_agent_cases test_case on test_case.id = reply.case_id
  where reply.proven_at >= v_at - interval '24 hours'
    and test_case.created_by = p_admin_id
    and pg_catalog.split_part(test_case.normalized_recipient_email, '@', 2) in (
      select internal.domain from public.information_agent_internal_domains internal
    )
  order by reply.proven_at desc
  limit 1;
  if v_message is null then
    raise exception using errcode = '55000',
      message = 'Aucune réponse de test reçue et routée dans les 24 dernières heures : envoyez un message de test à une adresse interne, répondez-y, puis attendez qu''il arrive en revue.';
  end if;

  insert into public.information_agent_roundtrip_attestations (at, admin_id, message_id, case_id)
  values (v_at, p_admin_id, v_message, v_case);
  insert into public.information_agent_operations as ops (singleton, inbound_roundtrip_verified_at, inbound_roundtrip_verified_by, updated_at)
  values (true, v_at, p_admin_id, v_at)
  on conflict (singleton) do update set
    inbound_roundtrip_verified_at = excluded.inbound_roundtrip_verified_at,
    inbound_roundtrip_verified_by = excluded.inbound_roundtrip_verified_by,
    updated_at = excluded.updated_at;
  return v_at;
end;
$$;

create or replace function public.information_agent_roundtrip_proof(p_now timestamptz default statement_timestamp())
returns table (proven_at timestamptz, source text, case_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select proofs.proven_at, proofs.source, proofs.case_id
  from (
    select ops.inbound_roundtrip_verified_at as proven_at, 'attestation'::text as source, null::uuid as case_id
    from public.information_agent_operations ops
    where ops.singleton and ops.inbound_roundtrip_verified_at <= p_now
    union all
    select ops.inbound_roundtrip_proved_at, 'reply'::text, ops.inbound_roundtrip_proved_case_id
    from public.information_agent_operations ops
    where ops.singleton and ops.inbound_roundtrip_proved_at <= p_now
    union all
    (
      select reply.proven_at, 'reply'::text, reply.case_id
      from public.information_agent_roundtrip_reply_proofs(p_now) reply
      order by reply.proven_at desc
      limit 1
    )
    union all
    (
      select probe.proven_at, 'probe'::text, null::uuid
      from public.information_agent_roundtrip_probes probe
      where probe.proven_at <= p_now
      order by probe.proven_at desc
      limit 1
    )
  ) proofs
  order by proofs.proven_at desc
  limit 1;
$$;

comment on function public.information_agent_roundtrip_proof(timestamptz) is
  'Preuve la plus récente de l''aller-retour de réception de l''agent : attestation manuelle, réponse réelle (trace durable de information_agent_operations ou calcul à la volée) ou sonde automatique reçue (information_agent_roundtrip_probes). Rend la date, la nature (attestation, reply, probe) et le dossier ; jamais d''adresse. Réservée à service_role.';

-- 2. Reprise des messages non rattachés ----------------------------------------------------------------------------
alter table public.information_agent_unrouted_messages
  add column recovery_status text,
  add column recovery_checked_at timestamptz,
  add column recovery_attempts integer not null default 0,
  add column recovered_case_id uuid,
  add constraint information_agent_unrouted_messages_recovery_check check (
    recovery_status in ('not_attachable', 'attached', 'provider_unavailable', 'attempts_exhausted')
  );

comment on column public.information_agent_unrouted_messages.recovery_status is
  'Reprise d''un message reçu sans jeton : nul (pas encore examiné), not_attachable (rien ne désigne avec certitude un seul dossier ouvert), attached (rattaché à recovered_case_id), provider_unavailable (dossier trouvé, mais message effacé chez le fournisseur : à traiter à la main), attempts_exhausted (trop d''essais en échec : à traiter à la main).';
comment on column public.information_agent_unrouted_messages.recovery_checked_at is
  'Dernier essai de reprise : espace les essais après une panne passagère.';
comment on column public.information_agent_unrouted_messages.recovery_attempts is
  'Essais de reprise en échec (panne du fournisseur ou de la base).';
comment on column public.information_agent_unrouted_messages.recovered_case_id is
  'Dossier retrouvé par la reprise (sans clé étrangère : la ligne survit à la purge du dossier).';

-- 3. Alertes -------------------------------------------------------------------------------------------------------
create function public.sync_information_agent_autopilot_blocked_alert(
  p_active boolean,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_active is null then
    raise exception using errcode = '22023', message = 'The autopilot blocked alert state is required.';
  end if;
  perform app_private.sync_operational_alert(
    'information_agent.autopilot.blocked',
    'cron',
    'critical',
    coalesce(p_details, '{}'::jsonb),
    p_active
  );
end;
$function$;

revoke all on function public.sync_information_agent_autopilot_blocked_alert(boolean, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_information_agent_autopilot_blocked_alert(boolean, jsonb) to service_role;

comment on function public.sync_information_agent_autopilot_blocked_alert(boolean, jsonb) is
  'Ouvre ou referme l''alerte opérationnelle information_agent.autopilot.blocked (mode réel sans envoi possible depuis plus de 24 heures ; règle évaluée par l''application). Serveur seul (service_role).';

create function public.information_agent_replies_waiting_review()
returns setof public.information_agent_messages
language sql
stable
security invoker
set search_path = ''
as $function$
  select message.*
  from public.information_agent_messages message
  where message.direction = 'inbound'
    and message.metadata -> 'inbound_processing' ->> 'status' = 'review'
    and message.metadata ->> 'admin_handled_at' is null
    -- Plus rien à relire : le seul motif était de décider des informations, un administrateur les a toutes décidées, et
    -- aucune pièce n'a été refusée. Une décision automatique (reviewed_by nul : publication, clôture du dossier) ne
    -- vaut pas lecture de la réponse. Une réponse sans aucune information reste à lire.
    and not (
      message.metadata -> 'inbound_processing' ->> 'reason' is not distinct from 'candidate_or_attachment_review'
      and not (message.metadata ? 'rejected_attachment_count')
      and exists (
        select 1 from public.information_agent_fact_candidates fact where fact.message_id = message.id
      )
      and not exists (
        select 1 from public.information_agent_fact_candidates fact
        where fact.message_id = message.id
          and (fact.status in ('pending', 'conflict') or fact.reviewed_by is null)
      )
    );
$function$;

revoke all on function public.information_agent_replies_waiting_review() from public, anon, authenticated;
grant execute on function public.information_agent_replies_waiting_review() to service_role;

comment on function public.information_agent_replies_waiting_review() is
  'Réponses de l''agent d''information en attente de relecture : ni marquées comme traitées, ni closes de fait parce que toutes leurs informations ont été décidées par un administrateur, sans autre motif de relecture ni pièce refusée. Seule définition (alerte information_agent.review.waiting et résumé quotidien). Serveur seul (service_role).';

create function public.evaluate_information_agent_followup_health(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_probe public.information_agent_roundtrip_probes%rowtype;
  v_probe_missing boolean;
  v_today timestamptz := pg_catalog.date_trunc('day', p_now, 'Europe/Paris');
  v_replies integer;
  v_facts integer;
  v_overdue integer;
  v_sale_soon integer;
  v_oldest timestamptz;
  v_abandoned integer;
  v_details jsonb;
begin
  -- Dernière sonde échue. Elle manque tant qu'aucune preuve, de quelque nature que ce soit, n'est venue depuis son
  -- envoi : une sonde suivante encore en vol ne referme pas l'alerte. Pilote éteint : plus de sonde, rien à signaler.
  -- Sept jours sans nouvelle sonde : l'envoi est coupé volontairement (variables de l'application, que la base ne voit
  -- pas) ; une vieille sonde ne dit plus rien de la réception. RÈGLE LIÉE : loadRoundtripProbeOutlook
  -- (src/lib/information-agent/roundtrip-probe.ts).
  select probe.* into v_probe
  from public.information_agent_roundtrip_probes probe
  where probe.expires_at < p_now
    and probe.sent_at > p_now - interval '7 days'
  order by probe.sent_at desc
  limit 1;
  v_probe_missing := v_probe.id is not null
    and exists (
      select 1 from public.information_agent_autopilot_settings settings
      where settings.singleton and settings.mode <> 'off'
    )
    and not exists (
      select 1 from public.information_agent_roundtrip_proof(p_now) proof
      where proof.proven_at >= v_probe.sent_at
    );

  perform app_private.sync_operational_alert(
    'information_agent.roundtrip.missing',
    'cron',
    'critical',
    pg_catalog.jsonb_build_object(
      'sent_at', v_probe.sent_at,
      'expected_before', v_probe.expires_at,
      'reason', coalesce(v_probe.refusal_code, 'not_received'),
      'explanation', case coalesce(v_probe.refusal_code, 'not_received')
        when 'not_received' then 'Le site n''a rien reçu dans les deux heures.'
        when 'send_failed' then 'L''envoi du message de contrôle a échoué.'
        when 'expired' then 'Le message est revenu après deux heures.'
        when 'sender_mismatch' then 'Le message reçu venait d''un autre expéditeur.'
        when 'sender_not_authenticated' then 'Message reçu, mais son authentification (SPF, DKIM, DMARC) n''est pas valide.'
        when 'sender_authentication_missing' then 'Message reçu, mais le fournisseur ne donne aucun verdict d''authentification.'
      end,
      'runbook', 'docs/runbooks/information-agent.md, « Sonde automatique d’aller-retour »'
    ),
    v_probe_missing,
    p_now
  );

  -- Réponses et informations en attente d'une décision. RÈGLE LIÉE : les informations à décider sont celles de l'écran
  -- de relecture (src/lib/admin-information-agent.ts).
  with waiting as (
    select 'reply'::text as kind, coalesce(reply.received_at, reply.created_at) as since, sent_case.sale_id
    from public.information_agent_replies_waiting_review() reply
    join public.information_agent_cases sent_case on sent_case.id = reply.case_id
    union all
    select 'fact'::text, fact.created_at, fact.sale_id
    from public.information_agent_fact_candidates fact
    where fact.status in ('pending', 'conflict')
  ), dated as (
    select
      waiting.kind,
      waiting.since,
      waiting.since < p_now - interval '48 hours' as overdue,
      coalesce(
        sale.sale_date >= v_today and sale.sale_date < p_now + interval '5 days', false
      ) as sale_soon
    from waiting
    join public.auction_sales sale on sale.id = waiting.sale_id
  )
  select
    pg_catalog.count(*) filter (where dated.kind = 'reply')::integer,
    pg_catalog.count(*) filter (where dated.kind = 'fact')::integer,
    pg_catalog.count(*) filter (where dated.overdue)::integer,
    pg_catalog.count(*) filter (where dated.sale_soon)::integer,
    pg_catalog.min(dated.since)
  into v_replies, v_facts, v_overdue, v_sale_soon, v_oldest
  from dated
  where dated.overdue or dated.sale_soon;

  -- Lecture abandonnée : dix essais, le dernier en échec (`last_error` est remis à nul par un essai réussi).
  select pg_catalog.count(*)::integer into v_abandoned
  from public.information_agent_inbound_jobs job
  join public.information_agent_messages message on message.id = job.message_id
  where job.status = 'review'
    and job.attempts >= 10
    and job.last_error is not null
    and message.metadata ->> 'admin_handled_at' is null;

  v_details := pg_catalog.jsonb_build_object(
    'replies', v_replies,
    'facts', v_facts,
    'waiting_over_48h', v_overdue,
    'sale_within_5_days', v_sale_soon,
    'oldest_at', v_oldest,
    'abandoned_readings', v_abandoned
  );
  perform app_private.sync_operational_alert(
    'information_agent.review.waiting',
    'cron',
    'warning',
    v_details,
    v_replies + v_facts + v_abandoned > 0,
    p_now
  );

  return v_details || pg_catalog.jsonb_build_object('roundtrip_probe_missing', v_probe_missing);
end;
$function$;

revoke all on function public.evaluate_information_agent_followup_health(timestamptz)
  from public, anon, authenticated;
grant execute on function public.evaluate_information_agent_followup_health(timestamptz) to service_role;

comment on function public.evaluate_information_agent_followup_health(timestamptz) is
  'Alertes de l''agent d''information sur ce qui attend : sonde d''aller-retour non revenue avant son échéance (information_agent.roundtrip.missing), réponses et informations en relecture depuis plus de 48 heures ou dont la vente a lieu dans moins de 5 jours, lectures abandonnées après dix essais (information_agent.review.waiting). Nombres, dates et codes seulement. Serveur seul (service_role).';

notify pgrst, 'reload schema';

commit;
