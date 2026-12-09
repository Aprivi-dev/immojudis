begin;

set local lock_timeout = '5s';

-- Parcelles et surface d'une vente gardées dans son instantané d'estimation, juste avant la suppression de la
-- vente, pour pouvoir retrouver plus tard son prix officiel dans DVF.
--
-- POURQUOI. Une vente supprimée (purge de rétention, en principe 24 heures après l'audience) emporte ses
-- parcelles (public.auction_cadastre_parcels, « on delete cascade » sur source_url). Or le prix d'une
-- adjudication n'apparaît dans DVF que 6 à 18 mois après l'audience, et le rapprochement
-- (services/data-pipeline/src/outcome_ingestion/dvf_adjudication.py, match_dvf_adjudication) plafonne son score
-- à 0,49 sans parcelle commune. L'instantané d'estimation (app_private.sale_market_estimate_snapshots,
-- 20261102110100, 20261104110000, 20261108140000) garde déjà la date d'audience, le tribunal, le type de bien, la
-- mise à prix, l'estimation P10/P50/P90 et la version du modèle : il lui manque la parcelle et la surface.
--
-- 1. Quatre colonnes de plus dans l'instantané, rien d'autre :
--      cadastre_parcel_ids  identifiants DGFiP des parcelles (14 caractères : code commune INSEE sur 5, préfixe
--                           de section sur 3, section sur 2, numéro de plan sur 4 ; le format de id_parcelle
--                           dans DVF), triés, sans doublon ;
--      surface_m2           surface de la fiche (auction_sales.surface_m2) ;
--      listing_removed_at   date de retrait de la fiche (sa suppression du catalogue) ;
--    et parcels_released_at, date à laquelle parcelles et surface ont été effacées (rapprochement fait ou
--    impossible, ou échéance). Ni adresse, ni commune en clair, ni coordonnées, ni URL, ni texte libre, ni pièce,
--    ni avocat, ni champ propre à une source (prix ou résultat publié par Licitor). Une référence cadastrale
--    reste une donnée personnelle indirecte : le cadastre donne le propriétaire du bien.
--    Une parcelle n'est gardée que si son identifiant complet est connu : l'identifiant (parcel_id) s'il a la
--    forme DGFiP, sinon code INSEE + section + numéro, le préfixe venant de la réponse de l'API Carto
--    (com_abs), « 000 » à défaut (même convention que DVF). Une parcelle repérée seulement par son centre
--    (parcel_key « centroid-… ») n'est pas gardée : ce serait une position.
-- 2. Écriture : déclencheur « before delete » auction_sales_snapshot_parcels sur public.auction_sales. Toute
--    suppression d'une vente est un DELETE qui le déclenche (purge de rétention public.purge_expired_auction_sales,
--    nettoyage des annonces vides app_private.delete_empty_listings, suppression des doublons secondaires par
--    la collecte, réparation à la main), quel que soit le rôle ; seuls un TRUNCATE, un « disable trigger » ou
--    session_replication_role = replica le contourneraient, et aucun chemin de suppression ne les emploie.
--    Il passe après auction_sales_carry_* (la fusion de doublons est notée avant lui) et après
--    auction_sales_snapshot_market_estimate (l'instantané d'une vente purgée encore « upcoming » est écrit juste
--    avant lui) : les déclencheurs d'un même moment s'exécutent par ordre alphabétique de nom. Les parcelles et
--    l'estimation sont encore lisibles à ce moment (la cascade passe après les déclencheurs « before »).
--    Il ne CRÉE jamais d'instantané : il complète celui qui existe (vente dont l'estimation était prête et
--    l'audience passée, voir app_private.snapshot_sale_market_estimate), une seule fois (listing_removed_at).
--    Rien pour une fusion de doublons (la fiche conservée garde ses parcelles). Une erreur est journalisée en
--    avertissement et ne bloque jamais la suppression, comme l'instantané lui-même.
-- 3. Opposition et effacement. Il n'existe pas de chemin dédié qui retire une vente pour opposition ; la seule
--    trace d'opposition rattachée à une vente est public.document_reading_exclusions (motif « opposition »,
--    20261208100000). Elle est respectée ainsi :
--      * à la suppression : une vente dont l'URL (principale ou secondaire) porte une opposition ne laisse AUCUN
--        instantané (celui qui existe est supprimé, aucune parcelle n'est écrite) ;
--      * à l'inscription d'une opposition : le déclencheur document_reading_exclusions_erase_sale_snapshot
--        supprime aussitôt l'instantané de la vente encore en base (app_private.erase_sale_market_estimate_snapshots) ;
--      * après la suppression de la vente, la ligne se retrouve par une référence cadastrale :
--        app_private.erase_sale_market_estimate_snapshots(null, '<identifiant de parcelle>'), réservée au rôle de
--        service. La même fonction efface par l'URL de l'annonce tant que la vente existe.
-- 4. Conservation en deux temps. Parcelles et surface : effacées dès que le rapprochement DVF est fait ou
--    constaté impossible (app_private.release_sale_market_estimate_snapshot_parcels, pour le rapprochement), et au
--    plus tard 24 mois après l'audience (app_private.market_estimate_snapshot_parcel_retention, seul endroit de
--    la durée ; purge hebdomadaire, donc au plus 24 mois et 7 jours, comme les 36 mois existants ; une vente
--    supprimée plus de 24 mois après son audience voit ses parcelles effacées au passage suivant). Le reste de
--    l'instantané : 36 mois après l'audience, inchangé
--    (app_private.market_estimate_snapshot_retention). Les deux passent par app_private.purge_market_estimate_snapshots,
--    onzième purge de public.run_data_retention (hebdomadaire), qui n'est pas redéfinie.
-- 5. Accès inchangé : RLS, aucun droit pour anon ni authenticated, lecture seule pour service_role ; les écritures
--    passent par les fonctions SECURITY DEFINER ci-dessous. Aucune lecture par l'application.
--
-- Lecteur prévu : le rapprochement DVF des adjudications (services/data-pipeline/src/outcome_ingestion), dans un
-- lot suivant ; il appellera release_sale_market_estimate_snapshot_parcels pour chaque instantané traité.
--
-- CLÉ. L'instantané garde sa clé actuelle (snapshot_key, empreinte SHA-256 NON salée de l'identifiant de la
-- vente) : cette migration ne la change pas. app_private.sale_market_estimate_snapshot_key reproduit la formule de
-- app_private.snapshot_sale_market_estimate (20261108140000) ; le test 932 vérifie qu'elles concordent.
--
-- Aucune écriture de données existantes : les colonnes ajoutées sont nulles pour les instantanés déjà écrits.
-- Verrous : ajout de colonnes et d'une contrainte sur app_private.sale_market_estimate_snapshots (table petite) ;
-- création d'un déclencheur sur public.auction_sales (SHARE ROW EXCLUSIVE bref) : à appliquer hors collecte ;
-- création d'un déclencheur sur public.document_reading_exclusions.
--
-- Retour arrière : supprimer les deux déclencheurs et les fonctions créées ici, restaurer
-- app_private.purge_market_estimate_snapshots telle que définie par 20261102110100, puis supprimer la contrainte
-- et les quatre colonnes (les parcelles gardées disparaissent avec elles).

-- 1. Colonnes ----------------------------------------------------------------------------------------------
alter table app_private.sale_market_estimate_snapshots
  add column if not exists cadastre_parcel_ids text[],
  add column if not exists surface_m2 numeric,
  add column if not exists listing_removed_at timestamptz,
  add column if not exists parcels_released_at timestamptz;

alter table app_private.sale_market_estimate_snapshots
  drop constraint if exists sale_market_estimate_snapshots_cadastre_check;
alter table app_private.sale_market_estimate_snapshots
  add constraint sale_market_estimate_snapshots_cadastre_check check (
    (
      cadastre_parcel_ids is null
      or (
        pg_catalog.cardinality(cadastre_parcel_ids) > 0
        and pg_catalog.array_position(cadastre_parcel_ids, null) is null
        and pg_catalog.array_to_string(cadastre_parcel_ids, ',')
          ~ '^[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4}(,[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4})*$'
      )
    )
    and (surface_m2 is null or surface_m2 > 0)
  );

comment on column app_private.sale_market_estimate_snapshots.cadastre_parcel_ids is
  'Identifiants DGFiP (14 caractères : INSEE, préfixe, section, numéro ; format id_parcelle de DVF) des parcelles de la vente, relevés juste avant sa suppression. Donnée personnelle indirecte (le cadastre donne le propriétaire). Effacés dès le rapprochement DVF fait ou impossible, au plus tard 24 mois après l''audience.';
comment on column app_private.sale_market_estimate_snapshots.surface_m2 is
  'Surface de la fiche (auction_sales.surface_m2) relevée juste avant sa suppression. Effacée avec les parcelles.';
comment on column app_private.sale_market_estimate_snapshots.listing_removed_at is
  'Date de retrait de la fiche (suppression de la vente du catalogue) ; nulle si la vente existe encore ou a été supprimée avant 20261213100000.';
comment on column app_private.sale_market_estimate_snapshots.parcels_released_at is
  'Date à laquelle parcelles et surface ont été effacées (rapprochement DVF fait ou impossible, ou 24 mois après l''audience).';

comment on table app_private.sale_market_estimate_snapshots is
  'Un instantané par vente de tribunal ou notariale, écrit juste avant la disparition de la ligne d''estimation (purge à l''audience ou sortie des statuts active/upcoming) : tribunal (nul pour une vente notariale), département, type de bien, mise à prix, date d''audience, estimation P10/P50/P90 et qualité, résultat de la règle pepite-v1 (version, statut, plafond de référence, prix probable, part B, ratio C, régime, occupation, état) et, pour une vente notariale dont la source a publié le résultat, prix d''adjudication et mention de résultat. Depuis 20261213100000, complété juste avant la suppression de la vente par les identifiants cadastraux de ses parcelles, sa surface et la date de retrait de la fiche, pour retrouver son prix dans DVF. Données non directement identifiantes, réidentifiables par recoupement avec l''annonce publique : le jour d''audience, le département, le type de bien et la mise à prix retrouvent l''annonce, donc le bien et son vendeur, souvent un particulier ; les références cadastrales, données personnelles indirectes, donnent le propriétaire par le cadastre. snapshot_key = empreinte SHA-256 non salée de l''identifiant de la vente (pseudonymisation, pas anonymisation). Parcelles et surface effacées dès le rapprochement DVF fait ou impossible, au plus tard 24 mois après l''audience (app_private.market_estimate_snapshot_parcel_retention) ; le reste conservé 36 mois après l''audience (app_private.market_estimate_snapshot_retention), purgé par run_data_retention. Effacement sur opposition : app_private.erase_sale_market_estimate_snapshots.';

-- 2. Durée des parcelles et clé -----------------------------------------------------------------------------
create or replace function app_private.market_estimate_snapshot_parcel_retention()
returns interval
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select interval '24 months';
$$;

revoke all on function app_private.market_estimate_snapshot_parcel_retention()
  from public, anon, authenticated;
grant execute on function app_private.market_estimate_snapshot_parcel_retention() to service_role;

comment on function app_private.market_estimate_snapshot_parcel_retention() is
  'Durée de conservation des parcelles et de la surface d''un instantané d''estimation, comptée depuis la date d''audience : 24 mois au plus (effacées plus tôt quand le rapprochement DVF est fait ou impossible).';

-- Même formule que app_private.snapshot_sale_market_estimate (20261108140000), qui l'écrit en ligne.
create or replace function app_private.sale_market_estimate_snapshot_key(p_sale_id uuid)
returns text
language sql
immutable
strict
parallel safe
security invoker
set search_path = ''
as $$
  select pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to('sale-market-estimate-snapshot:v1:' || p_sale_id::text, 'UTF8')
    ),
    'hex'
  );
$$;

revoke all on function app_private.sale_market_estimate_snapshot_key(uuid)
  from public, anon, authenticated;
grant execute on function app_private.sale_market_estimate_snapshot_key(uuid) to service_role;

comment on function app_private.sale_market_estimate_snapshot_key(uuid) is
  'Clé de l''instantané d''estimation d''une vente (empreinte SHA-256 non salée de son identifiant), la même que celle écrite par app_private.snapshot_sale_market_estimate.';

-- 3. Effacement (opposition, effacement) --------------------------------------------------------------------
-- Par l'URL de l'annonce (principale, secondaire, ou ancienne URL d'un doublon fusionné) tant que la vente existe,
-- ou par un identifiant de parcelle DGFiP après sa suppression. Rend le nombre d'instantanés supprimés.
create or replace function app_private.erase_sale_market_estimate_snapshots(
  p_source_url text,
  p_cadastre_parcel_id text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parcel_id text := pg_catalog.upper(
    pg_catalog.regexp_replace(coalesce(p_cadastre_parcel_id, ''), '[^0-9A-Za-z]', '', 'g')
  );
  v_deleted integer := 0;
  v_count integer;
begin
  if nullif(pg_catalog.btrim(coalesce(p_source_url, '')), '') is null and v_parcel_id = '' then
    raise exception using errcode = '22023', message = 'Une URL d''annonce ou un identifiant de parcelle est requis.';
  end if;
  if v_parcel_id <> '' and v_parcel_id !~ '^[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4}$' then
    raise exception using errcode = '22023',
      message = 'Identifiant de parcelle attendu sur 14 caractères (INSEE, préfixe, section, numéro).';
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_source_url, '')), '') is not null then
    delete from app_private.sale_market_estimate_snapshots snapshot
    where snapshot.snapshot_key in (
      select app_private.sale_market_estimate_snapshot_key(sale.id)
      from public.auction_sales sale
      where sale.source_url = p_source_url
        or (pg_catalog.jsonb_typeof(sale.source_urls) = 'array' and sale.source_urls ? p_source_url)
      union
      select app_private.sale_market_estimate_snapshot_key(merged.old_sale_id)
      from app_private.auction_sale_merges merged
      where merged.old_source_url = p_source_url
    );
    get diagnostics v_count = row_count;
    v_deleted := v_deleted + v_count;
  end if;

  if v_parcel_id <> '' then
    delete from app_private.sale_market_estimate_snapshots snapshot
    where snapshot.cadastre_parcel_ids @> array[v_parcel_id];
    get diagnostics v_count = row_count;
    v_deleted := v_deleted + v_count;
  end if;

  return v_deleted;
end;
$function$;

revoke all on function app_private.erase_sale_market_estimate_snapshots(text, text)
  from public, anon, authenticated;
grant execute on function app_private.erase_sale_market_estimate_snapshots(text, text) to service_role;

comment on function app_private.erase_sale_market_estimate_snapshots(text, text) is
  'Opposition ou effacement : supprime l''instantané d''estimation d''une vente, trouvé par l''URL de l''annonce tant que la vente existe (URL principale, secondaire ou ancienne URL d''un doublon fusionné), ou par un identifiant de parcelle DGFiP (14 caractères) après sa suppression. Rend le nombre de lignes supprimées. service_role seul.';

-- Une opposition inscrite pour une vente encore en base supprime aussitôt son instantané. Une erreur fait
-- échouer l'inscription (la commande opérateur se relance) plutôt que de laisser l'instantané en place.
create or replace function app_private.erase_sale_snapshot_on_opposition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform app_private.erase_sale_market_estimate_snapshots(new.source_url, null);
  return new;
end;
$function$;

revoke all on function app_private.erase_sale_snapshot_on_opposition()
  from public, anon, authenticated;

create or replace trigger document_reading_exclusions_erase_sale_snapshot
  after insert on public.document_reading_exclusions
  for each row
  when (new.reason = 'opposition')
  execute function app_private.erase_sale_snapshot_on_opposition();

-- 4. Écriture avant la suppression de la vente ---------------------------------------------------------------
create or replace function app_private.snapshot_parcels_before_sale_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_parcel_ids text[];
begin
  begin
    v_key := app_private.sale_market_estimate_snapshot_key(old.id);

    -- Opposition inscrite pour cette vente : rien ne reste dans l'instantané.
    if exists (
      select 1
      from public.document_reading_exclusions exclusion
      where exclusion.reason = 'opposition'
        and (
          exclusion.source_url = old.source_url
          or exclusion.source_url in (
            select pg_catalog.jsonb_array_elements_text(
              case when pg_catalog.jsonb_typeof(old.source_urls) = 'array'
                then old.source_urls else '[]'::jsonb end
            )
          )
        )
    ) then
      delete from app_private.sale_market_estimate_snapshots snapshot
      where snapshot.snapshot_key = v_key;
      return old;
    end if;

    -- Fusion de doublons : la fiche conservée garde ses parcelles.
    if exists (
      select 1 from app_private.auction_sale_merges merged where merged.old_sale_id = old.id
    ) then
      return old;
    end if;

    select pg_catalog.array_agg(distinct reference.parcel_id order by reference.parcel_id)
      into v_parcel_ids
    from (
      select case
        when parcel.idu ~ '^[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4}$' then parcel.idu
        when parcel.insee ~ '^[0-9][0-9AB][0-9]{3}$'
          and parcel.section ~ '^[0-9A-Z]{1,2}$'
          and parcel.plan ~ '^[0-9]{1,4}$'
          then parcel.insee
            || case when parcel.prefix ~ '^[0-9]{3}$' then parcel.prefix else '000' end
            || pg_catalog.lpad(parcel.section, 2, '0')
            || pg_catalog.lpad(parcel.plan, 4, '0')
      end as parcel_id
      from (
        select
          pg_catalog.upper(
            pg_catalog.regexp_replace(coalesce(cadastre.parcel_id, ''), '[^0-9A-Za-z]', '', 'g')
          ) as idu,
          pg_catalog.upper(pg_catalog.btrim(coalesce(cadastre.code_insee, ''))) as insee,
          pg_catalog.upper(pg_catalog.btrim(coalesce(cadastre.section, ''))) as section,
          pg_catalog.btrim(coalesce(cadastre.parcel_number, '')) as plan,
          cadastre.raw_payload -> 'feature' -> 'properties' ->> 'com_abs' as prefix
        from public.auction_cadastre_parcels cadastre
        where cadastre.source_url = old.source_url
      ) parcel
    ) reference
    where reference.parcel_id is not null;

    update app_private.sale_market_estimate_snapshots snapshot
       set cadastre_parcel_ids = v_parcel_ids,
           surface_m2 = case when old.surface_m2 > 0 then old.surface_m2 end,
           listing_removed_at = pg_catalog.statement_timestamp()
     where snapshot.snapshot_key = v_key
       and snapshot.listing_removed_at is null;
  exception when others then
    -- Ne jamais bloquer la suppression de la vente pour un instantané.
    raise warning 'snapshot_parcels_before_sale_delete: not written (SQLSTATE %): %', sqlstate, sqlerrm;
  end;
  return old;
end;
$function$;

revoke all on function app_private.snapshot_parcels_before_sale_delete()
  from public, anon, authenticated;

comment on function app_private.snapshot_parcels_before_sale_delete() is
  'Juste avant la suppression d''une vente : complète son instantané d''estimation (s''il existe) par les identifiants DGFiP de ses parcelles, sa surface et la date de retrait de la fiche, une seule fois ; supprime l''instantané si une opposition est inscrite pour la vente ; rien pour une fusion de doublons. Une erreur ne bloque jamais la suppression.';

-- Création conditionnelle (supabase/README.md, règle 1) : aucun « drop trigger » sur auction_sales. Le nom place
-- le déclencheur après auction_sales_carry_* et auction_sales_snapshot_market_estimate (ordre alphabétique).
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.auction_sales'::regclass and tgname = 'auction_sales_snapshot_parcels'
  ) then
    create trigger auction_sales_snapshot_parcels
      before delete on public.auction_sales
      for each row execute function app_private.snapshot_parcels_before_sale_delete();
  end if;
end $$;

-- 5. Effacement des parcelles ---------------------------------------------------------------------------------
-- Pour le rapprochement DVF : rapprochement fait ou constaté impossible, parcelles et surface sont effacées.
-- Rend le nombre d'instantanés effacés.
create or replace function app_private.release_sale_market_estimate_snapshot_parcels(
  p_snapshot_keys text[],
  p_now timestamptz default statement_timestamp()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_released integer;
begin
  if p_now is null then
    raise exception using errcode = '22023', message = 'A timestamp is required.';
  end if;
  update app_private.sale_market_estimate_snapshots snapshot
     set cadastre_parcel_ids = null,
         surface_m2 = null,
         parcels_released_at = p_now
   where snapshot.snapshot_key = any(coalesce(p_snapshot_keys, '{}'::text[]))
     and (snapshot.cadastre_parcel_ids is not null or snapshot.surface_m2 is not null);
  get diagnostics v_released = row_count;
  return v_released;
end;
$function$;

revoke all on function app_private.release_sale_market_estimate_snapshot_parcels(text[], timestamptz)
  from public, anon, authenticated;
grant execute on function app_private.release_sale_market_estimate_snapshot_parcels(text[], timestamptz)
  to service_role;

comment on function app_private.release_sale_market_estimate_snapshot_parcels(text[], timestamptz) is
  'Efface parcelles et surface des instantanés donnés (rapprochement DVF fait ou constaté impossible) ; l''estimation reste jusqu''à 36 mois. Rend le nombre d''instantanés effacés. service_role seul.';

-- Même corps que 20261102110100, plus l'effacement des parcelles et de la surface 24 mois après l'audience.
-- Même signature, mêmes droits ; la clé sale_market_estimate_snapshots du résultat est inchangée.
create or replace function app_private.purge_market_estimate_snapshots(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer := 0;
  v_released integer := 0;
begin
  delete from app_private.sale_market_estimate_snapshots
  where sale_date < (p_now - app_private.market_estimate_snapshot_retention())::date;
  get diagnostics v_deleted = row_count;

  update app_private.sale_market_estimate_snapshots snapshot
     set cadastre_parcel_ids = null,
         surface_m2 = null,
         parcels_released_at = p_now
   where snapshot.sale_date < (p_now - app_private.market_estimate_snapshot_parcel_retention())::date
     and (snapshot.cadastre_parcel_ids is not null or snapshot.surface_m2 is not null);
  get diagnostics v_released = row_count;

  return pg_catalog.jsonb_build_object(
    'sale_market_estimate_snapshots', v_deleted,
    'sale_market_estimate_snapshot_parcels', v_released
  );
end;
$$;

revoke all on function app_private.purge_market_estimate_snapshots(timestamptz)
  from public, anon, authenticated;
grant execute on function app_private.purge_market_estimate_snapshots(timestamptz) to service_role;

notify pgrst, 'reload schema';

commit;
