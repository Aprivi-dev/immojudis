begin;

set local lock_timeout = '5s';

-- Ventes masquées et annonces refusées par la collecte, par source et par motif : un compteur pour
-- l'administration et une alerte en cas de hausse. Les motifs étaient déjà écrits (raw_payload des ventes,
-- auction_collection_items), mais rien ne les comptait : une règle devenue trop sévère masquait des ventes sans
-- que personne ne le voie.
--
-- Définitions (app_private, réservées au service) :
--   * vente masquée : une vente qui serait au catalogue si elle n'était pas en quarantaine (drapeau
--     catalogue_quarantined ou statut « quarantined »). Une vente masquée dont la date est passée ne compte plus :
--     elle aurait quitté le catalogue de toute façon ;
--   * annonce refusée : une adresse d'annonce que le dernier passage réussi de la source (30 jours au plus) n'a pas
--     publiée, avec sa décision. Une annonce au département introuvable (excluded / department_missing) en est une ;
--   * habituel : la médiane des clichés quotidiens des 7 jours UTC précédents (au moins 3 jours, sinon inconnu).
-- Un motif est un code de app_private.withheld_sales_reasons(), seule liste, avec son libellé. Tout le reste (message
-- d'erreur d'une publication, code pas encore ajouté) devient « other » : un texte libre pourrait citer l'annonce.
--
-- Alerte catalogue.withheld_sales.rise (avertissement, catégorie `import`), une seule pour toutes les sources. Pour une
-- source activée, elle s'ouvre quand le total dépasse l'habituel À LA FOIS :
--   * de moitié : en dessous, c'est la variation d'une grande source d'un jour à l'autre ;
--   * et d'au moins 5 ventes masquées, ou 10 annonces refusées : sur une petite source, passer de 1 à 3 fait 200 %
--     sans rien dire. Le plancher est plus haut pour les refus, qui changent avec la liste à chaque passage.
-- Elle ne peut pas s'ouvrir les 3 premiers jours (pas d'habituel), ni pour un nombre stable, même élevé. Le total est
-- jugé par source et non par motif : un motif renommé n'est pas une hausse. Les annonces à la date passée sont comptées
-- mais ne sonnent pas : elles suivent le calendrier des audiences. La fermeture suit la règle commune (deux heures sous
-- le seuil) ; un niveau élevé qui dure devient l'habituel au bout de 4 jours, et l'alerte se ferme alors aussi. Le cliché
-- d'une source s'arrête 3 jours après son dernier passage réussi : après une longue panne ou une suspension, l'habituel
-- se mesure de nouveau au lieu de partir de zéro.
-- Procédure : docs/runbooks/ventes-masquees-en-hausse.md.
--
-- Cadence et coût : public.evaluate_withheld_sales_health est appelée par la tâche operational-health (30 minutes). Elle
-- lit une fois les ventes par leurs colonnes étroites ; raw_payload n'est lu que pour les ventes masquées, une fois par vente. Les
-- annonces d'un passage se lisent par la clé primaire (run_id, source_name). Un cliché par jour UTC est ajouté à
-- public.auction_pipeline_observations (source_name « withheld-sales »), purgé à 90 jours par
-- public.observe_autonomous_pipeline.
--
-- Mise en production : la migration avant le code (la tâche appelle la fonction). Aucune table modifiée.
-- Retour arrière : le code précédent, puis drop function des huit fonctions ci-dessous ; refermer l'alerte à la main.

create or replace function app_private.withheld_sales_thresholds()
returns jsonb
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'usual_days', 7,
    'minimum_days', 3,
    'collected_within_days', 3,
    'minimum_ratio', 1.5,
    'minimum_hidden_rise', 5,
    'minimum_refused_rise', 10
  );
$$;

revoke all on function app_private.withheld_sales_thresholds() from public, anon, authenticated;
grant execute on function app_private.withheld_sales_thresholds() to service_role;

comment on function app_private.withheld_sales_thresholds() is
  'Seuils de l''alerte catalogue.withheld_sales.rise : hausse de moitié et d''au moins 5 ventes masquées ou 10 annonces refusées, par rapport à la médiane des clichés des 7 jours précédents (3 jours au moins). Un cliché ne retient que les sources collectées depuis 3 jours au plus.';

-- Codes écrits par la collecte (services/data-pipeline/src). Un nouveau code compte sous « other » tant qu'il n'est pas
-- ajouté ici.
create or replace function app_private.withheld_sales_reasons()
returns table (code text, label text)
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  values
    ('ambiguous_persisted_identity', 'Ressemble à plusieurs ventes déjà enregistrées'),
    ('verified_detail_identity_conflict', 'La fiche relue décrit un autre bien'),
    ('reviewed_alias_identity_conflict', 'Annonce rattachée à la main qui contredit la vente'),
    ('property_identity_conflict', 'Conflit d’identité du bien, sans précision'),
    ('lot_identity_conflict', 'Conflit d’identité du lot'),
    ('source_identity_mismatch', 'La fiche ne correspond pas à l’annonce de la liste'),
    ('conflicting_sale_procedure', 'Types de vente contradictoires'),
    ('fixed_price_sale_conflicts_with_auction_scope', 'Vente à prix fixe, pas une enchère'),
    ('licitor_multi_lot_first_lot_values', 'Plusieurs lots, valeurs du premier lot seulement'),
    ('multi_lot_first_lot_values', 'Plusieurs lots, valeurs du premier lot seulement'),
    ('missing_price_and_surface', 'Ni mise à prix ni surface'),
    ('insufficient_listing', 'Annonce trop incomplète'),
    ('department_missing', 'Lieu impossible à situer'),
    ('expired', 'Date de vente passée'),
    ('publication_failed', 'Échec de l’enregistrement'),
    ('normalization_failed', 'Annonce illisible'),
    ('finalization_failed', 'Échec de la préparation'),
    ('unspecified', 'Motif non enregistré'),
    ('other', 'Autre motif');
$$;

revoke all on function app_private.withheld_sales_reasons() from public, anon, authenticated;
grant execute on function app_private.withheld_sales_reasons() to service_role;

comment on function app_private.withheld_sales_reasons() is
  'Motifs connus d''une vente masquée ou d''une annonce refusée, avec leur libellé français. Seule liste : un motif absent est compté « other ».';

create or replace function app_private.hidden_sales()
returns table (sale_id uuid, source_name text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    sale.id,
    sale.source_name,
    coalesce(known.code, 'other')
  from public.auction_sales sale
  cross join lateral (
    -- Le motif précis du conflit d'identité d'abord : publication_quarantine ne garde que sa famille.
    select coalesce(
      nullif(sale.raw_payload -> 'publication_identity_conflict' ->> 'reason', ''),
      nullif(sale.raw_payload ->> 'publication_quarantine', ''),
      case when sale.raw_payload ? 'source_identity_mismatch' then 'source_identity_mismatch' end,
      'unspecified'
    ) as code
    -- Sans cette barrière, le calcul est recopié à chaque usage de motive.code et raw_payload décompressé autant de fois.
    offset 0
  ) motive
  left join app_private.withheld_sales_reasons() known on known.code = motive.code
  where (sale.catalogue_quarantined or sale.status = 'quarantined')
    -- La règle de visibilité du catalogue, sans la quarantaine.
    and app_private.auction_sale_columns_are_catalogue_visible(
      nullif(sale.status, 'quarantined'), false, sale.catalogue_expiry_materialized, sale.catalogue_expiry_deadline,
      sale.sale_date, sale.catalogue_expiry_fallback, sale.catalogue_state_observed_at, sale.catalogue_state_end_estimate
    );
$$;

revoke all on function app_private.hidden_sales() from public, anon, authenticated;
grant execute on function app_private.hidden_sales() to service_role;

comment on function app_private.hidden_sales() is
  'Ventes qui seraient au catalogue si elles n''étaient pas en quarantaine, avec le code du motif (jamais un texte libre). Lecture seule.';

create or replace function app_private.last_collections(p_now timestamptz default statement_timestamp())
returns table (source_name text, run_id uuid, finished_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select source.source_name, run.id, run.finished_at
  from public.auction_source_state source
  cross join lateral (
    select candidate.id, candidate.finished_at
    from public.auction_runs candidate
    where candidate.status = 'succeeded'
      and candidate.finished_at > p_now - interval '30 days'
      and candidate.finished_at <= p_now
      and exists (
        select 1
        from public.auction_collection_items collected
        where collected.run_id = candidate.id and collected.source_name = source.source_name
      )
    order by candidate.finished_at desc
    limit 1
  ) run;
$$;

revoke all on function app_private.last_collections(timestamptz) from public, anon, authenticated;
grant execute on function app_private.last_collections(timestamptz) to service_role;

comment on function app_private.last_collections(timestamptz) is
  'Dernier passage réussi de chaque source qui a relevé au moins une annonce (30 jours au plus). Lecture seule.';

create or replace function app_private.refused_listings(p_now timestamptz default statement_timestamp())
returns table (source_name text, source_url text, reason text, collected_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select
    collection.source_name,
    item.source_url,
    pg_catalog.min(coalesce(known.code, 'other')),
    collection.finished_at
  from app_private.last_collections(p_now) collection
  join public.auction_collection_items item
    on item.run_id = collection.run_id and item.source_name = collection.source_name
  left join app_private.withheld_sales_reasons() known
    on known.code = case
      when item.decision in ('expired', 'publication_failed', 'normalization_failed') then item.decision
      -- « finalization_failed: message » : le code seul.
      else coalesce(pg_catalog.split_part(item.reason, ':', 1), 'unspecified')
    end
  where item.decision in ('excluded', 'quarantined', 'expired', 'publication_failed', 'normalization_failed')
  group by collection.source_name, item.source_url, collection.finished_at;
$$;

revoke all on function app_private.refused_listings(timestamptz) from public, anon, authenticated;
grant execute on function app_private.refused_listings(timestamptz) to service_role;

comment on function app_private.refused_listings(timestamptz) is
  'Annonces que le dernier passage réussi de chaque source (30 jours au plus) n''a pas publiées, une ligne par adresse, avec le code du motif (jamais un texte libre). Lecture seule.';

create or replace function app_private.withheld_sales_status(p_now timestamptz default statement_timestamp())
returns table (
  source_name text,
  reason text,
  hidden_sales integer,
  refused_listings integer,
  usual_hidden integer,
  usual_refused integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with settings as (
    select
      (thresholds ->> 'usual_days')::integer as usual_days,
      (thresholds ->> 'minimum_days')::integer as minimum_days,
      pg_catalog.date_trunc('day', p_now, 'UTC') as day_start
    from (select app_private.withheld_sales_thresholds() as thresholds) source
  ),
  counted as (
    select
      withheld.source_name,
      withheld.reason,
      pg_catalog.count(*) filter (where withheld.hidden)::integer as hidden,
      pg_catalog.count(*) filter (where not withheld.hidden)::integer as refused
    from (
      select hidden.source_name, hidden.reason, true as hidden from app_private.hidden_sales() hidden
      union all
      select refused.source_name, refused.reason, false from app_private.refused_listings(p_now) refused
    ) withheld
    group by withheld.source_name, withheld.reason
  ),
  -- Le premier cliché de chaque jour : deux évaluations simultanées peuvent en écrire deux.
  daily as (
    select distinct on (observed_day.day) observed_day.day, observation.metrics
    from settings
    join public.auction_pipeline_observations observation
      on observation.source_name = 'withheld-sales'
     and observation.observed_at >= settings.day_start - pg_catalog.make_interval(days => settings.usual_days)
     and observation.observed_at < settings.day_start
    cross join lateral (select pg_catalog.date_trunc('day', observation.observed_at, 'UTC') as day) observed_day
    order by observed_day.day, observation.observed_at, observation.id
  ),
  -- Un cliché a une ligne par source et par motif, et une ligne sans motif pour une source sans rien.
  history as (
    select daily.day, entry.source, entry.reason, entry.hidden, entry.refused
    from daily
    cross join lateral pg_catalog.jsonb_to_recordset(daily.metrics -> 'rows')
      as entry(source text, reason text, hidden integer, refused integer)
  ),
  observed as (select distinct history.source, history.day from history),
  known as (
    select observed.source
    from observed
    group by observed.source
    having pg_catalog.count(*) >= (select settings.minimum_days from settings)
  ),
  usual as (
    select
      motive.source,
      motive.reason,
      percentile_disc(0.5) within group (order by coalesce(history.hidden, 0)) as hidden,
      percentile_disc(0.5) within group (order by coalesce(history.refused, 0)) as refused
    from (select distinct history.source, history.reason from history where history.reason is not null) motive
    join observed on observed.source = motive.source
    left join history
      on history.day = observed.day and history.source = motive.source and history.reason = motive.reason
    group by motive.source, motive.reason
  )
  select
    coalesce(counted.source_name, usual.source),
    coalesce(counted.reason, usual.reason),
    coalesce(counted.hidden, 0),
    coalesce(counted.refused, 0),
    case when known.source is not null then coalesce(usual.hidden, 0) end,
    case when known.source is not null then coalesce(usual.refused, 0) end
  from counted
  full join usual on usual.source = counted.source_name and usual.reason = counted.reason
  left join known on known.source = coalesce(counted.source_name, usual.source);
$$;

revoke all on function app_private.withheld_sales_status(timestamptz) from public, anon, authenticated;
grant execute on function app_private.withheld_sales_status(timestamptz) to service_role;

comment on function app_private.withheld_sales_status(timestamptz) is
  'Ventes masquées et annonces refusées par source et par motif, avec leur nombre habituel (médiane des clichés des 7 jours UTC précédents ; nul sous 3 jours de clichés). Lue par l''alerte et par l''administration ; lecture seule.';

create or replace function public.evaluate_withheld_sales_health(p_now timestamptz default statement_timestamp())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_thresholds jsonb := app_private.withheld_sales_thresholds();
  v_ratio numeric := (v_thresholds ->> 'minimum_ratio')::numeric;
  v_day_start timestamptz := pg_catalog.date_trunc('day', p_now, 'UTC');
  v_rises jsonb;
  v_members text[];
begin
  with status as materialized (
    select withheld.*
    from app_private.withheld_sales_status(p_now) withheld
    join public.auction_source_state source on source.source_name = withheld.source_name and source.enabled
  ),
  -- Cliché quotidien des seules sources activées et collectées récemment, écrit avec les comptes déjà lus.
  snapshot as (
    insert into public.auction_pipeline_observations (source_name, observed_at, metrics)
    select
      'withheld-sales',
      p_now,
      pg_catalog.jsonb_build_object(
        'rows',
        coalesce(
          pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'source', source.source_name, 'reason', status.reason,
              'hidden', coalesce(status.hidden_sales, 0), 'refused', coalesce(status.refused_listings, 0)
            )
          ),
          '[]'::jsonb
        )
      )
    from public.auction_source_state source
    join app_private.last_collections(p_now) collection
      on collection.source_name = source.source_name
     and collection.finished_at
       > p_now - pg_catalog.make_interval(days => (v_thresholds ->> 'collected_within_days')::integer)
    left join status
      on status.source_name = source.source_name
     and status.hidden_sales + status.refused_listings > 0
    where source.enabled
    having not exists (
      select 1
      from public.auction_pipeline_observations observation
      where observation.source_name = 'withheld-sales'
        and observation.observed_at >= v_day_start
        and observation.observed_at < v_day_start + interval '1 day'
    )
  ),
  measured as (
    select status.source_name, 'hidden_sales' as measure, status.reason, status.hidden_sales as current_count,
      status.usual_hidden as usual_count, (v_thresholds ->> 'minimum_hidden_rise')::integer as minimum_rise
    from status
    union all
    select status.source_name, 'refused_listings', status.reason, status.refused_listings,
      status.usual_refused, (v_thresholds ->> 'minimum_refused_rise')::integer
    from status
    where status.reason <> 'expired'
  ),
  rises as (
    select
      measured.source_name,
      measured.measure,
      pg_catalog.sum(measured.current_count) as current_count,
      pg_catalog.sum(measured.usual_count) as usual_count,
      pg_catalog.jsonb_object_agg(measured.reason, measured.current_count - measured.usual_count)
        filter (where measured.current_count > measured.usual_count) as rising_reasons
    from measured
    group by measured.source_name, measured.measure, measured.minimum_rise
    having pg_catalog.sum(measured.current_count)
      >= greatest(
        pg_catalog.sum(measured.usual_count) + measured.minimum_rise,
        pg_catalog.sum(measured.usual_count) * v_ratio
      )
      and pg_catalog.count(measured.usual_count) > 0
  )
  select
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source', rises.source_name, 'measure', rises.measure, 'count', rises.current_count,
          'usual', rises.usual_count, 'rising_reasons', rises.rising_reasons
        )
        order by rises.source_name, rises.measure
      ),
      '[]'::jsonb
    ),
    coalesce(pg_catalog.array_agg(rises.source_name || ':' || rises.measure), '{}')
  into v_rises, v_members
  from rises;

  perform app_private.sync_operational_alert(
    'catalogue.withheld_sales.rise',
    'import',
    'warning',
    pg_catalog.jsonb_build_object('rises', v_rises, 'thresholds', v_thresholds),
    pg_catalog.jsonb_array_length(v_rises) > 0,
    p_now,
    v_members
  );

  return pg_catalog.jsonb_build_object('rises', pg_catalog.jsonb_array_length(v_rises));
end;
$$;

revoke all on function public.evaluate_withheld_sales_health(timestamptz) from public, anon, authenticated;
grant execute on function public.evaluate_withheld_sales_health(timestamptz) to service_role;

comment on function public.evaluate_withheld_sales_health(timestamptz) is
  'Alerte catalogue.withheld_sales.rise (hausse des ventes masquées ou des annonces refusées d''une source activée) et cliché quotidien des comptes (auction_pipeline_observations, withheld-sales). Appelée par la tâche operational-health.';

create or replace function public.admin_withheld_sales_summary()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with refused as materialized (
    select * from app_private.refused_listings()
  ),
  listing as (
    select numbered.source_name, numbered.reason,
      pg_catalog.jsonb_agg(numbered.source_url order by numbered.position) as urls
    from (
      select withheld.source_name, withheld.reason, withheld.source_url,
        pg_catalog.row_number() over (
          partition by withheld.source_name, withheld.reason
          order by pg_catalog.bool_or(withheld.hidden) desc, withheld.source_url
        ) as position
      from (
        select hidden.source_name, hidden.reason, sale.source_url, true as hidden
        from app_private.hidden_sales() hidden
        join public.auction_sales sale on sale.id = hidden.sale_id
        union all
        select refused.source_name, refused.reason, refused.source_url, false from refused
      ) withheld
      group by withheld.source_name, withheld.reason, withheld.source_url
    ) numbered
    where numbered.position <= 3
    group by numbered.source_name, numbered.reason
  )
  select pg_catalog.jsonb_build_object(
    'rows', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.to_jsonb(status) || pg_catalog.jsonb_build_object(
            'label', coalesce(known.label, status.reason), 'urls', coalesce(listing.urls, '[]'::jsonb)
          )
          order by status.source_name, status.hidden_sales desc, status.refused_listings desc, status.reason
        )
        from app_private.withheld_sales_status() status
        left join app_private.withheld_sales_reasons() known on known.code = status.reason
        left join listing on listing.source_name = status.source_name and listing.reason = status.reason
        where status.hidden_sales + status.refused_listings + coalesce(status.usual_hidden + status.usual_refused, 0) > 0
      ),
      '[]'::jsonb
    ),
    'collected_at', coalesce(
      (
        select pg_catalog.jsonb_object_agg(collected.source_name, collected.collected_at)
        from (select distinct refused.source_name, refused.collected_at from refused) collected
      ),
      '{}'::jsonb
    )
  );
$$;

revoke all on function public.admin_withheld_sales_summary() from public, anon, authenticated;
grant execute on function public.admin_withheld_sales_summary() to service_role;

comment on function public.admin_withheld_sales_summary() is
  'Tableau « Ventes masquées et annonces refusées » de l''administration (service_role seul) : comptes par source et par motif, nombre habituel, au plus trois adresses publiques d''annonce par ligne. Lecture seule.';

notify pgrst, 'reload schema';

commit;
