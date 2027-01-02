begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Agent d'information : les dates d'une demande envoyée restent après la suppression de sa vente.
--
-- RÈGLE. Le rythme des demandes se lit par destinataire, toutes ventes confondues : 30 jours entre deux demandes, pause après
-- une réponse, 6 mois après deux demandes sans réponse. Quand public.purge_expired_auction_sales supprime une vente :
--   1. une réponse en attente de relecture pour opposition possible (metadata.reply_awaits_review) vaut opposition : elle est
--      enregistrée pour l'adresse et les clés d'identité, à la date de la réponse, avec le motif unreviewed_reply_at_sale_purge.
--      Elle peut aussi demander l'accès ou l'effacement : une demande de droits (public.data_subject_requests, type
--      « objection ») est déposée, à traiter dans un mois à compter de la réponse. Son texte : tous les messages reçus qui
--      attendent cette relecture, sinon le dernier reçu, dans la limite de 4 000 caractères. Elle n'est pas déposée si une
--      demande d'opposition ou d'effacement est déjà ouverte pour cette adresse.
--      Ce dépôt écarté, ou l'échec d'un enregistrement, est signalé dans le journal de la base, sans adresse ni texte, et
--      n'arrête pas la purge ;
--   2. une demande envoyée (date d'envoi, identifiant du service d'envoi ou statut « sent »), ou peut-être partie (statut
--      « sending », ou metadata.send_outcome = 'unverified'), devient une demande vidée ;
--   3. toute autre demande est supprimée : brouillon, échec certain, simulation, demande jointe au dossier envoyé par une autre,
--      demande au greffe du référentiel des tribunaux (address_origin), demande à un destinataire opposé.
--
-- UNE DEMANDE VIDÉE garde : id, user_id, recipient_email, recipient_identity_keys, recipient_kind, status, approved_at, sent_at,
-- replied_at, created_at, updated_at, contribution_token_version (simple compteur), les versions de mentions (colonnes
-- obligatoires) et, dans metadata, les seules clés reply_pause_days, send_outcome, follows_silence et
-- reply_awaits_review. Celle-ci ne reste que si l'opposition n'a pas pu être enregistrée : elle bloque alors les envois à sa
-- place. user_id est obligatoire, et le plafond de validations par compte le lit. replied_at prend la réponse du dossier si
-- elle est plus récente : le dossier part avec la vente. sale_id et case_id sont nuls. Objet, corps et questions, obligatoires
-- et contrôlés par la table, portent un texte fixe. Ses messages et son abonnement au dossier sont supprimés.
-- Le nom du destinataire n'est présent que dans les clés d'identité (rôle, barreau ou ville, nom normalisé).
-- app_private.information_agent_mission_is_emptied est la seule définition : une demande sans vente après la réunion de deux
-- fiches garde son contenu et n'en est pas une.
--
-- DURÉE. 90 jours après la réponse ; sans réponse, 183 jours après la plus récente de l'approbation et de l'envoi. Par la purge
-- hebdomadaire. Les autres durées ne changent pas (21 jours, 12 mois, 24 mois), ni celle des adresses relevées : une demande
-- vidée ne les retient pas.
--
-- OPPOSITION. Elle suffit à bloquer les envois : les demandes vidées du destinataire sont supprimées dès qu'elle est enregistrée,
-- par adresse (fiche du registre) ou par clé d'identité ou de structure (liste d'opposition).
--
-- CE QUI LA COMPTE, CE QUI L'IGNORE. Les plafonds d'envoi par jour, par heure, par domaine et par compte la comptent. Les envois
-- à vérifier et les envois bloqués l'ignorent (alertes et arrêt du pilote) : sans dossier, personne ne peut plus les trancher.
-- Les plafonds par tribunal l'ignorent : le tribunal n'est pas gardé.
--
-- GARDE DES DESTINATAIRES. Détacher de sa vente une demande vidée passe, même pour un destinataire opposé ou en rebond
-- définitif. Toute autre écriture garde ses contrôles, y compris détacher une demande qui a son contenu.
--
-- Chaque fonction existante est reprise EN ENTIER de sa dernière définition : garde 20270105003420, durée des demandes
-- 20261023120000, purge hebdomadaire 20261101150000, purge des ventes 20270104190000, alertes 20261110220000, compteurs
-- 20270105003000, opposition 20261023120000.
--
-- DÉPLOIEMENT : la migration, puis le code du même lot. Lui seul écrit metadata.reply_awaits_review, seul déclencheur du dépôt
-- d'une demande de droits : rien n'est déposé entre les deux. Verrous : SHARE ROW EXCLUSIVE bref sur la liste d'opposition par
-- identité (déclencheur). Aucune ligne écrite par la migration ; la règle vaut pour les ventes purgées ensuite.
-- RETOUR ARRIÈRE : la migration d'abord, le code ensuite. Par une nouvelle migration : rejouer les sept corps
-- d'origine, puis supprimer le déclencheur et les fonctions créés ici.
-- Supprimer AVANT les demandes vidées (information_agent_mission_is_emptied) : les corps d'origine compteraient leurs envois à
-- vérifier et les garderaient 12 ou 24 mois. Un contenu vidé ne revient pas, une opposition enregistrée reste.

-- Garde de départ : chaque fonction porte le corps de sa migration d'origine, ou celui de cette migration (rejeu).
do $guard$
declare
  expected record;
  found_md5 text;
begin
  for expected in
    select * from (values
      ('app_private.guard_information_agent_mission_contact()', '75fae354312efbacf880b9d9d99fee47', 'd13048dd6bb21a45be84103b70bb3e50'),
      ('app_private.information_agent_mission_purge_due(public.information_agent_missions,timestamptz)', '93c53173feee9fc259b1df3f6c10553e', '2fd0820c6575b08b75df37ecdec07fe6'),
      ('app_private.purge_information_agent_data(timestamptz)', 'd86bb3eea33fe2cc05366efed456f69e', 'dada53108d367191ae4a4686bd6a9ba0'),
      ('public.purge_expired_auction_sales(timestamptz,integer)', 'c9fa202915f8349e4493531aa8975972', '29d9b586c9aba0fdfeacf329cb712d78'),
      ('public.evaluate_information_agent_health(timestamptz)', '5270943c3f82bd00c7b686455c8e4fcc', 'e0a84d365b43124d9cfcac811393f524'),
      ('public.information_agent_autopilot_stats(timestamptz)', '0b40a9ff39b4d585d76f6eabaee9980a', '05ee95ac4e748a0f99bff2b7165a2671'),
      ('app_private.apply_information_agent_identity_opposition()', '0067482d79238774a909618764d2daf5', '5dfab41d787d796f7d2aaeee12559cc7')
    ) as body(signature, before_md5, after_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = to_regprocedure(expected.signature);
    if found_md5 is null or found_md5 not in (expected.before_md5, expected.after_md5) then
      raise exception using
        errcode = '55000',
        message = format('Unexpected body for %s (md5 %s).', expected.signature, found_md5);
    end if;
  end loop;
end;
$guard$;

-- 1. La demande vidée -------------------------------------------------------------------------------------------------
create or replace function app_private.information_agent_emptied_body()
returns text language sql immutable set search_path = '' as $$
  select 'Contenu supprimé avec la vente.'::text;
$$;
revoke all on function app_private.information_agent_emptied_body() from public, anon, authenticated;
grant execute on function app_private.information_agent_emptied_body() to service_role;
comment on function app_private.information_agent_emptied_body() is
  'Corps fixe d''une demande vidée : la table exige un corps d''au moins 20 caractères.';

create or replace function app_private.information_agent_mission_is_emptied(p_mission public.information_agent_missions)
returns boolean language sql immutable set search_path = '' as $$
  select p_mission.sale_id is null
    and p_mission.case_id is null
    and p_mission.body_text = app_private.information_agent_emptied_body();
$$;
revoke all on function app_private.information_agent_mission_is_emptied(public.information_agent_missions)
  from public, anon, authenticated;
grant execute on function app_private.information_agent_mission_is_emptied(public.information_agent_missions) to service_role;
comment on function app_private.information_agent_mission_is_emptied(public.information_agent_missions) is
  'Vrai pour une demande vidée par la suppression de sa vente : seules ses dates et son destinataire restent, pour le rythme des demandes.';

create or replace function app_private.information_agent_recipient_is_opposed(p_email text, p_keys text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.information_agent_contacts contact
       where contact.normalized_email = lower(btrim(p_email)) and contact.opposition_status = 'opposed'
    )
    or app_private.information_agent_identity_is_blocked(p_keys)
    -- Domaine de l'adresse et domaines parents : même règle que public.information_agent_opposed_cases.
    or app_private.information_agent_identity_is_blocked(array(
      select 'structure|domain|' || array_to_string(domain.labels[first_label:], '.')
        from (select string_to_array(split_part(lower(btrim(p_email)), '@', 2), '.') as labels) domain
       cross join lateral generate_series(1, cardinality(domain.labels) - 1) as first_label
    ));
$$;
revoke all on function app_private.information_agent_recipient_is_opposed(text, text[]) from public, anon, authenticated;
grant execute on function app_private.information_agent_recipient_is_opposed(text, text[]) to service_role;
comment on function app_private.information_agent_recipient_is_opposed(text, text[]) is
  'Vrai si ce destinataire s''est opposé : son adresse, une de ses clés d''identité, ou le domaine de son adresse.';

create or replace function app_private.information_agent_unreviewed_reply_text(p_mission_id uuid, p_case_id uuid)
returns text language sql stable security invoker set search_path = '' as $$
  with received as (
    select message.id, message.body_text, coalesce(message.received_at, message.created_at) as at,
           -- Même définition que awaitsObjectionReview (src/lib/information-agent/reply-pause.ts).
           coalesce(
             message.metadata #>> '{inbound_processing,status}' = 'review'
               and message.metadata #>> '{inbound_processing,reason}' = 'possible_opposition'
               and coalesce(message.metadata ->> 'admin_handled_at', '') = '',
             false
           ) as awaits
      from public.information_agent_messages message
     where message.direction = 'inbound'
       and (message.mission_id = p_mission_id or message.case_id = p_case_id)
  ), ranked as (
    select received.*, bool_or(received.awaits) over () as any_awaits,
           row_number() over (order by received.at desc, received.id desc) as recency
      from received
  ), chosen as (
    select ranked.id, ranked.body_text, ranked.at, count(*) over () as n,
           sum(length(ranked.body_text) + 2) over () - 2 as total
      from ranked
     where ranked.awaits or (not ranked.any_awaits and ranked.recency = 1)
  )
  -- Au-delà de la limite, chaque message garde une part égale : un long message n'efface pas les suivants.
  select left(
           string_agg(
             case when chosen.total > 4000 then left(chosen.body_text, greatest(4002 / chosen.n - 2, 0)::integer) else chosen.body_text end,
             E'\n\n' order by chosen.at, chosen.id
           ),
           4000
         )
    from chosen;
$$;
revoke all on function app_private.information_agent_unreviewed_reply_text(uuid, uuid) from public, anon, authenticated;
grant execute on function app_private.information_agent_unreviewed_reply_text(uuid, uuid) to service_role;
comment on function app_private.information_agent_unreviewed_reply_text(uuid, uuid) is
  'Texte des messages reçus qui attendent une relecture pour opposition possible, du plus ancien au plus récent ; sinon le dernier reçu. 4 000 caractères au plus.';

create or replace function app_private.retire_information_agent_missions_of_sale(p_sale_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  awaiting record;
  kept_ids uuid[];
begin
  -- Avant toute lecture : un brouillon ne passe pas en envoi entre deux instructions. Même ordre que le traitement des réponses.
  perform 1 from public.information_agent_missions mission where mission.sale_id = p_sale_id order by mission.id for update;

  for awaiting in
    select mission.id, mission.case_id, mission.recipient_email, mission.recipient_identity_keys,
           coalesce(greatest(mission.replied_at, case_row.replied_at), now()) as opposed_at
      from public.information_agent_missions mission
      left join public.information_agent_cases case_row on case_row.id = mission.case_id
     where mission.sale_id = p_sale_id
       and mission.metadata ->> 'reply_awaits_review' = 'true'
     order by mission.id
  loop
    -- Avant l'opposition, dont le déclencheur peut supprimer la demande et ses messages.
    begin
      if exists (
        select 1 from public.data_subject_requests request
         where lower(btrim(request.requester_email)) = lower(btrim(awaiting.recipient_email))
           and request.request_type in ('objection', 'erasure')
           and request.status not in ('completed', 'rejected')
      ) then
        raise warning 'information-agent sale purge: privacy request already open for the recipient of request %', awaiting.id;
      else
        insert into public.data_subject_requests (
          requester_email, request_type, status, identity_status, submitted_at, due_at, message, metadata
        ) values (
          lower(btrim(awaiting.recipient_email)), 'objection', 'received', 'additional_verification_required',
          awaiting.opposed_at, awaiting.opposed_at + interval '1 month',
          app_private.information_agent_unreviewed_reply_text(awaiting.id, awaiting.case_id),
          -- source : PROFESSIONAL_PRIVACY_SOURCE (src/lib/privacy-request-types.ts).
          '{"source": "information_agent_professional_link", "origin": "unreviewed_reply_at_sale_purge"}'
        );
      end if;
    exception when others then
      raise warning 'information-agent sale purge: privacy request not recorded for request % (%)', awaiting.id, sqlstate;
    end;
    begin
      insert into public.information_agent_contacts as contact (email, opposition_status, opposed_at, identity_keys, metadata)
      values (
        awaiting.recipient_email, 'opposed', awaiting.opposed_at, awaiting.recipient_identity_keys,
        '{"opposition_reason": "unreviewed_reply_at_sale_purge"}'
      )
      -- Une opposition déjà enregistrée garde sa date et son motif.
      on conflict (scope_sale_id, normalized_email) do update
        set opposition_status = 'opposed', opposed_at = excluded.opposed_at, metadata = excluded.metadata
        where contact.opposition_status <> 'opposed';
    exception when others then
      raise warning 'information-agent sale purge: opposition not recorded for request % (%)', awaiting.id, sqlstate;
    end;
  end loop;

  select coalesce(array_agg(mission.id), '{}')
    into kept_ids
    from public.information_agent_missions mission
   where mission.sale_id = p_sale_id
     and (
       mission.sent_at is not null
       or mission.provider_message_id is not null
       or mission.status in ('sending', 'sent')
       or mission.metadata ->> 'send_outcome' = 'unverified'
     )
     and mission.metadata ->> 'address_origin' is distinct from 'court_registry_fallback'
     and not app_private.information_agent_recipient_is_opposed(mission.recipient_email, mission.recipient_identity_keys);

  delete from public.information_agent_missions mission
   where mission.sale_id = p_sale_id
     and mission.id <> all (kept_ids);
  delete from public.information_agent_messages message
   where message.mission_id = any (kept_ids);
  delete from public.information_agent_case_subscribers subscriber
   where subscriber.mission_id = any (kept_ids);

  update public.information_agent_missions mission
     set sale_id = null,
         case_id = null,
         replied_at = greatest(
           mission.replied_at,
           (select case_row.replied_at from public.information_agent_cases case_row where case_row.id = mission.case_id)
         ),
         recipient_name = null,
         reply_to_email = null,
         share_requester_email = false,
         subject = 'Demande vidée',
         body_text = app_private.information_agent_emptied_body(),
         question_keys = array['removed'],
         missing_information = '{}',
         sale_snapshot = '{}',
         approved_message_sha256 = null,
         followup_count = 0,
         last_followup_at = null,
         completed_at = null,
         provider_message_id = null,
         failure_reason = null,
         metadata = (
           select coalesce(jsonb_object_agg(kept.key, kept.value), '{}')
             from jsonb_each(mission.metadata) as kept
            where kept.key in ('reply_pause_days', 'send_outcome', 'follows_silence', 'reply_awaits_review')
         )
   where mission.id = any (kept_ids);
end;
$$;
revoke all on function app_private.retire_information_agent_missions_of_sale(uuid) from public, anon, authenticated;
grant execute on function app_private.retire_information_agent_missions_of_sale(uuid) to service_role;
comment on function app_private.retire_information_agent_missions_of_sale(uuid) is
  'Avant la suppression d''une vente : enregistre une réponse jamais relue comme opposition et demande de droits, vide ses demandes envoyées ou peut-être parties, supprime les autres. Appelée par purge_expired_auction_sales.';

-- 2. Garde des destinataires : détacher une demande vidée n'est pas un envoi ------------------------------------------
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
      or (
        new.sale_id is distinct from old.sale_id
        -- La purge d'une vente vide la demande et la détache : rien ne peut plus partir.
        and not app_private.information_agent_mission_is_emptied(new)
      );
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
revoke all on function app_private.guard_information_agent_mission_contact() from public, anon, authenticated;

-- 3. Purge des ventes -------------------------------------------------------------------------------------------------
create or replace function public.purge_expired_auction_sales(p_now timestamp with time zone DEFAULT statement_timestamp(), p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  sale_row public.auction_sales%rowtype;
  due_ids uuid[];
  undated_ids uuid[];
  given_back_ids uuid[];
  previous_id uuid;
  bridge_result record;
  deleted_count integer := 0;
  remaining_count integer;
begin
  if p_limit is null or p_limit < 1 or p_limit > 25 or p_now is null then
    raise exception using
      errcode = '22023',
      message = 'Retention requires a timestamp and batch size between 1 and 25.';
  end if;

  if not pg_try_advisory_xact_lock(
    hashtextextended('immojudis:outcome_catalogue_bridge:v1', 0)
  ) then
    return jsonb_build_object('deleted', 0, 'busy', true, 'remaining', null);
  end if;

  begin
    lock table public.auction_sales in share row exclusive mode nowait;
  exception when lock_not_available then
    return jsonb_build_object('deleted', 0, 'busy', true, 'remaining', null);
  end;

  select coalesce(array_agg(due.sale_id), '{}'), coalesce(array_agg(due.sale_id) filter (where due.undated), '{}')
    into due_ids, undated_ids
    from app_private.sales_due_for_purge(p_now) due;
  remaining_count := cardinality(due_ids);

  loop
    select sale.*
      into sale_row
      from public.auction_sales sale
     where sale.id = any(due_ids)
     order by sale.sale_date, sale.id
     limit least(p_limit, 1);
    exit when not found;

    select id
      into previous_id
      from public.auction_sales
     where id < sale_row.id
     order by id desc
     limit 1;

    begin
      select *
        into bridge_result
        from public.bridge_auction_sales_to_outcome_graph_batch(previous_id, 1);

      if not bridge_result.complete or bridge_result.next_cursor <> sale_row.id then
        raise exception 'Incomplete statistical archive before retention';
      end if;
    exception when check_violation or raise_exception then
      if sale_row.id <> all(undated_ids) then
        raise;
      end if;
      raise warning 'Undated sale % is kept, its statistical archive is refused: %', sale_row.id, sqlerrm;
      due_ids := array_remove(due_ids, sale_row.id);
      continue;
    end;

    insert into public.sale_retention_storage_queue(bucket, object_path)
      select storage_bucket, storage_path
        from public.information_agent_evidence_assets
       where sale_id = sale_row.id
         and storage_bucket = 'information-agent-evidence'
      union
      select 'information-agent-approved', metadata->>'approved_public_path'
        from public.information_agent_evidence_assets
       where sale_id = sale_row.id
         and nullif(metadata->>'approved_public_path', '') is not null
      union
      select 'information-agent-approved', file_path
        from public.auction_documents
       where source_url = sale_row.source_url
         and file_path like sale_row.id::text || '/%'
         and document_url like '%/storage/v1/object/public/information-agent-approved/%'
      on conflict (bucket, object_path) do nothing;


    insert into public.auction_sale_retention_tombstones(source_url, sale_date, expired_at)
    values (sale_row.source_url, coalesce(sale_row.sale_date, p_now), p_now)
    on conflict (source_url) do update
      set sale_date = case
        when public.auction_sale_retention_tombstones.sale_date is null then sale_row.sale_date
        else greatest(public.auction_sale_retention_tombstones.sale_date, excluded.sale_date)
      end,
      expired_at = greatest(public.auction_sale_retention_tombstones.expired_at, excluded.expired_at),
      reason = excluded.reason;
    delete from public.valuation_estimates
     where auction_sale_id = sale_row.id;
    perform app_private.retire_information_agent_missions_of_sale(sale_row.id);
    delete from public.lawyer_placement_events
     where sale_id = sale_row.id;
    delete from public.lawyer_referral_requests
     where sale_id = sale_row.id;
    delete from public.auction_observations
     where canonical_source_url = sale_row.source_url
        or source_url = sale_row.source_url;

    select array_agg(unlock_row.id)
      into given_back_ids
      from public.user_sale_unlocks unlock_row
     where unlock_row.sale_id = sale_row.id
       and sale_row.id = any(undated_ids)
       and coalesce(sale_row.status, '') not in ('postponed', 'adjudicated');
    delete from public.auction_sales
     where id = sale_row.id;
    -- Après la vente : auction_sales_carry_sale_unlocks a pu porter un déblocage sur la vente qui a repris cette annonce.
    delete from public.user_sale_unlocks
     where id = any(given_back_ids)
       and sale_id is null;

    deleted_count := deleted_count + 1;
    remaining_count := remaining_count - 1;
    exit;
  end loop;

  return jsonb_build_object(
    'deleted', deleted_count,
    'remaining', remaining_count,
    'busy', false
  );
end;
$function$;
revoke all on function public.purge_expired_auction_sales(timestamptz,integer) from public, anon, authenticated;
grant execute on function public.purge_expired_auction_sales(timestamptz,integer) to service_role;

-- 4. Purge hebdomadaire : 90 ou 183 jours pour une demande vidée, qui ne retient aucune adresse relevée ----------------------
create or replace function app_private.information_agent_mission_purge_due(
  p_mission public.information_agent_missions,
  p_now timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when app_private.information_agent_mission_is_emptied(p_mission)
      then case
        when p_mission.replied_at is not null then p_mission.replied_at <= p_now - interval '90 days'
        else coalesce(greatest(p_mission.approved_at, p_mission.sent_at), p_mission.created_at) <= p_now - interval '183 days'
      end
    when p_mission.replied_at is not null
      or p_mission.status in ('replied', 'completed')
      or exists (
        select 1
        from public.information_agent_messages message
        where message.direction = 'inbound'
          and (
            message.mission_id = p_mission.id
            or (p_mission.case_id is not null and message.case_id = p_mission.case_id)
          )
      )
      then coalesce(
        app_private.information_agent_mission_last_exchange_at(p_mission),
        p_mission.updated_at
      ) < p_now - interval '24 months'
    when app_private.information_agent_mission_sent_at(p_mission) is not null
      or p_mission.status = 'sent'
      then coalesce(
        app_private.information_agent_mission_sent_at(p_mission),
        p_mission.updated_at
      ) < p_now - interval '12 months'
    else p_mission.created_at < p_now - interval '21 days'
  end;
$$;
revoke all on function app_private.information_agent_mission_purge_due(public.information_agent_missions,timestamptz) from public, anon, authenticated;
grant execute on function app_private.information_agent_mission_purge_due(public.information_agent_missions,timestamptz) to service_role;

create or replace function app_private.purge_information_agent_data(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_missions integer := 0;
  deleted_cases integer := 0;
  deleted_contacts integer := 0;
  deleted_bounces integer := 0;
  due_case_ids uuid[];
begin
  delete from public.information_agent_missions mission
  where app_private.information_agent_mission_purge_due(mission, p_now);
  get diagnostics deleted_missions = row_count;

  -- Après les missions : un dossier qui n'a plus aucune demande rattachée suit sa propre durée.
  select coalesce(array_agg(shared_case.id), '{}'::uuid[])
  into due_case_ids
  from public.information_agent_cases shared_case
  where app_private.information_agent_case_purge_due(shared_case, p_now);

  if cardinality(due_case_ids) > 0 then
    -- Les fichiers d'abord : l'échec de la suppression des lignes annule aussi cette mise en file.
    insert into public.sale_retention_storage_queue (bucket, object_path)
    select asset.storage_bucket, asset.storage_path
    from public.information_agent_evidence_assets asset
    where asset.case_id = any (due_case_ids)
      and asset.storage_bucket = 'information-agent-evidence'
    union
    select 'information-agent-approved', asset.metadata ->> 'approved_public_path'
    from public.information_agent_evidence_assets asset
    where asset.case_id = any (due_case_ids)
      and nullif(asset.metadata ->> 'approved_public_path', '') is not null
    on conflict (bucket, object_path) do nothing;

    delete from public.information_agent_cases shared_case
    where shared_case.id = any (due_case_ids);
    get diagnostics deleted_cases = row_count;
  end if;

  -- Après les missions : une adresse qui n'a servi à aucun envoi disparaît 21 jours après son
  -- relevé, une adresse utilisée suit la demande qui la porte, tant que celle-ci a son contenu.
  delete from public.information_agent_contacts contact
  where contact.scope_sale_id is not null
    and contact.opposition_status <> 'opposed'
    and contact.bounce_status <> 'permanent'
    and coalesce(contact.observed_at, contact.created_at) < p_now - interval '21 days'
    and not exists (
      select 1
      from public.information_agent_missions mission
      where lower(btrim(mission.recipient_email)) = contact.normalized_email
        and not app_private.information_agent_mission_is_emptied(mission)
    );
  get diagnostics deleted_contacts = row_count;

  delete from public.information_agent_contacts contact
  where contact.bounce_status = 'permanent'
    and contact.opposition_status <> 'opposed'
    and coalesce(contact.bounced_at, contact.updated_at) < p_now - interval '12 months';
  get diagnostics deleted_bounces = row_count;

  return jsonb_build_object(
    'information_agent_missions', deleted_missions,
    'information_agent_cases', deleted_cases,
    'information_agent_contacts', deleted_contacts + deleted_bounces
  );
end;
$$;
revoke all on function app_private.purge_information_agent_data(timestamptz) from public, anon, authenticated;
grant execute on function app_private.purge_information_agent_data(timestamptz) to service_role;

-- 5. Alertes et compteurs du pilote : une demande vidée n'est ni à vérifier, ni bloquée --------------------------------
create or replace function public.evaluate_information_agent_health(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  stuck_mission_count integer;
  oldest_stuck_mission timestamptz;
  stuck_job_count integer;
  oldest_stuck_job timestamptz;
  blocked_run_count integer;
  oldest_blocked_run timestamptz;
  unverified_send_count integer;
  oldest_unverified_send timestamptz;
  recent_sent_count integer;
  recent_bounced_count integer;
  recent_complaint_count integer;
  unrouted_pending_count integer;
  oldest_unrouted_pending timestamptz;
  bounce_percent numeric;
  details jsonb;
begin
  select count(*)::integer, min(coalesce(mission.approved_at, mission.updated_at))
  into stuck_mission_count, oldest_stuck_mission
  from public.information_agent_missions mission
  where mission.status = 'sending'
    and mission.sent_at is null
    and coalesce(mission.approved_at, mission.updated_at) < p_now - interval '30 minutes'
    and not app_private.information_agent_mission_is_emptied(mission);

  select count(*)::integer, min(job.updated_at)
  into stuck_job_count, oldest_stuck_job
  from public.information_agent_inbound_jobs job
  where job.status in ('queued', 'processing', 'failed')
    and job.updated_at < p_now - interval '30 minutes'
    and greatest(job.available_at, coalesce(job.locked_at, job.available_at))
      < p_now - interval '30 minutes';

  select count(*)::integer, min(run.started_at)
  into blocked_run_count, oldest_blocked_run
  from public.operational_job_runs run
  where run.job_name like 'information-agent-%'
    and run.status = 'running'
    and run.started_at < p_now - interval '20 minutes';

  select count(*)::integer, min(mission.updated_at)
  into unverified_send_count, oldest_unverified_send
  from public.information_agent_missions mission
  where mission.status in ('sending', 'failed')
    and mission.metadata ->> 'send_outcome' = 'unverified'
    and not app_private.information_agent_mission_is_emptied(mission);

  select
    count(*)::integer,
    count(*) filter (where entry.status = 'bounced' and coalesce(entry.bounce_type, '') = 'permanent')::integer,
    count(*) filter (where entry.status = 'complained')::integer
  into recent_sent_count, recent_bounced_count, recent_complaint_count
  from public.email_send_log entry
  where entry.category = 'agent'
    and entry.mode not in ('test', 'internal')
    and entry.created_at >= p_now - interval '14 days'
    and entry.created_at <= p_now;
  bounce_percent := case when recent_sent_count > 0
    then round(recent_bounced_count * 100.0 / recent_sent_count, 1) else 0 end;

  select count(*)::integer, min(message.created_at)
  into unrouted_pending_count, oldest_unrouted_pending
  from public.information_agent_unrouted_messages message
  where message.status = 'pending'
    and message.created_at < p_now - interval '24 hours';

  details := jsonb_build_object(
    'stuck_missions', stuck_mission_count,
    'oldest_stuck_mission_at', oldest_stuck_mission,
    'stuck_inbound_jobs', stuck_job_count,
    'oldest_stuck_inbound_job_at', oldest_stuck_job,
    'blocked_cron_runs', blocked_run_count,
    'oldest_blocked_cron_run_at', oldest_blocked_run,
    'blocked_cron_maximum_age_minutes', 20,
    'unverified_sends', unverified_send_count,
    'oldest_unverified_send_at', oldest_unverified_send,
    'maximum_age_minutes', 30,
    'recent_sent', recent_sent_count,
    'recent_permanent_bounces', recent_bounced_count,
    'recent_bounce_percent', bounce_percent,
    'recent_complaints', recent_complaint_count,
    'unrouted_pending_over_24h', unrouted_pending_count
  );

  perform app_private.sync_operational_alert(
    'information_agent.mission.stuck',
    'cron',
    'warning',
    jsonb_build_object(
      'count', stuck_mission_count,
      'oldest_at', oldest_stuck_mission,
      'maximum_age_minutes', 30
    ),
    stuck_mission_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.inbound.stuck',
    'cron',
    case when stuck_job_count >= 5 then 'critical' else 'warning' end,
    jsonb_build_object(
      'count', stuck_job_count,
      'oldest_at', oldest_stuck_job,
      'maximum_age_minutes', 30
    ),
    stuck_job_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.cron.blocked',
    'cron',
    'warning',
    jsonb_build_object(
      'count', blocked_run_count,
      'oldest_started_at', oldest_blocked_run,
      'maximum_age_minutes', 20
    ),
    blocked_run_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.send.unverified',
    'cron',
    'warning',
    jsonb_build_object(
      'count', unverified_send_count,
      'oldest_at', oldest_unverified_send
    ),
    unverified_send_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.delivery.bounce_rate',
    'cron',
    case when bounce_percent >= 5 then 'critical' else 'warning' end,
    jsonb_build_object(
      'sent', recent_sent_count,
      'permanent_bounces', recent_bounced_count,
      'percent', bounce_percent,
      'window_days', 14,
      'warning_percent', 3,
      'critical_percent', 5
    ),
    recent_sent_count >= 10 and bounce_percent >= 3,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.delivery.complaint',
    'cron',
    'critical',
    jsonb_build_object(
      'complaints', recent_complaint_count,
      'window_days', 14
    ),
    recent_complaint_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'information_agent.unrouted.pending',
    'cron',
    'warning',
    jsonb_build_object(
      'count', unrouted_pending_count,
      'oldest_at', oldest_unrouted_pending,
      'maximum_age_hours', 24
    ),
    unrouted_pending_count > 0,
    p_now
  );

  return details;
end;
$$;
revoke all on function public.evaluate_information_agent_health(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_information_agent_health(timestamptz) to service_role;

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
      where m.metadata ->> 'send_outcome' = 'unverified' and m.status in ('sending', 'failed')
        and not app_private.information_agent_mission_is_emptied(m)),
    'stuck_sending', (select pg_catalog.count(*) from public.information_agent_missions m
      where m.status = 'sending' and m.sent_at is null and coalesce(m.approved_at, m.updated_at) < p_now - interval '30 minutes'
        and not app_private.information_agent_mission_is_emptied(m)),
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

-- 6. Opposition : les demandes vidées du destinataire sont supprimées ---------------------------------------------------
create or replace function app_private.apply_information_agent_identity_opposition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized text := lower(btrim(new.email));
  known_keys text[];
begin
  if new.opposition_status <> 'opposed'
    and cardinality(coalesce(new.identity_keys, '{}'::text[])) > 0
    and app_private.information_agent_identity_is_blocked(new.identity_keys) then
    new.opposition_status := 'opposed';
    new.opposed_at := coalesce(new.opposed_at, now());
  end if;

  if new.opposition_status = 'opposed' then
    new.opposed_at := coalesce(new.opposed_at, now());
    new.display_name := null;
    new.source_name := null;
    new.source_url := null;
    new.source_kind := null;
    new.source_directory_name := null;
    new.observed_at := null;
    new.observed_by := null;
    new.observed_by_user_id := null;
    new.provenance := '[]'::jsonb;
    -- Seul le motif posé par la purge d'une vente reste : il dit qu'aucune personne n'a relu la réponse.
    new.metadata := case
      when new.metadata ->> 'opposition_reason' = 'unreviewed_reply_at_sale_purge'
        then jsonb_build_object('opposition_reason', 'unreviewed_reply_at_sale_purge')
      else '{}'::jsonb
    end;

    begin
      select coalesce(array_agg(clean.item order by clean.item), '{}'::text[])
      into known_keys
      from (
        select distinct raw.item
        from (
          select unnest(contact.identity_keys) as item
          from public.information_agent_contacts contact
          where contact.normalized_email = normalized
          union all
          select unnest(mission.recipient_identity_keys) as item
          from public.information_agent_missions mission
          where lower(btrim(mission.recipient_email)) = normalized
          union all
          select unnest(coalesce(new.identity_keys, '{}'::text[])) as item
        ) raw
        where char_length(raw.item) between 3 and 400
          and raw.item = lower(raw.item)
        order by raw.item
        limit 64
      ) clean;

      new.identity_keys := known_keys;
      insert into public.information_agent_identity_oppositions (identity_key, opposed_at)
      select known_item, new.opposed_at
      from unnest(known_keys) as known_item
      on conflict (identity_key) do nothing;
    exception when others then
      raise warning 'information-agent opposition: identity keys not recorded (%)', sqlerrm;
      new.identity_keys := '{}'::text[];
    end;

    begin
      delete from public.information_agent_contacts contact
      where contact.normalized_email = normalized
        and contact.scope_sale_id is not null
        and contact.id is distinct from new.id;
      delete from public.information_agent_missions mission
      where lower(btrim(mission.recipient_email)) = normalized
        and (
          (
            mission.status in ('draft', 'cancelled', 'failed')
            and mission.sent_at is null
            and mission.provider_message_id is null
          )
          or app_private.information_agent_mission_is_emptied(mission)
        );
    exception when others then
      raise warning 'information-agent opposition: related rows not deleted (%)', sqlerrm;
    end;
  end if;
  return new;
end;
$$;
revoke all on function app_private.apply_information_agent_identity_opposition() from public, anon, authenticated;

create or replace function app_private.forget_emptied_information_agent_missions_of_opposed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.information_agent_missions mission
   where app_private.information_agent_mission_is_emptied(mission)
     and app_private.information_agent_recipient_is_opposed(mission.recipient_email, mission.recipient_identity_keys);
  return null;
exception when others then
  -- L'opposition s'enregistre toujours ; la ligne part alors à son échéance.
  raise warning 'information-agent opposition: emptied requests not deleted (%)', sqlstate;
  return null;
end;
$$;
revoke all on function app_private.forget_emptied_information_agent_missions_of_opposed() from public, anon, authenticated;
comment on function app_private.forget_emptied_information_agent_missions_of_opposed() is
  'Après l''ajout d''une clé à la liste d''opposition : supprime les demandes vidées des destinataires opposés.';

create or replace trigger information_agent_identity_oppositions_forget_emptied
  after insert on public.information_agent_identity_oppositions
  for each statement execute function app_private.forget_emptied_information_agent_missions_of_opposed();

commit;
