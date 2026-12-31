begin;

set local lock_timeout = '5s';

-- Ventes débloquées complétées : ce qui manquait à une fiche et qui arrive (décision du propriétaire du 31/12/2026).
--
-- RÈGLE.
--   1. app_private.sale_information_states garde, par vente visible, les informations déjà connues et la date où chacune
--      l'est devenue. Une information y entre une fois et n'en sort jamais : disparue puis revenue, relue d'une autre
--      source ou recalculée, elle n'est pas un complément.
--   2. Un complément est une information devenue connue après le début du suivi de la vente ET après le déblocage. Un
--      changement de valeur n'en est pas un.
--   3. Restent muets : tout ce que la vente montrait au début du suivi, une pièce déjà présente dont le type est
--      reconnu plus tard, et ce qui apparaît après une interruption du suivi de plus de trois jours (date inconnue).
--   4. L'état est par vente, pas par compte : une seule lecture par vente et par jour, et la date du déblocage suffit à
--      dire ce qui est nouveau pour chacun. user_sale_watch_snapshots, par compte et réservé à l'offre Analyse, ne suit que
--      des changements de valeur.
--   5. Email : au plus un par compte et par jour de Paris, réservé avant l'envoi (claim_sale_completion_email). Un envoi
--      en échec n'est repris que le jour même : il a pu partir. Un email refusé pour limite n'est pas parti : l'envoi
--      efface sa réservation, il est dû de nouveau. Audience :
--      déblocage en cours de validité, adresse confirmée, ni administrateur ni accès Analyse, non opposé ; vente visible
--      et à venir.
--
-- Rien n'est suivi ni envoyé par cette migration : la tâche /api/cron/sale-completions fait tout, derrière
-- SALE_COMPLETION_EMAIL_MODE (off par défaut). Sans elle, aucun état n'existe et le déclencheur du déblocage ne fait rien.
--
-- ORDRE : avant le code.
-- VERROU : le déclencheur prend SHARE ROW EXCLUSIVE sur user_sale_unlocks, quelques millisecondes.
-- RETOUR ARRIÈRE : reprendre app_private.carry_sale_user_data_to_merged_sale de 20261118100200, puis supprimer le
-- déclencheur, les fonctions et les trois tables de cette migration.

-- Garde de départ : la fonction de fusion porte le corps de 20261118100200, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.carry_sale_user_data_to_merged_sale()');
  if found_md5 is distinct from '8bcdbab81de4b9af9d316adac0e24127' and found_md5 is distinct from '63898fd00f032c2b3157fd9eb50759f2' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.carry_sale_user_data_to_merged_sale() (md5 %s).', found_md5);
  end if;
end
$guard$;

-- 1. Informations connues d'une vente ----------------------------------------------------------------------------
create table if not exists app_private.sale_information_states (
  sale_id uuid primary key references public.auction_sales (id) on delete cascade,
  baseline_at timestamptz not null,
  observed_at timestamptz not null,
  known jsonb not null default '{}'::jsonb check (pg_catalog.jsonb_typeof(known) = 'object')
);

comment on table app_private.sale_information_states is
  'Par vente suivie : début du suivi, dernière observation, et date où chaque information est devenue connue ({type: date}). Une information n''en sort jamais. Écrite par app_private.observe_sale_information seulement.';

alter table app_private.sale_information_states enable row level security;
revoke all on table app_private.sale_information_states from public, anon, authenticated, service_role;

-- Les informations présentes sur la fiche, avec, pour une pièce typée, la date de la plus ancienne pièce de ce type.
-- Mêmes types que SALE_INFORMATION_KINDS (src/lib/sale-completion.ts).
create or replace function app_private.sale_present_information(p_sale_id uuid)
returns table (kind text, piece_created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $function$
  with sale as (
    select * from public.auction_sales where id = p_sale_id
  ),
  piece as (
    select document.document_type, document.created_at
    from sale
    join public.auction_documents document on document.source_url = sale.source_url
    where document.document_type is distinct from 'source_listing'
  )
  select 'surface', null::timestamptz from sale where sale.app_surface_m2 > 0
  union all
  select 'occupation', null from sale
   where pg_catalog.lower(pg_catalog.btrim(coalesce(sale.occupancy_status, ''))) not in ('', 'unknown', 'inconnu')
  union all
  select 'visites', null from sale
   where case when pg_catalog.jsonb_typeof(sale.visit_dates) = 'array'
              then pg_catalog.jsonb_array_length(sale.visit_dates) > 0 else false end
  union all
  select 'adresse', null from sale
   where pg_catalog.btrim(coalesce(sale.address, '')) <> ''
     and app_private.sale_location_precision(sale.raw_payload) in ('address', 'parcel')
  union all
  select 'piece', null where exists (select 1 from piece)
  union all
  select 'cahier_conditions', min(piece.created_at) from piece
   where piece.document_type in ('cahier_conditions', 'cahier_conditions_vente') having count(*) > 0
  union all
  select 'proces_verbal', min(piece.created_at) from piece
   where piece.document_type in ('proces_verbal', 'pv_descriptif', 'pv_huissier', 'pv_notaire') having count(*) > 0
  union all
  select 'diagnostics', min(piece.created_at) from piece
   where piece.document_type in ('diagnostics', 'diagnostics_techniques') having count(*) > 0
  union all
  select 'lecture', null from sale
    join public.auction_document_readings reading on reading.sale_id = sale.id
   where reading.status = 'completed'
     and case when pg_catalog.jsonb_typeof(reading.points) = 'array'
              then pg_catalog.jsonb_array_length(reading.points) > 0 else false end
     and not exists (
       select 1 from public.document_reading_exclusions exclusion where exclusion.source_url = sale.source_url
     )
  union all
  select 'estimation', null from sale
    join public.auction_sale_market_estimates estimate on estimate.auction_sale_id = sale.id
   where estimate.actionable and estimate.value_p50_eur is not null;
$function$;

revoke all on function app_private.sale_present_information(uuid) from public, anon, authenticated;
grant execute on function app_private.sale_present_information(uuid) to service_role;

-- Relève les ventes données. p_start : commencer le suivi des ventes qui n'en ont pas encore.
create or replace function app_private.observe_sale_information(
  p_sale_ids uuid[], p_now timestamptz, p_start boolean
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
begin
  with present as (
    select target.sale_id, state.baseline_at, state.observed_at, state.known,
           information.kind, information.piece_created_at
    from (select distinct pg_catalog.unnest(p_sale_ids) as sale_id) target
    left join app_private.sale_information_states state on state.sale_id = target.sale_id
    left join lateral app_private.sale_present_information(target.sale_id) information on true
    where p_start or state.sale_id is not null
  ),
  observed as (
    select
      sale_id,
      coalesce(baseline_at, p_now) as baseline_at,
      coalesce(
        pg_catalog.jsonb_object_agg(
          kind,
          case
            when baseline_at is null then p_now
            -- Suivi interrompu, ou pièce déjà là dont le type vient d'être reconnu : connue, jamais annoncée.
            when observed_at < p_now - interval '3 days' or piece_created_at <= observed_at then baseline_at
            else p_now
          end
        ) filter (where kind is not null and not coalesce(known ? kind, false)),
        '{}'::jsonb
      ) as arrived
    from present
    group by sale_id, baseline_at
  )
  insert into app_private.sale_information_states as state (sale_id, baseline_at, observed_at, known)
  select sale_id, baseline_at, p_now, arrived from observed
  on conflict (sale_id) do update
    set observed_at = greatest(state.observed_at, excluded.observed_at),
        known = excluded.known || state.known;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function app_private.observe_sale_information(uuid[], timestamptz, boolean)
  from public, anon, authenticated, service_role;

-- Le passage quotidien : toutes les ventes visibles et à venir.
create or replace function public.observe_sale_completions(p_now timestamptz default statement_timestamp())
returns integer
language sql
security definer
set search_path = ''
as $function$
  select app_private.observe_sale_information(
    array(
      select sale.id from public.auction_sales sale
      where coalesce(sale.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
        and app_private.auction_sale_is_publicly_visible(sale.id)
        and not app_private.sale_is_over(sale.id)
    ),
    p_now,
    true
  );
$function$;

revoke all on function public.observe_sale_completions(timestamptz) from public, anon, authenticated;
grant execute on function public.observe_sale_completions(timestamptz) to service_role;

-- Au déblocage, la vente déjà suivie est relevée : ce que la fiche montre à cet instant n'est pas un complément.
-- Le déblocage peut être payé : le relevé ne le fait ni échouer ni attendre. Vente verrouillée par une autre écriture
-- (passage quotidien, réunion de fiches) : il renonce après 200 ms. Délai de la requête dépassé (query_canceled, que
-- « others » n'attrape pas) : il renonce aussi. Le passage suivant relève alors la vente, et peut annoncer une
-- information que la fiche montrait déjà au déblocage.
create or replace function app_private.observe_unlocked_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '200ms'
as $function$
begin
  if new.sale_id is not null then
    begin
      perform app_private.observe_sale_information(array[new.sale_id], new.unlocked_at, false);
    exception when query_canceled or others then
      raise warning 'observe_unlocked_sale: %', sqlstate;
    end;
  end if;
  return null;
end;
$function$;

revoke all on function app_private.observe_unlocked_sale() from public, anon, authenticated, service_role;

create or replace trigger user_sale_unlocks_observe_sale
  after insert on public.user_sale_unlocks
  for each row execute function app_private.observe_unlocked_sale();

-- 2. Journal et oppositions --------------------------------------------------------------------------------------
create table if not exists public.sale_completion_notices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  sale_id uuid not null references public.auction_sales (id) on delete cascade,
  kind text not null check (kind in (
    'surface', 'occupation', 'visites', 'adresse', 'piece', 'cahier_conditions', 'proces_verbal', 'diagnostics',
    'lecture', 'estimation'
  )),
  sent_on date not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 1 check (attempts between 1 and 3),
  message_id text,
  error text check (error is null or error in ('email_unavailable', 'send_failed')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sale_completion_notices_once unique (user_id, sale_id, kind)
);

comment on table public.sale_completion_notices is
  'Journal des emails « vente débloquée complétée » : compte, vente, type d''information (jamais sa valeur), jour, état. Une information n''est annoncée qu''une fois à un compte. Écrit par l''envoi (service_role) ; purgé à 180 jours.';
comment on column public.sale_completion_notices.sent_on is
  'Jour de Paris de l''email : toutes les lignes d''un compte et d''un jour partent ensemble.';

create index if not exists sale_completion_notices_user_day_idx on public.sale_completion_notices (user_id, sent_on);
create index if not exists sale_completion_notices_sale_idx on public.sale_completion_notices (sale_id);
create index if not exists sale_completion_notices_created_idx on public.sale_completion_notices (created_at);

alter table public.sale_completion_notices enable row level security;
revoke all on table public.sale_completion_notices from public, anon, authenticated;
grant select, insert, update, delete on table public.sale_completion_notices to service_role;

create table if not exists public.sale_completion_email_optouts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  unsubscribed_at timestamptz not null default now()
);

comment on table public.sale_completion_email_optouts is
  'Comptes opposés à l''email « vente débloquée complétée » (lien du message, un clic). Conservée tant que le compte existe.';

alter table public.sale_completion_email_optouts enable row level security;
revoke all on table public.sale_completion_email_optouts from public, anon, authenticated;
grant select, insert, update, delete on table public.sale_completion_email_optouts to service_role;

-- 3. Ce qui est à annoncer ------------------------------------------------------------------------------------------
-- Les compléments d'un compte annonçables aujourd'hui, déjà annoncés ou non. Mêmes conditions de déblocage que
-- app_private.current_user_unlocked_sale, pour un compte donné (parité vérifiée par le test pgTAP). Au-delà de sept
-- jours, un complément qui n'a pas pu partir n'est plus une nouvelle. Une vente dont une alerte est partie le même jour
-- attend le lendemain.
create or replace function app_private.announceable_sale_completions(p_user_id uuid, p_now timestamptz)
returns table (sale_id uuid, kind text, known_since timestamptz)
language sql
stable
security definer
set search_path = ''
as $function$
  select state.sale_id, entry.key, entry.value::timestamptz
  from public.user_sale_unlocks unlock_row
  join app_private.sale_information_states state on state.sale_id = unlock_row.sale_id
  cross join lateral pg_catalog.jsonb_each_text(state.known) entry
  where unlock_row.user_id = p_user_id
    and unlock_row.unlocked_at > p_now - interval '24 months'
    and (
      unlock_row.source = 'free'
      or exists (
        select 1 from public.sale_unlock_purchases purchase
        where purchase.id = unlock_row.purchase_id and purchase.state = 'paid'
      )
    )
    and entry.value::timestamptz > greatest(unlock_row.unlocked_at, state.baseline_at)
    and entry.value::timestamptz > p_now - interval '7 days'
    and exists (
      select 1 from app_private.sale_present_information(state.sale_id) information
      where information.kind = entry.key
    )
    and app_private.sale_is_unlockable(state.sale_id)
    and not app_private.sale_is_over(state.sale_id)
    and not exists (
      select 1 from public.user_alert_notifications alert
      where alert.user_id = p_user_id
        and alert.sale_id = state.sale_id
        and alert.delivery_channel = 'email'
        and alert.delivery_status = 'sent'
        and (alert.sent_at at time zone 'Europe/Paris')::date = (p_now at time zone 'Europe/Paris')::date
    );
$function$;

revoke all on function app_private.announceable_sale_completions(uuid, timestamptz) from public, anon, authenticated;
grant execute on function app_private.announceable_sale_completions(uuid, timestamptz) to service_role;

create or replace function app_private.sale_completion_email_allowed(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from auth.users account
    join public.user_profiles profile on profile.user_id = account.id
    where account.id = p_user_id
      and account.email_confirmed_at is not null
      and pg_catalog.btrim(coalesce(account.email, '')) <> ''
      and profile.user_role is distinct from 'admin'
      and not app_private.has_active_analysis_access(account.id)
      and not exists (
        select 1 from public.sale_completion_email_optouts optout where optout.user_id = account.id
      )
  );
$function$;

revoke all on function app_private.sale_completion_email_allowed(uuid) from public, anon, authenticated;
grant execute on function app_private.sale_completion_email_allowed(uuid) to service_role;

-- Comptes à prévenir, le complément le plus ancien d'abord, et envois à reprendre du jour. Aucune adresse ne sort.
create or replace function public.get_sale_completion_queue(p_now timestamptz default statement_timestamp())
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with day as (select (p_now at time zone 'Europe/Paris')::date as today),
  account as (
    select unlock_row.user_id, min(completion.known_since) as oldest
    from (select distinct user_id from public.user_sale_unlocks where sale_id is not null) unlock_row
    cross join lateral app_private.announceable_sale_completions(unlock_row.user_id, p_now) completion
    where not exists (
      select 1 from public.sale_completion_notices notice, day
      where notice.user_id = unlock_row.user_id
        and (
          -- Déjà annoncée, sauf un envoi du jour encore à refaire.
          (notice.sale_id = completion.sale_id and notice.kind = completion.kind
            and (notice.sent_on < day.today or notice.status = 'sent' or notice.attempts >= 3))
          -- Un email par jour.
          or (notice.sent_on = day.today and notice.status = 'sent')
        )
    )
    group by unlock_row.user_id
  )
  select pg_catalog.jsonb_build_object(
    'recipients', coalesce(
      (
        select pg_catalog.jsonb_agg(account.user_id order by account.oldest, account.user_id)
        from account
        where app_private.sale_completion_email_allowed(account.user_id)
      ),
      '[]'::jsonb
    ),
    'needs_review', (
      select count(distinct (notice.user_id, notice.sent_on))
      from public.sale_completion_notices notice, day
      where notice.status <> 'sent'
        and notice.created_at > p_now - interval '7 days'
        and (notice.sent_on < day.today or notice.attempts >= 3)
    )
  );
$function$;

revoke all on function public.get_sale_completion_queue(timestamptz) from public, anon, authenticated;
grant execute on function public.get_sale_completion_queue(timestamptz) to service_role;

-- Réserve l'email du jour d'un compte et rend ses lignes, avec de quoi nommer chaque vente (ni adresse, ni prix, ni
-- valeur) ; liste vide quand rien n'est à envoyer. Première réservation : tout ce qui n'a jamais été annoncé. Reprise :
-- les seules lignes du jour en échec (ou abandonnées depuis plus d'une heure), trois essais au plus ; une information
-- arrivée entre-temps attend le lendemain.
create or replace function public.claim_sale_completion_email(
  p_user_id uuid, p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_today date := (p_now at time zone 'Europe/Paris')::date;
  v_ids uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sale_completion_email:' || p_user_id::text, 0)
  );
  if not app_private.sale_completion_email_allowed(p_user_id) then
    return '[]'::jsonb;
  end if;

  if exists (
    select 1 from public.sale_completion_notices notice
    where notice.user_id = p_user_id and notice.sent_on = v_today
  ) then
    with claimed as (
      update public.sale_completion_notices notice
         set status = 'pending', attempts = notice.attempts + 1, error = null, updated_at = p_now
       where notice.user_id = p_user_id
         and notice.sent_on = v_today
         and notice.attempts < 3
         and (notice.status = 'failed' or (notice.status = 'pending' and notice.updated_at < p_now - interval '1 hour'))
         and exists (
           select 1 from app_private.announceable_sale_completions(p_user_id, p_now) completion
           where completion.sale_id = notice.sale_id and completion.kind = notice.kind
         )
      returning notice.id
    )
    select pg_catalog.array_agg(id) into v_ids from claimed;
  else
    with claimed as (
      insert into public.sale_completion_notices (user_id, sale_id, kind, sent_on, created_at, updated_at)
      select p_user_id, completion.sale_id, completion.kind, v_today, p_now, p_now
      from app_private.announceable_sale_completions(p_user_id, p_now) completion
      on conflict (user_id, sale_id, kind) do nothing
      returning id
    )
    select pg_catalog.array_agg(id) into v_ids from claimed;
  end if;

  return coalesce(
    (
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', notice.id,
          'sale_id', notice.sale_id,
          'kind', notice.kind,
          'property_type', sale.property_type,
          'city', sale.city,
          'tribunal_name', tribunal.canonical_name,
          'tribunal_city', tribunal.city
        )
        order by sale.sale_date nulls last, sale.id, notice.kind
      )
      from public.sale_completion_notices notice
      join public.auction_sales sale on sale.id = notice.sale_id
      left join public.tribunals tribunal on tribunal.code = sale.tribunal_code
      where notice.id = any (v_ids)
    ),
    '[]'::jsonb
  );
end;
$function$;

revoke all on function public.claim_sale_completion_email(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_sale_completion_email(uuid, timestamptz) to service_role;

create or replace function public.purge_sale_completion_notices(p_older_than interval default interval '180 days')
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_deleted integer;
begin
  -- Une information reste annonçable sept jours : un journal plus court la laisserait repartir.
  if p_older_than < interval '30 days' then
    raise exception 'Le journal des ventes complétées se garde au moins 30 jours.';
  end if;
  delete from public.sale_completion_notices where created_at < now() - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$function$;

revoke all on function public.purge_sale_completion_notices(interval) from public, anon, authenticated;
grant execute on function public.purge_sale_completion_notices(interval) to service_role;

-- 4. Sur la fiche ------------------------------------------------------------------------------------------------------
-- { completed_at, kinds } : le dernier jour (de Paris) où la fiche a été complétée et ce qui est arrivé ce jour-là, encore
-- présent. Depuis le déblocage, ou depuis le début du suivi pour un accès Analyse. NULL sans complément, et pour tout
-- compte qui n'ouvre pas cette vente.
create or replace function app_private.current_user_sale_completion(p_sale_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with opened as (
    select state.sale_id, state.known, greatest(state.baseline_at, unlock_row.unlocked_at) as since
    from app_private.sale_information_states state
    left join public.user_sale_unlocks unlock_row
      on unlock_row.sale_id = state.sale_id and unlock_row.user_id = (select auth.uid())
    where state.sale_id = p_sale_id
      and (select auth.uid()) is not null
      and (
        app_private.current_user_unlocked_sale(p_sale_id)
        or (
          app_private.has_active_analysis_access((select auth.uid()))
          and app_private.sale_is_unlockable(p_sale_id)
        )
      )
  ),
  arrival as (
    select entry.key as kind, entry.value::timestamptz as known_since,
           (entry.value::timestamptz at time zone 'Europe/Paris')::date as day
    from opened
    cross join lateral pg_catalog.jsonb_each_text(opened.known) entry
    where entry.value::timestamptz > opened.since
      and exists (
        select 1 from app_private.sale_present_information(opened.sale_id) information
        where information.kind = entry.key
      )
  )
  select pg_catalog.jsonb_build_object(
           'completed_at', max(arrival.known_since),
           'kinds', pg_catalog.jsonb_agg(arrival.kind order by arrival.kind)
         )
  from arrival
  where arrival.day = (select max(latest.day) from arrival latest)
  having count(*) > 0;
$function$;

revoke all on function app_private.current_user_sale_completion(uuid) from public, anon;
grant execute on function app_private.current_user_sale_completion(uuid) to authenticated, service_role;

-- Point d'entrée de l'API, sans droits élevés : la lecture privilégiée reste dans `app_private`.
create or replace function public.get_sale_completion(p_sale_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $function$
  select app_private.current_user_sale_completion(p_sale_id);
$function$;

revoke all on function public.get_sale_completion(uuid) from public, anon;
grant execute on function public.get_sale_completion(uuid) to authenticated, service_role;

comment on function public.get_sale_completion(uuid) is
  'Dernier complément d''une fiche pour le compte connecté qui l''a débloquée (depuis le déblocage) ou qui a l''accès Analyse : jour et types d''information, jamais leur valeur. NULL sinon.';

-- 5. Réunion de deux fiches ---------------------------------------------------------------------------------------------
-- Définition de 20261118100200, avec deux ajouts : le journal des compléments et les informations déjà connues suivent
-- la fiche conservée.
create or replace function app_private.carry_sale_user_data_to_merged_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
  v_target_url text;
  v_carries_registry boolean;
begin
  select merged.id, merged.source_url
    into v_target, v_target_url
  from public.auction_sales merged
  where merged.id <> old.id
    and jsonb_typeof(merged.source_urls) = 'array'
    and merged.source_urls ? old.source_url
  order by merged.updated_at desc nulls last, merged.id
  limit 1;

  -- Suppression sans fiche conservée (rétention, retrait) : rien à transférer, comme avant.
  if v_target is null then
    return old;
  end if;

  -- Registre des pièces : y a-t-il une pièce ou une mémoire à reporter ? La fiche supprimée tient ou mémorise un
  -- champ, ou une décision la nomme, elle ou une fiche qu'elle avait absorbée. À lire avant la remise à plat des
  -- correspondances ci-dessous.
  v_carries_registry := old.held_fields is not null or exists (
    select 1
    from public.auction_fact_claim_decisions decision
    where decision.sale_id = old.id
      or decision.sale_id in (
        select merge.old_sale_id from app_private.auction_sale_merges merge
        where merge.canonical_sale_id = old.id
      )
  );

  -- Correspondance. Les anciennes fiches déjà fusionnées dans la ligne supprimée suivent la nouvelle
  -- fiche conservée (sinon la cascade supprimerait leur correspondance).
  update app_private.auction_sale_merges
     set canonical_sale_id = v_target
   where canonical_sale_id = old.id;
  insert into app_private.auction_sale_merges (old_sale_id, old_source_url, canonical_sale_id)
  values (old.id, old.source_url, v_target)
  on conflict (old_sale_id) do update
    set canonical_sale_id = excluded.canonical_sale_id,
        old_source_url = excluded.old_source_url,
        merged_at = pg_catalog.now();

  -- Favoris : unique (user_id, sale_id).
  update public.user_favorites favorite
     set sale_id = v_target
   where favorite.sale_id = old.id
     and not exists (
       select 1 from public.user_favorites kept
       where kept.user_id = favorite.user_id and kept.sale_id = v_target
     );

  -- Espaces de travail (notes) : unique (user_id, sale_id). Les annotations suivent leur espace.
  update public.sale_workspaces workspace
     set sale_id = v_target
   where workspace.sale_id = old.id
     and not exists (
       select 1 from public.sale_workspaces kept
       where kept.user_id = workspace.user_id and kept.sale_id = v_target
     );
  update public.sale_workspace_annotations annotation
     set sale_id = v_target
   where annotation.sale_id = old.id
     and exists (
       select 1 from public.sale_workspaces moved
       where moved.id = annotation.workspace_id and moved.sale_id = v_target
     );

  -- Rapports enregistrés : unique (user_id, sale_id, report_kind).
  update public.saved_property_reports report
     set sale_id = v_target
   where report.sale_id = old.id
     and not exists (
       select 1 from public.saved_property_reports kept
       where kept.user_id = report.user_id
         and kept.sale_id = v_target
         and kept.report_kind = report.report_kind
     );

  -- Correspondances d'alerte : unique (alert_id, sale_id). Les notifications suivent leur correspondance
  -- (celles d'une correspondance en double disparaissent avec elle : le compte a déjà celle de la fiche
  -- conservée, donc pas de deuxième notification).
  update public.user_alert_matches alert_match
     set sale_id = v_target
   where alert_match.sale_id = old.id
     and not exists (
       select 1 from public.user_alert_matches kept
       where kept.alert_id = alert_match.alert_id and kept.sale_id = v_target
     );
  update public.user_alert_notifications notification
     set sale_id = v_target
   where notification.sale_id = old.id
     and exists (
       select 1 from public.user_alert_matches moved
       where moved.id = notification.match_id and moved.sale_id = v_target
     );

  -- Suivis. watch_id est l'identifiant de la correspondance, du favori ou de l'espace de travail suivi :
  -- un instantané n'est déplacé que si ce suivi existe encore sur la fiche conservée (il y est arrivé
  -- par les mises à jour ci-dessus ou il y était déjà). unique (user_id, sale_id, watch_kind, watch_id).
  update public.user_sale_watch_snapshots snapshot
     set sale_id = v_target
   where snapshot.sale_id = old.id
     and (
       (snapshot.watch_kind = 'favorite' and exists (
         select 1 from public.user_favorites moved
         where moved.id = snapshot.watch_id and moved.sale_id = v_target))
       or (snapshot.watch_kind = 'workspace' and exists (
         select 1 from public.sale_workspaces moved
         where moved.id = snapshot.watch_id and moved.sale_id = v_target))
       or (snapshot.watch_kind = 'alert_match' and exists (
         select 1 from public.user_alert_matches moved
         where moved.id = snapshot.watch_id and moved.sale_id = v_target))
     )
     and not exists (
       select 1 from public.user_sale_watch_snapshots kept
       where kept.user_id = snapshot.user_id
         and kept.sale_id = v_target
         and kept.watch_kind = snapshot.watch_kind
         and kept.watch_id = snapshot.watch_id
     );
  -- Événements de changement : l'historique du compte est gardé tel quel. unique (user_id, sale_id,
  -- event_kind, fingerprint).
  update public.user_sale_change_events change_event
     set sale_id = v_target
   where change_event.sale_id = old.id
     and not exists (
       select 1 from public.user_sale_change_events kept
       where kept.user_id = change_event.user_id
         and kept.sale_id = v_target
         and kept.event_kind = change_event.event_kind
         and kept.fingerprint = change_event.fingerprint
     );

  -- Ensembles d'analyse : unique (analysis_set_id, sale_id).
  update public.user_sale_analysis_items item
     set sale_id = v_target
   where item.sale_id = old.id
     and not exists (
       select 1 from public.user_sale_analysis_items kept
       where kept.analysis_set_id = item.analysis_set_id and kept.sale_id = v_target
     );

  -- Demandes d'actualisation : sale_id et source_url suivent la fiche conservée. L'unicité ne porte que
  -- sur les demandes actives : unique (user_id, source_url, request_kind) where status in (queued, running).
  update public.data_refresh_requests refresh_request
     set sale_id = v_target,
         source_url = v_target_url
   where refresh_request.sale_id = old.id
     and not (
       refresh_request.status in ('queued', 'running')
       and exists (
         select 1 from public.data_refresh_requests kept
         where kept.user_id = refresh_request.user_id
           and kept.source_url = v_target_url
           and kept.request_kind = refresh_request.request_kind
           and kept.status in ('queued', 'running')
       )
     );

  -- Rappels déjà envoyés (journal sale_reminder_dispatches) : unique (user_id, sale_id, reminder_kind,
  -- dedupe_key). Sans ce transfert la cascade supprimait la ligne « déjà envoyé » avec la fiche fusionnée et
  -- le cron renvoyait le même rappel pour la fiche conservée. Une ligne n'est déplacée que si le compte n'a
  -- pas déjà la même clé sur la fiche conservée ; sinon c'est celle de la fiche conservée qui fait foi.
  update public.sale_reminder_dispatches dispatch
     set sale_id = v_target
   where dispatch.sale_id = old.id
     and not exists (
       select 1 from public.sale_reminder_dispatches kept
       where kept.user_id = dispatch.user_id
         and kept.sale_id = v_target
         and kept.reminder_kind = dispatch.reminder_kind
         and kept.dedupe_key = dispatch.dedupe_key
     );

  -- Compléments déjà annoncés (sale_completion_notices) : unique (user_id, sale_id, kind).
  update public.sale_completion_notices notice
     set sale_id = v_target
   where notice.sale_id = old.id
     and not exists (
       select 1 from public.sale_completion_notices kept
       where kept.user_id = notice.user_id and kept.sale_id = v_target and kept.kind = notice.kind
     );
  -- Informations déjà connues de la fiche fusionnée : la fiche conservée garde, pour chacune, la date la plus
  -- ancienne. Présente au début du suivi de la fiche fusionnée, une information l'est aussi à celui de la fiche
  -- conservée. Une réunion n'annonce donc pas ce que l'une des deux fiches montrait déjà.
  update app_private.sale_information_states kept
     set known = (
       select pg_catalog.jsonb_object_agg(entry.kind, entry.since)
       from (
         select each_known.key as kind, min(each_known.value::timestamptz) as since
         from (
           select * from pg_catalog.jsonb_each_text(kept.known)
           union all
           select known.key,
                  case when known.value::timestamptz <= merged.baseline_at
                       then least(known.value::timestamptz, kept.baseline_at)::text
                       else known.value end
             from pg_catalog.jsonb_each_text(merged.known) known
         ) each_known
         group by each_known.key
       ) entry
     )
    from app_private.sale_information_states merged
   where kept.sale_id = v_target
     and merged.sale_id = old.id
     and merged.known <> '{}'::jsonb;

  -- Journal des publications de l'agent d'information : il suit la fiche conservée (sa clé étrangère « on delete
  -- cascade » l'effacerait avec la fiche fusionnée).
  update public.information_agent_fact_publications publication
     set sale_id = v_target
   where publication.sale_id = old.id;

  -- Registre des pièces. Rien n'est déplacé : les décisions gardent l'identifiant de la fiche fusionnée, que la
  -- projection de la fiche conservée lit par app_private.auction_sale_merges (écrite plus haut). La fiche
  -- conservée est reprojetée seulement s'il existe une pièce ou une mémoire à reporter ; les entrées de la fiche
  -- fusionnée servent d'indice (valeur d'annonce, mémoire d'écho). old.held_fields est lue, jamais écrite.
  if v_carries_registry then
    -- L'indice est toujours fourni, même vide : c'est lui qui dit à la projection qu'elle est appelée par une
    -- fusion (évènement merge_carried).
    perform app_private.project_sale_fields(v_target, null, true, coalesce(old.held_fields, '{}'::jsonb));
  end if;

  return old;
end;
$$;

revoke all on function app_private.carry_sale_user_data_to_merged_sale()
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
