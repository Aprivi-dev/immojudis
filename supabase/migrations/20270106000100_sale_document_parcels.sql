begin;

set local lock_timeout = '2s';

-- Référence cadastrale d'une vente, lue dans le texte déjà enregistré de ses pièces.
--
-- Une ligne par vente : la dernière lecture (quand, sur quel texte, avec quel résultat) et, seulement quand la règle a retenu
-- une désignation, les parcelles, leur contenance écrite, la pièce et la page. Jamais la phrase lue : elle peut contenir un
-- nom. La règle est écrite une fois, dans services/data-pipeline/src/document_parcels.py (RULE_VERSION) ; la vue ci-dessous ne
-- rend que les lignes de cette version : changer l'une, c'est changer l'autre (test
-- services/data-pipeline/tests/test_document_parcels_pass.py).
--
-- La ligne part avec la vente (on delete cascade). Une vente exclue (public.document_reading_exclusions) n'est plus lue par
-- le pipeline, et la vue ne la rend plus.
--
-- Table à part de public.auction_cadastre_parcels, que lisent le rapprochement des prix et la qualité des annonces : une
-- référence lue dans une pièce n'y entre pas.
--
-- Verrous : création d'une table et d'une vue, clé étrangère sans donnée à vérifier (verrou bref sur auction_sales).
-- ORDRE : avant le code, qui écrit la table. RETOUR ARRIÈRE : remettre le code précédent, puis
--   drop view if exists public.auction_sale_document_parcel_refs; drop table if exists public.auction_sale_document_parcels;
-- MASQUER TOUT DE SUITE les références retenues : voir docs/operations/planification.md.

create table if not exists public.auction_sale_document_parcels (
  sale_id uuid primary key references public.auction_sales (id) on delete cascade,
  rule_version text not null,
  context_key text not null,
  texts_updated_at timestamptz,
  outcome text not null check (outcome ~ '^[a-z_]{1,40}$'),
  checked_at timestamptz not null default now(),
  parcel_refs jsonb,
  total_area_m2 integer check (total_area_m2 > 0),
  document_type text check (document_type in (
    'cahier_conditions_vente', 'conditions_vente', 'pv_huissier', 'pv_notaire', 'proces_verbal', 'annonce_vente'
  )),
  document_url text check (document_url ~ '^https?://'),
  page_number integer check (page_number > 0),
  -- Une à douze parcelles, et rien d'autre que leurs trois champs : aucun texte libre ne peut y entrer.
  constraint auction_sale_document_parcels_refs_shape check (
    parcel_refs is null
    or (
      jsonb_typeof(parcel_refs) = 'array'
      and jsonb_array_length(parcel_refs) between 1 and 12
      and jsonb_array_length(parcel_refs) = jsonb_array_length(jsonb_path_query_array(
        parcel_refs,
        'strict $[*] ? (@.prefix like_regex "^[0-9]{3}$" && @.section like_regex "^[A-Z]{1,2}$"
          && @.number like_regex "^[1-9][0-9]{0,3}$")'
      ))
      and not jsonb_path_exists(
        parcel_refs, '$[*].keyvalue() ? (@.key != "prefix" && @.key != "section" && @.key != "number")'
      )
    )
  ),
  constraint auction_sale_document_parcels_found_with_proof check (
    (outcome = 'found' and texts_updated_at is not null and parcel_refs is not null and document_type is not null
      and document_url is not null and page_number is not null)
    or (outcome <> 'found' and parcel_refs is null and total_area_m2 is null and document_type is null
      and document_url is null and page_number is null)
  )
);

comment on table public.auction_sale_document_parcels is
  'Dernière lecture de la référence cadastrale d''une vente dans le texte enregistré de ses pièces, et les seules parcelles retenues par la règle. Aucune citation, aucune adresse, aucun nom.';
comment on column public.auction_sale_document_parcels.context_key is
  'Empreinte de la commune, du code postal et des lots lus sur la vente : différente, les pièces sont relues.';
comment on column public.auction_sale_document_parcels.texts_updated_at is
  'Date du texte des pièces lu (auction_extractions.updated_at) : différente, les pièces sont relues.';
comment on column public.auction_sale_document_parcels.outcome is
  'Code de la dernière lecture (found, no_reference, references_disagree…).';
comment on column public.auction_sale_document_parcels.parcel_refs is
  'Parcelles retenues : [{"prefix": "000", "section": "AB", "number": "12"}]. Le préfixe est celui d''une commune absorbée.';
comment on column public.auction_sale_document_parcels.total_area_m2 is
  'Contenance totale écrite dans la pièce, ou somme quand chaque parcelle a la sienne ; à comparer au cadastre.';

alter table public.auction_sale_document_parcels enable row level security;
revoke all on table public.auction_sale_document_parcels from public, anon, authenticated, service_role;
grant select, insert, update on table public.auction_sale_document_parcels to service_role;

drop policy if exists auction_sale_document_parcels_service_role on public.auction_sale_document_parcels;
create policy auction_sale_document_parcels_service_role
  on public.auction_sale_document_parcels
  for all to service_role
  using (true)
  with check (true);

-- Seule lecture prévue pour l'application : référence retenue par la version en cours, vente non exclue.
create or replace view public.auction_sale_document_parcel_refs
with (security_invoker = true)
as
select
  sale.id as sale_id,
  sale.source_url,
  parcels.parcel_refs,
  parcels.total_area_m2,
  parcels.document_type,
  parcels.document_url,
  parcels.page_number,
  parcels.checked_at
from public.auction_sale_document_parcels parcels
join public.auction_sales sale on sale.id = parcels.sale_id
where parcels.outcome = 'found'
  and parcels.rule_version = 'document-parcels-1'
  and pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[sale.id])) = 0;

comment on view public.auction_sale_document_parcel_refs is
  'Référence cadastrale lue dans une pièce de la vente : seule source lue par l''application (serveur). Voir public.auction_sale_document_parcels.';

revoke all on table public.auction_sale_document_parcel_refs from public, anon, authenticated, service_role;
grant select on table public.auction_sale_document_parcel_refs to service_role;

notify pgrst, 'reload schema';

commit;
