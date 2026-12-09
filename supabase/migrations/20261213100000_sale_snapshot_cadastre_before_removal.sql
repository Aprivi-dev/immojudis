begin;

set local lock_timeout = '5s';

-- Parcelles et surface d'une vente gardées dans son instantané d'estimation, juste avant la suppression de la
-- vente, pour pouvoir retrouver plus tard son prix officiel dans DVF.
--
-- POURQUOI. Une vente supprimée (purge de rétention, à l'heure de l'audience) emporte ses parcelles
-- (public.auction_cadastre_parcels, « on delete cascade » sur source_url). Or le prix d'une adjudication n'apparaît
-- dans DVF que 6 à 18 mois après l'audience, et le rapprochement (services/data-pipeline/src/outcome_ingestion/
-- dvf_adjudication.py, match_dvf_adjudication) plafonne son score à 0,49 sans parcelle commune. L'instantané
-- d'estimation (app_private.sale_market_estimate_snapshots, 20261102110100, 20261104110000, 20261108140000) garde
-- déjà la date d'audience, le tribunal, le type de bien, la mise à prix, l'estimation P10/P50/P90 et la version du
-- modèle : il lui manque la parcelle et la surface.
--
-- 1. Quatre colonnes de plus dans l'instantané, rien d'autre :
--      cadastre_parcel_ids  identifiants DGFiP des parcelles (14 caractères : code commune INSEE sur 5, préfixe
--                           de section sur 3, section sur 2, numéro de plan sur 4 ; le format de id_parcelle
--                           dans DVF), triés, sans doublon ; format contrôlé par app_private.is_dgfip_parcel_id ;
--      surface_m2           surface de la fiche (auction_sales.surface_m2) ;
--      listing_removed_at   date de retrait de la fiche (sa suppression du catalogue) ;
--      parcels_released_at  date à laquelle parcelles et surface ont été effacées.
--    Ni adresse postale, ni coordonnées, ni URL, ni texte libre, ni pièce, ni avocat, ni champ propre à une source
--    (prix ou résultat publié par Licitor). L'identifiant de parcelle contient le code INSEE de la commune et situe
--    le bien aussi précisément qu'une adresse ; il donne le propriétaire par le cadastre : c'est une donnée
--    personnelle indirecte.
--    Une parcelle n'est gardée que si son identifiant complet est connu : l'identifiant (parcel_id) s'il a la
--    forme DGFiP, sinon code INSEE + section + numéro, le préfixe venant de la réponse de l'API Carto
--    (com_abs), « 000 » à défaut (même convention que DVF). Une parcelle repérée seulement par son centre
--    (parcel_key « centroid-… ») n'est pas gardée : ce serait une position.
-- 2. Écriture : app_private.complete_sale_snapshot_before_removal, appelée par
--    app_private.snapshot_market_estimate_before_delete() (déclencheur « before delete » existant
--    auction_sales_snapshot_market_estimate) JUSTE APRÈS l'écriture de l'instantané : l'ordre est explicite et
--    aucun déclencheur n'est ajouté sur public.auction_sales. Toute suppression d'une vente est un DELETE qui
--    passe par ce déclencheur (purge de rétention public.purge_expired_auction_sales, nettoyage des annonces vides
--    app_private.delete_empty_listings, suppression des doublons secondaires par la collecte, réparation à la
--    main), quel que soit le rôle ; seuls un TRUNCATE, un « disable trigger » ou session_replication_role = replica
--    le contourneraient, et aucun chemin de suppression ne les emploie. Les parcelles sont encore lisibles (la
--    cascade passe après les déclencheurs « before ») et la fusion de doublons est déjà notée
--    (auction_sales_carry_* passe avant, ordre alphabétique des noms).
--    Le complément ne CRÉE jamais d'instantané : sans instantané il ne lit rien ; sinon il le complète une seule
--    fois (listing_removed_at). Rien pour une fusion de doublons. Une erreur du complément des parcelles est
--    journalisée en avertissement et ne bloque pas la suppression, comme l'instantané lui-même.
-- 3. Opposition. Il n'existe pas de chemin dédié qui retire une vente pour opposition ; la trace d'opposition
--    rattachée à une vente est public.document_reading_exclusions (motif « opposition », 20261208100000). Règle
--    unique en base : app_private.sale_has_opposition (l'URL de la vente ou une URL qu'elle a reprise d'un
--    doublon ; même correspondance que _sale_has_url_sql dans services/data-pipeline/src/
--    document_reading_exclusions.py).
--      * l'instantané n'est pas écrit pour une vente sous opposition (app_private.snapshot_sale_market_estimate,
--        redéfinie à l'identique de 20261108140000 plus ce contrôle) ;
--      * à la suppression, l'instantané d'une vente sous opposition est supprimé, hors du bloc qui avale les
--        erreurs : si l'effacement échoue, la suppression de la vente échoue ;
--      * à l'inscription d'une opposition, ou au passage d'une exclusion existante au motif « opposition »
--        (app_private.record_document_reading_opposition, appelée par la commande opérateur), le déclencheur
--        document_reading_exclusions_erase_sale_snapshot efface l'instantané, retrouvé par l'URL même après la
--        suppression de la vente (pont public.auction_sale_outcome_bridges : URL et identifiant de la vente à la
--        création du pont, lus seulement) ;
--      * chaque semaine, la purge (app_private.purge_market_estimate_snapshots) rejoue l'effacement pour toutes
--        les exclusions au motif « opposition » : elle rattrape les oppositions inscrites avant cette migration
--        (sans script de réparation) et celle inscrite pendant qu'une autre transaction écrivait l'instantané
--        (aucune des deux ne voit l'écriture de l'autre), au plus 7 jours après ;
--      * à la demande : app_private.erase_sale_market_estimate_snapshots par l'URL, ou par un identifiant de
--        parcelle.
--    LIMITE. Le pont est unique par URL et garde l'identifiant de la PREMIÈRE vente qui l'a créé. Si une autre
--    vente reprend ensuite la même URL et est supprimée à son tour, une opposition inscrite après cette suppression
--    n'efface par l'URL que l'instantané de la première vente : celui de la seconde reste (jusqu'à 36 mois).
--    Recours : l'effacement par identifiant de parcelle. Le test 932 décrit ce cas tel qu'il se comporte.
-- 4. Conservation en deux temps. Parcelles et surface : effacées dès que le rapprochement DVF est fait ou
--    constaté impossible (app_private.release_sale_market_estimate_snapshot_parcels, pour le rapprochement), et
--    24 mois après l'audience (app_private.market_estimate_snapshot_parcel_retention, seul endroit de la durée ;
--    purge hebdomadaire, donc au plus 24 mois et 7 jours, comme les 36 mois existants). Le reste de l'instantané :
--    36 mois après l'audience, inchangé (app_private.market_estimate_snapshot_retention). Les deux passent par
--    app_private.purge_market_estimate_snapshots, onzième purge de public.run_data_retention, qui n'est pas
--    redéfinie ; son résultat gagne deux clés : sale_market_estimate_snapshot_parcels (instantanés dont parcelles
--    et surface ont été effacées) et sale_market_estimate_snapshots_erased_on_opposition (instantanés effacés sur
--    opposition par le balayage hebdomadaire).
-- 5. Accès inchangé : RLS, aucun droit pour anon ni authenticated, lecture seule pour service_role ; les écritures
--    passent par les fonctions SECURITY DEFINER ci-dessous. Aucune lecture par l'application.
--
-- DÉPENDANCE NOUVELLE. La suppression d'une vente ET sa sortie de statut (UPDATE de status : l'instantané s'écrit
-- à ce moment) lisent public.document_reading_exclusions par app_private.sale_has_opposition, hors des blocs qui
-- avalent les erreurs. Si ce contrôle échoue, la suppression comme la mise à jour de la vente échouent. Donc
-- public.document_reading_exclusions ne peut plus être supprimée ni renommée, et ne doit pas être verrouillée
-- longtemps : un verrou exclusif sur elle bloque, pour sa durée, la purge et les sorties de statut des ventes.
-- Consigne reprise dans supabase/repairs/README.md.
--
-- Lecteur prévu : le rapprochement DVF des adjudications (services/data-pipeline/src/outcome_ingestion), dans un
-- lot suivant ; il appellera release_sale_market_estimate_snapshot_parcels pour chaque instantané traité.
--
-- CLÉ. L'instantané garde sa clé actuelle (snapshot_key, empreinte SHA-256 NON salée de l'identifiant de la
-- vente) : cette migration ne la change pas. app_private.sale_market_estimate_snapshot_key reproduit la formule
-- écrite en ligne dans app_private.snapshot_sale_market_estimate ; le test 932 vérifie qu'elles concordent.
--
-- Aucune écriture de données existantes : les colonnes ajoutées sont nulles pour les instantanés déjà écrits.
-- Verrous : ajout de colonnes et d'une contrainte sur app_private.sale_market_estimate_snapshots (table petite) ;
-- création d'un déclencheur sur public.document_reading_exclusions ; aucun verrou de structure sur
-- public.auction_sales (remplacement de fonctions seulement).
--
-- MISE EN LIGNE, dans cet ordre : (1) cette migration ; (2) seulement ensuite le code du pipeline qui appelle
-- app_private.record_document_reading_opposition (record_opposition_on_existing_exclusion dans
-- services/data-pipeline/src/document_reading_exclusions.py, appelée par
-- services/data-pipeline/scripts/exclude_sale_from_document_reading.py). Avant la migration, ce code échouerait
-- sur une opposition visant une URL déjà exclue.
--
-- RETOUR ARRIÈRE, dans cet ordre :
--   (1) retirer d'abord le code du pipeline ci-dessus (il appelle une fonction supprimée en (2)) ;
--   (2) puis, en une seule transaction :
--         begin;
--         -- Restaurer les trois fonctions redéfinies ici, et leurs commentaires, en exécutant leurs blocs
--         -- « create or replace function » et « comment on function » d'origine :
--         --   app_private.snapshot_market_estimate_before_delete()          : 20261102110100 ;
--         --   app_private.snapshot_sale_market_estimate(public.auction_sales) : 20261108140000 (fonction, revoke,
--         --                                                                    commentaire) ;
--         --   app_private.purge_market_estimate_snapshots(timestamptz)       : 20261102110100 (fonction, revoke,
--         --                                                                    grant à service_role).
--         comment on function app_private.purge_market_estimate_snapshots(timestamptz) is null;
--         -- Commentaire de la table : le texte de 20261108170000.
--         drop trigger if exists document_reading_exclusions_erase_sale_snapshot
--           on public.document_reading_exclusions;
--         alter table app_private.sale_market_estimate_snapshots
--           drop constraint if exists sale_market_estimate_snapshots_cadastre_check;
--         drop function if exists app_private.complete_sale_snapshot_before_removal(public.auction_sales);
--         drop function if exists app_private.erase_sale_snapshot_on_opposition();
--         drop function if exists app_private.record_document_reading_opposition(text, uuid);
--         drop function if exists app_private.erase_sale_market_estimate_snapshots(text, text);
--         drop function if exists app_private.release_sale_market_estimate_snapshot_parcels(text[], timestamptz);
--         drop function if exists app_private.sale_has_opposition(public.auction_sales);
--         drop function if exists app_private.sale_market_estimate_snapshot_key(uuid);
--         drop function if exists app_private.market_estimate_snapshot_parcel_retention();
--         drop function if exists app_private.are_dgfip_parcel_ids(text[]);
--         drop function if exists app_private.is_dgfip_parcel_id(text);
--         alter table app_private.sale_market_estimate_snapshots
--           drop column if exists cadastre_parcel_ids,
--           drop column if exists surface_m2,
--           drop column if exists listing_removed_at,
--           drop column if exists parcels_released_at;
--         commit;
--       Les parcelles gardées disparaissent avec leurs colonnes.

-- 1. Format, colonnes ---------------------------------------------------------------------------------------
create or replace function app_private.is_dgfip_parcel_id(p_parcel_id text)
returns boolean
language sql
immutable
strict
parallel safe
security invoker
set search_path = ''
as $$
  select p_parcel_id ~ '^[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4}$';
$$;

-- Aucun droit pour service_role : seuls la contrainte de la table et les fonctions SECURITY DEFINER ci-dessous
-- l'appellent (de même pour are_dgfip_parcel_ids et sale_market_estimate_snapshot_key).
revoke all on function app_private.is_dgfip_parcel_id(text) from public, anon, authenticated, service_role;

comment on function app_private.is_dgfip_parcel_id(text) is
  'Vrai pour un identifiant de parcelle DGFiP sur 14 caractères (INSEE sur 5, préfixe sur 3, section sur 2, numéro sur 4), le format id_parcelle de DVF. Seule écriture de ce format.';

create or replace function app_private.are_dgfip_parcel_ids(p_parcel_ids text[])
returns boolean
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select pg_catalog.cardinality(p_parcel_ids) > 0
    and coalesce(
      (select pg_catalog.bool_and(coalesce(app_private.is_dgfip_parcel_id(parcel_id), false))
         from pg_catalog.unnest(p_parcel_ids) parcel_id),
      false
    );
$$;

revoke all on function app_private.are_dgfip_parcel_ids(text[]) from public, anon, authenticated, service_role;

alter table app_private.sale_market_estimate_snapshots
  add column if not exists cadastre_parcel_ids text[],
  add column if not exists surface_m2 numeric,
  add column if not exists listing_removed_at timestamptz,
  add column if not exists parcels_released_at timestamptz;

alter table app_private.sale_market_estimate_snapshots
  drop constraint if exists sale_market_estimate_snapshots_cadastre_check;
alter table app_private.sale_market_estimate_snapshots
  add constraint sale_market_estimate_snapshots_cadastre_check check (
    (cadastre_parcel_ids is null or app_private.are_dgfip_parcel_ids(cadastre_parcel_ids))
    and (surface_m2 is null or surface_m2 > 0)
  );

comment on column app_private.sale_market_estimate_snapshots.cadastre_parcel_ids is
  'Identifiants DGFiP (14 caractères : INSEE, préfixe, section, numéro ; format id_parcelle de DVF) des parcelles de la vente, relevés juste avant sa suppression. Donnée personnelle indirecte (le cadastre donne le propriétaire ; l''identifiant contient le code de la commune et situe le bien). Effacés dès le rapprochement DVF fait ou impossible, et 24 mois après l''audience.';
comment on column app_private.sale_market_estimate_snapshots.surface_m2 is
  'Surface de la fiche (auction_sales.surface_m2) relevée juste avant sa suppression. Effacée avec les parcelles.';
comment on column app_private.sale_market_estimate_snapshots.listing_removed_at is
  'Date de retrait de la fiche (suppression de la vente du catalogue) ; nulle si la vente existe encore ou a été supprimée avant 20261213100000.';
comment on column app_private.sale_market_estimate_snapshots.parcels_released_at is
  'Date à laquelle parcelles et surface ont été effacées (rapprochement DVF fait ou impossible, ou 24 mois après l''audience).';

comment on table app_private.sale_market_estimate_snapshots is
  'Un instantané par vente de tribunal ou notariale, écrit juste avant la disparition de la ligne d''estimation (purge à l''audience ou sortie des statuts active/upcoming) : tribunal (nul pour une vente notariale), département, type de bien, mise à prix, date d''audience, estimation P10/P50/P90 et qualité, résultat de la règle pepite-v1 (version, statut, plafond de référence, prix probable, part B, ratio C, régime, occupation, état) et, pour une vente notariale dont la source a publié le résultat, prix d''adjudication et mention de résultat. Depuis 20261213100000, complété juste avant la suppression de la vente par les identifiants cadastraux de ses parcelles, sa surface et la date de retrait de la fiche, pour retrouver son prix dans DVF ; jamais écrit pour une vente sous opposition. Données non directement identifiantes, réidentifiables par recoupement avec l''annonce publique : le jour d''audience, le département, le type de bien et la mise à prix retrouvent l''annonce, donc le bien et son vendeur, souvent un particulier ; les références cadastrales, données personnelles indirectes, donnent le propriétaire par le cadastre. snapshot_key = empreinte SHA-256 non salée de l''identifiant de la vente (pseudonymisation, pas anonymisation). Parcelles et surface effacées dès le rapprochement DVF fait ou impossible, et 24 mois après l''audience (app_private.market_estimate_snapshot_parcel_retention) ; le reste conservé 36 mois après l''audience (app_private.market_estimate_snapshot_retention), purgé par run_data_retention. Effacement sur opposition : app_private.erase_sale_market_estimate_snapshots.';

-- 2. Durée des parcelles, clé, opposition -------------------------------------------------------------------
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
  'Durée de conservation des parcelles et de la surface d''un instantané d''estimation, comptée depuis la date d''audience : 24 mois (effacées plus tôt quand le rapprochement DVF est fait ou impossible).';

-- Même formule que celle écrite en ligne dans app_private.snapshot_sale_market_estimate.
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
  from public, anon, authenticated, service_role;

comment on function app_private.sale_market_estimate_snapshot_key(uuid) is
  'Clé de l''instantané d''estimation d''une vente (empreinte SHA-256 non salée de son identifiant), la même que celle écrite par app_private.snapshot_sale_market_estimate.';

-- La vente est sous opposition : son URL, ou une URL qu'elle a reprise d'un doublon, est exclue de la lecture des
-- pièces pour le motif « opposition ». Recherche par la clé primaire des exclusions. Correspondance URL <-> vente
-- (source_url, ou élément de source_urls quand c'est un tableau) : la même que _sale_has_url_sql dans
-- services/data-pipeline/src/document_reading_exclusions.py et que la recherche par URL de
-- app_private.erase_sale_market_estimate_snapshots ci-dessous ; à changer ensemble.
create or replace function app_private.sale_has_opposition(p_sale public.auction_sales)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.document_reading_exclusions exclusion
    where exclusion.reason = 'opposition'
      and exclusion.source_url = any(
        array[p_sale.source_url]
        || array(
          select pg_catalog.jsonb_array_elements_text(
            case when pg_catalog.jsonb_typeof(p_sale.source_urls) = 'array'
              then p_sale.source_urls else '[]'::jsonb end
          )
        )
      )
  );
$$;

revoke all on function app_private.sale_has_opposition(public.auction_sales)
  from public, anon, authenticated;

comment on function app_private.sale_has_opposition(public.auction_sales) is
  'Vrai quand l''URL de la vente, ou une URL qu''elle a reprise d''un doublon, est exclue de la lecture des pièces pour le motif opposition. Seule règle de la base pour l''instantané d''estimation (même correspondance que _sale_has_url_sql dans services/data-pipeline/src/document_reading_exclusions.py).';

-- 3. Effacement (opposition, effacement) --------------------------------------------------------------------
-- Par l'URL de l'annonce : vente en base (URL principale ou reprise : même correspondance que
-- app_private.sale_has_opposition et que _sale_has_url_sql dans services/data-pipeline/src/
-- document_reading_exclusions.py), ancienne URL d'un doublon fusionné, ou vente déjà supprimée retrouvée par le
-- pont du graphe des issues (clé source_key, unique : recherche indexée). Ou par un identifiant de parcelle DGFiP.
-- Rend le nombre d'instantanés supprimés.
-- LIMITE : le pont est unique par URL et garde l'identifiant de la première vente qui l'a créé. Une vente qui a
-- repris la même URL plus tard puis a été supprimée n'est pas retrouvée par l'URL : son instantané reste.
-- Recours : l'identifiant de parcelle.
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
  v_url text := nullif(pg_catalog.btrim(coalesce(p_source_url, '')), '');
  v_parcel_id text := nullif(
    pg_catalog.upper(
      pg_catalog.regexp_replace(coalesce(p_cadastre_parcel_id, ''), '[^0-9A-Za-z]', '', 'g')
    ),
    ''
  );
  v_deleted integer := 0;
  v_count integer;
begin
  if v_url is null and v_parcel_id is null then
    raise exception using errcode = '22023', message = 'Une URL d''annonce ou un identifiant de parcelle est requis.';
  end if;
  if v_parcel_id is not null and not app_private.is_dgfip_parcel_id(v_parcel_id) then
    raise exception using errcode = '22023',
      message = 'Identifiant de parcelle attendu sur 14 caractères (INSEE, préfixe, section, numéro).';
  end if;

  if v_url is not null then
    delete from app_private.sale_market_estimate_snapshots snapshot
    where snapshot.snapshot_key in (
      select app_private.sale_market_estimate_snapshot_key(sale.id)
      from public.auction_sales sale
      where sale.source_url = v_url
        or (pg_catalog.jsonb_typeof(sale.source_urls) = 'array' and sale.source_urls ? v_url)
      union
      select app_private.sale_market_estimate_snapshot_key(merged.old_sale_id)
      from app_private.auction_sale_merges merged
      where merged.old_source_url = v_url
      union
      select app_private.sale_market_estimate_snapshot_key(
        (bridge.source_snapshot ->> 'auction_sale_id_at_bridge')::uuid
      )
      from public.auction_sale_outcome_bridges bridge
      where bridge.source_key = app_private.auction_sale_catalogue_source_key(v_url)
        and bridge.source_url_snapshot = v_url
        and bridge.source_snapshot ->> 'auction_sale_id_at_bridge'
          ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    );
    get diagnostics v_count = row_count;
    v_deleted := v_deleted + v_count;
  end if;

  if v_parcel_id is not null then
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
  'Opposition ou effacement : supprime l''instantané d''estimation d''une vente, trouvé par l''URL de l''annonce (vente en base, ancienne URL d''un doublon fusionné, ou vente supprimée retrouvée par le pont du graphe des issues), ou par un identifiant de parcelle DGFiP (14 caractères ; toutes les ventes de la parcelle). Rend le nombre de lignes supprimées. service_role seul. Limite : le pont garde l''identifiant de la première vente qui a porté l''URL ; une vente supprimée qui avait repris la même URL plus tard n''est pas retrouvée par l''URL et son instantané reste : l''effacer par l''identifiant de parcelle.';

-- Une opposition inscrite, ou une exclusion existante passée au motif « opposition », efface l'instantané. Une
-- erreur fait échouer l'écriture de l'exclusion (la commande opérateur se relance) plutôt que de laisser
-- l'instantané en place.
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
  after insert or update of reason on public.document_reading_exclusions
  for each row
  when (new.reason = 'opposition')
  execute function app_private.erase_sale_snapshot_on_opposition();

-- L'exclusion d'une URL existe déjà pour un autre motif (correction, autre) : l'inscription d'une opposition
-- (insert ... on conflict do nothing) ne la changerait pas. Cette fonction fait passer le motif à « opposition »
-- (et rattache la demande si l'exclusion n'en avait pas), ce qui déclenche l'effacement. Rend le nombre
-- d'instantanés effacés. P0002 si l'URL n'est pas exclue.
create or replace function app_private.record_document_reading_opposition(
  p_source_url text,
  p_request_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_erased integer;
begin
  perform 1
  from public.document_reading_exclusions exclusion
  where exclusion.source_url = p_source_url
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Aucune exclusion pour cette URL.';
  end if;

  -- Effacement compté ici ; le déclencheur de la mise à jour le refait (sans effet).
  v_erased := app_private.erase_sale_market_estimate_snapshots(p_source_url, null);

  update public.document_reading_exclusions exclusion
     set reason = 'opposition',
         data_subject_request_id = coalesce(exclusion.data_subject_request_id, p_request_id)
   where exclusion.source_url = p_source_url
     and (
       exclusion.reason <> 'opposition'
       or (exclusion.data_subject_request_id is null and p_request_id is not null)
     );

  return v_erased;
end;
$function$;

revoke all on function app_private.record_document_reading_opposition(text, uuid)
  from public, anon, authenticated;
grant execute on function app_private.record_document_reading_opposition(text, uuid) to service_role;

comment on function app_private.record_document_reading_opposition(text, uuid) is
  'Fait passer au motif opposition l''exclusion existante d''une URL (et y rattache la demande si elle n''en avait pas), ce qui efface l''instantané d''estimation de la vente ; rend le nombre d''instantanés effacés. Appelée par la commande opérateur exclude_sale_from_document_reading quand l''URL était déjà exclue. service_role seul.';

-- 4. Écriture de l'instantané : rien pour une vente sous opposition -------------------------------------------
-- Corps identique à 20261108140000 (dernière définition, écrite en entier), plus le contrôle d'opposition dans la
-- garde. Même signature, mêmes droits.
create or replace function app_private.snapshot_sale_market_estimate(p_sale public.auction_sales)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_price numeric;
  v_result text;
begin
  -- Audience passée seulement, vente de tribunal ou notariale maintenue, jamais une fusion de doublons, jamais
  -- une vente sous opposition (hors du bloc protégé : une erreur de ce contrôle fait échouer l'appelant).
  if p_sale.sale_date is null
    or p_sale.sale_date > pg_catalog.now()
    or coalesce(p_sale.status, '') in ('postponed', 'cancelled', 'withdrawn', 'quarantined')
    or coalesce(p_sale.catalogue_quarantined, false)
    or p_sale.sale_venue_type is null
    or p_sale.sale_venue_type not in ('tribunal', 'notary')
    or (p_sale.sale_venue_type = 'tribunal' and p_sale.tribunal_code is null)
    or coalesce(p_sale.starting_price_eur, 0) <= 0
    or exists (
      select 1 from app_private.auction_sale_merges merged where merged.old_sale_id = p_sale.id
    )
    or app_private.sale_has_opposition(p_sale)
  then
    return;
  end if;

  begin
    -- Les initialisations sont DANS le bloc protégé : une lecture qui échoue (charge utile inattendue) est avalée
    -- avec le reste, elle n'arrête jamais la purge ni la mise à jour de la vente.
    v_key := pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to('sale-market-estimate-snapshot:v1:' || p_sale.id::text, 'UTF8')
      ),
      'hex'
    );
    -- Résultat publié d'une vente notariale (prix, mention). La mention vient d'une liste fermée : jamais un
    -- texte libre de l'annonce.
    v_price := case
      when p_sale.sale_venue_type = 'notary' and coalesce(p_sale.adjudication_price_eur, 0) > 0
        then p_sale.adjudication_price_eur
    end;
    v_result := case
      when p_sale.sale_venue_type = 'notary'
        and (p_sale.raw_payload -> 'source_property_features' -> 'sale_conditions' ->> 'result')
          in ('Vendu', 'Non vendu', 'Retiré de la vente', 'Vente reportée')
        then p_sale.raw_payload -> 'source_property_features' -> 'sale_conditions' ->> 'result'
    end;

    insert into app_private.sale_market_estimate_snapshots (
      snapshot_key, court_code, department, property_type, property_group, starting_price_eur,
      sale_date, value_p10_eur, value_p50_eur, value_p90_eur, actionable, comparable_count,
      confidence_score, engine_kind, model_version, estimate_computed_at,
      sale_venue_type, regime, occupancy, condition_status, pepite_rule_version, pepite_status,
      pepite_is_pepite, pepite_reference_ceiling_eur, pepite_probable_price_eur, pepite_chance_share,
      pepite_cost_ratio, pepite_evaluated_at, adjudication_price_eur, sale_result,
      estimate_model_version, estimate_engine_kind, pepite_input_estimate_computed_at,
      pepite_multiplier_key, pepite_multiplier, pepite_range_low_eur, pepite_range_high_eur,
      pepite_starting_share_of_value, pepite_estimate_reliability, pepite_estimate_effective_sample,
      pepite_chance_sample, pepite_chance_wilson_low, pepite_reason_codes, pepite_mode,
      pepite_frozen_at, pepite_first_pepite_at
    )
    select
      v_key,
      case when p_sale.sale_venue_type = 'tribunal' then p_sale.tribunal_code end,
      p_sale.department,
      p_sale.property_type,
      app_private.scenario_property_group(p_sale.property_type),
      p_sale.starting_price_eur,
      pg_catalog.timezone('Europe/Paris', p_sale.sale_date)::date,
      estimate.value_p10_eur,
      estimate.value_p50_eur,
      estimate.value_p90_eur,
      estimate.actionable,
      estimate.comparable_count,
      estimate.confidence_score,
      estimate.engine_kind,
      estimate.model_version,
      estimate.computed_at,
      p_sale.sale_venue_type,
      pepite.details ->> 'regime',
      pepite.details ->> 'occupancy',
      pepite.details ->> 'conditionStatus',
      pepite.rule_version,
      pepite.status,
      pepite.is_pepite,
      app_private.pepite_details_number(pepite.details, 'referenceCeilingEur'),
      app_private.pepite_details_number(pepite.details, 'probablePriceEur'),
      app_private.pepite_details_number(pepite.details, 'chanceShare'),
      app_private.pepite_details_number(pepite.details, 'costRatio'),
      pepite.evaluated_at,
      v_price,
      v_result,
      pepite.estimate_model_version,
      pepite.estimate_engine_kind,
      pepite.input_estimate_computed_at,
      pepite.details ->> 'multiplierKey',
      app_private.pepite_details_number(pepite.details, 'multiplier'),
      app_private.pepite_details_number(pepite.details, 'rangeLowEur'),
      app_private.pepite_details_number(pepite.details, 'rangeHighEur'),
      app_private.pepite_details_number(pepite.details, 'startingShareOfValue'),
      pepite.details ->> 'estimateReliability',
      app_private.pepite_details_number(pepite.details, 'estimateEffectiveSample'),
      app_private.pepite_details_number(pepite.details, 'chanceSample'),
      app_private.pepite_details_number(pepite.details, 'chanceWilsonLow'),
      case when pepite.sale_id is not null then pepite.reason_codes end,
      case when pepite.sale_id is not null then app_private.sale_pepite_mode() end,
      pepite.frozen_at,
      pepite.first_pepite_at
    from public.auction_sale_market_estimates estimate
    left join public.auction_sale_pepites pepite on pepite.sale_id = p_sale.id
    where estimate.auction_sale_id = p_sale.id
      and estimate.status = 'ready'
      and estimate.value_p50_eur > 0
    on conflict (snapshot_key) do nothing;

    -- Le résultat est publié après la sortie de statut : l'instantané existe déjà (la ligne d'estimation, elle,
    -- a disparu), seul son résultat vide est complété. L'estimation et la pépite gardées ne changent jamais.
    if v_price is not null or v_result is not null then
      update app_private.sale_market_estimate_snapshots snapshot
         set adjudication_price_eur = coalesce(snapshot.adjudication_price_eur, v_price),
             sale_result = coalesce(snapshot.sale_result, v_result)
       where snapshot.snapshot_key = v_key
         and (snapshot.adjudication_price_eur is null or snapshot.sale_result is null);
    end if;
  exception when others then
    -- Ne jamais bloquer la purge ni la mise à jour de la vente pour un instantané.
    raise warning 'snapshot_sale_market_estimate: not written (SQLSTATE %): %', sqlstate, sqlerrm;
  end;
end;
$function$;

revoke all on function app_private.snapshot_sale_market_estimate(public.auction_sales)
  from public, anon, authenticated;

comment on function app_private.snapshot_sale_market_estimate(public.auction_sales) is
  'Garde l''estimation de marché d''une vente de tribunal ou notariale dont l''audience est passée, avec le résultat de la règle de pépite (version de la règle, du modèle et du moteur, multiplicateur, fourchette, effectifs, motifs, mode, gel) et, pour une vente notariale, le résultat publié par la source, une seule fois (snapshot_key), juste avant la disparition de sa ligne d''estimation. Jamais pour une vente reportée, annulée, retirée, en quarantaine, fusionnée ou sous opposition (app_private.sale_has_opposition) ; une erreur d''écriture n''empêche jamais l''opération appelante.';

-- 5. Complément avant la suppression de la vente -------------------------------------------------------------
create or replace function app_private.complete_sale_snapshot_before_removal(p_sale public.auction_sales)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text := app_private.sale_market_estimate_snapshot_key(p_sale.id);
  v_parcel_ids text[];
begin
  -- Sans instantané, rien à lire ni à effacer : c'est le cas de la plupart des ventes supprimées.
  if not exists (
    select 1 from app_private.sale_market_estimate_snapshots snapshot where snapshot.snapshot_key = v_key
  ) then
    return;
  end if;

  -- Opposition : l'instantané est supprimé, hors du bloc protégé : si l'effacement échoue, la suppression de la
  -- vente échoue.
  if app_private.sale_has_opposition(p_sale) then
    delete from app_private.sale_market_estimate_snapshots snapshot where snapshot.snapshot_key = v_key;
    return;
  end if;

  -- Fusion de doublons : la fiche conservée garde ses parcelles.
  if exists (
    select 1 from app_private.auction_sale_merges merged where merged.old_sale_id = p_sale.id
  ) then
    return;
  end if;

  begin
    select pg_catalog.array_agg(distinct reference.parcel_id order by reference.parcel_id)
      into v_parcel_ids
    from (
      select case
        when app_private.is_dgfip_parcel_id(parcel.idu) then parcel.idu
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
        where cadastre.source_url = p_sale.source_url
      ) parcel
    ) reference
    where reference.parcel_id is not null;

    update app_private.sale_market_estimate_snapshots snapshot
       set cadastre_parcel_ids = v_parcel_ids,
           surface_m2 = case when p_sale.surface_m2 > 0 then p_sale.surface_m2 end,
           listing_removed_at = pg_catalog.statement_timestamp()
     where snapshot.snapshot_key = v_key
       and snapshot.listing_removed_at is null;
  exception when others then
    -- Ne jamais bloquer la suppression de la vente pour le complément des parcelles.
    raise warning 'complete_sale_snapshot_before_removal: not written (SQLSTATE %): %', sqlstate, sqlerrm;
  end;
end;
$function$;

revoke all on function app_private.complete_sale_snapshot_before_removal(public.auction_sales)
  from public, anon, authenticated;

comment on function app_private.complete_sale_snapshot_before_removal(public.auction_sales) is
  'Juste avant la suppression d''une vente, après l''écriture de son instantané : le complète (s''il existe) par les identifiants DGFiP de ses parcelles, sa surface et la date de retrait de la fiche, une seule fois ; le supprime si la vente est sous opposition (une erreur bloque alors la suppression) ; rien pour une fusion de doublons. Une erreur du complément ne bloque jamais la suppression.';

-- Même fonction que 20261102110100 (seule définition), plus le complément, appelé après l'instantané. Le
-- déclencheur auction_sales_snapshot_market_estimate n'est pas touché.
create or replace function app_private.snapshot_market_estimate_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.snapshot_sale_market_estimate(old);
  perform app_private.complete_sale_snapshot_before_removal(old);
  return old;
end;
$$;

revoke all on function app_private.snapshot_market_estimate_before_delete()
  from public, anon, authenticated;

-- 6. Effacement des parcelles ---------------------------------------------------------------------------------
-- Pour le rapprochement DVF (rapprochement fait ou constaté impossible) et pour la purge (24 mois) : parcelles et
-- surface sont effacées. Rend le nombre d'instantanés effacés.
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
  'Efface parcelles et surface des instantanés donnés (rapprochement DVF fait ou constaté impossible, ou échéance de 24 mois) ; l''estimation reste jusqu''à 36 mois. Rend le nombre d''instantanés effacés. service_role seul.';

-- Même corps que 20261102110100, plus deux étapes : le balayage des oppositions (d'abord) et l'effacement des
-- parcelles et de la surface 24 mois après l'audience. Même signature, mêmes droits ; la clé
-- sale_market_estimate_snapshots du résultat est inchangée.
create or replace function app_private.purge_market_estimate_snapshots(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_erased_on_opposition integer := 0;
  v_deleted integer := 0;
  v_released integer := 0;
begin
  -- Oppositions : l'effacement est rejoué pour chacune. Il rattrape celles inscrites avant 20261213100000 et celle
  -- inscrite pendant qu'une autre transaction écrivait l'instantané (aucune ne voit l'écriture de l'autre).
  select coalesce(
      pg_catalog.sum(app_private.erase_sale_market_estimate_snapshots(exclusion.source_url, null)),
      0
    )::integer
    into v_erased_on_opposition
  from public.document_reading_exclusions exclusion
  where exclusion.reason = 'opposition';

  delete from app_private.sale_market_estimate_snapshots
  where sale_date < (p_now - app_private.market_estimate_snapshot_retention())::date;
  get diagnostics v_deleted = row_count;

  v_released := app_private.release_sale_market_estimate_snapshot_parcels(
    array(
      select snapshot.snapshot_key
      from app_private.sale_market_estimate_snapshots snapshot
      where snapshot.sale_date < (p_now - app_private.market_estimate_snapshot_parcel_retention())::date
        and (snapshot.cadastre_parcel_ids is not null or snapshot.surface_m2 is not null)
    ),
    p_now
  );

  return pg_catalog.jsonb_build_object(
    'sale_market_estimate_snapshots', v_deleted,
    'sale_market_estimate_snapshot_parcels', v_released,
    'sale_market_estimate_snapshots_erased_on_opposition', v_erased_on_opposition
  );
end;
$$;

revoke all on function app_private.purge_market_estimate_snapshots(timestamptz)
  from public, anon, authenticated;
grant execute on function app_private.purge_market_estimate_snapshots(timestamptz) to service_role;

comment on function app_private.purge_market_estimate_snapshots(timestamptz) is
  'Purge hebdomadaire des instantanés d''estimation (onzième partie de run_data_retention) : rejoue l''effacement pour chaque exclusion au motif opposition (clé sale_market_estimate_snapshots_erased_on_opposition), supprime les instantanés de plus de 36 mois après l''audience (sale_market_estimate_snapshots), efface parcelles et surface 24 mois après l''audience (sale_market_estimate_snapshot_parcels).';

notify pgrst, 'reload schema';

commit;
