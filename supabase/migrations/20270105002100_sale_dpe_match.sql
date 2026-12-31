begin;

set local lock_timeout = '2s';

-- DPE d'une vente retrouvé dans la base publique de l'ADEME (« DPE Logements existants (depuis juillet 2021) »).
--
-- Une ligne par vente : la dernière recherche (quand, avec quel résultat, quand recommencer) et, seulement quand la règle de
-- correspondance a désigné UN diagnostic, les champs utiles de celui-ci. Jamais un diagnostic écarté, une adresse, une
-- position ni une réponse brute : ils peuvent concerner un voisin. La règle est écrite une fois, dans
-- services/data-pipeline/src/dpe_match.py (MATCH_RULE_VERSION) ; la vue ci-dessous ne rend que les lignes de cette version :
-- changer l'une, c'est changer l'autre (test services/data-pipeline/tests/test_dpe.py).
--
-- La ligne part avec la vente (on delete cascade). Une vente exclue (public.document_reading_exclusions) n'est plus
-- recherchée par le pipeline, et la vue ne la rend plus.
--
-- Verrous : création d'une table et d'une vue, clé étrangère sans donnée à vérifier (verrou bref sur auction_sales).
-- ORDRE : avant le code, qui lit la vue. RETOUR ARRIÈRE : remettre le code précédent, puis
--   drop view if exists public.auction_sale_dpe_matches; drop table if exists public.auction_sale_dpe;
--   drop table if exists app_private.dpe_search_pause;
-- MASQUER TOUT DE SUITE les diagnostics retenus (la recherche éteinte n'efface rien) : voir docs/operations/planification.md.

create table if not exists public.auction_sale_dpe (
  sale_id uuid primary key references public.auction_sales (id) on delete cascade,
  rule_version text not null,
  input_key text not null,
  outcome text not null check (outcome ~ '^[a-z_]{1,40}$'),
  checked_at timestamptz not null default now(),
  next_check_at timestamptz not null,
  diagnostic_number text,
  established_at date,
  valid_until date,
  dpe_class text check (dpe_class in ('A', 'B', 'C', 'D', 'E', 'F', 'G')),
  ges_class text check (ges_class in ('A', 'B', 'C', 'D', 'E', 'F', 'G')),
  surface_m2 numeric check (surface_m2 > 0),
  property_type text check (property_type in ('maison', 'appartement')),
  floor text,
  address_number text,
  confidence numeric check (confidence >= 0 and confidence <= 1),
  dataset_updated_on date,
  constraint auction_sale_dpe_retained_diagnostic check (
    (diagnostic_number is null and established_at is null and valid_until is null and dpe_class is null
      and ges_class is null and surface_m2 is null and property_type is null and floor is null
      and address_number is null and confidence is null and dataset_updated_on is null)
    or (diagnostic_number is not null and established_at is not null and valid_until is not null
      and dpe_class is not null and property_type is not null and confidence is not null
      and dataset_updated_on is not null)
  )
);

comment on table public.auction_sale_dpe is
  'Dernière recherche du DPE d''une vente dans la base publique de l''ADEME, et le seul diagnostic retenu par la règle de correspondance. Aucun diagnostic écarté, aucune adresse, aucune réponse brute.';
comment on column public.auction_sale_dpe.input_key is
  'Empreinte de l''adresse, de la surface et du type lus sur la vente : différente, la vente est recherchée de nouveau.';
comment on column public.auction_sale_dpe.outcome is
  'Code du dernier passage (matched, ambiguous, none_at_address, unavailable…). Une panne garde le diagnostic déjà retenu.';
comment on column public.auction_sale_dpe.checked_at is
  'Dernière recherche aboutie ; une panne ne l''avance pas. La vue ne rend plus un diagnostic passé 120 jours sans recherche.';
comment on column public.auction_sale_dpe.address_number is
  'Numéro de voie du diagnostic, seulement quand la vente en a plusieurs (« 12-14 »).';
comment on column public.auction_sale_dpe.confidence is
  '0,9 : maison, seul diagnostic valide à l''adresse. 0,8 : appartement, seul diagnostic de même surface à l''adresse (jamais lu par la règle pépite).';
comment on column public.auction_sale_dpe.dataset_updated_on is
  'Jour de la dernière mise à jour du jeu de données annoncée par l''ADEME au moment de la recherche.';

alter table public.auction_sale_dpe enable row level security;
revoke all on table public.auction_sale_dpe from public, anon, authenticated;
grant select, insert, update on table public.auction_sale_dpe to service_role;

drop policy if exists auction_sale_dpe_service_role on public.auction_sale_dpe;
create policy auction_sale_dpe_service_role
  on public.auction_sale_dpe
  for all to service_role
  using (true)
  with check (true);

-- Attente demandée par l'ADEME (429) : une ligne, à part des ventes, pour que ni une vente modifiée ni une vente supprimée
-- ne la fasse oublier.
create table if not exists app_private.dpe_search_pause (
  singleton boolean primary key default true check (singleton),
  paused_until timestamptz not null
);
comment on table app_private.dpe_search_pause is
  'Aucun appel à l''ADEME avant cette date (réponse 429). Une seule ligne, écrite par services/data-pipeline/src/dpe.py.';
alter table app_private.dpe_search_pause enable row level security;
revoke all on table app_private.dpe_search_pause from public, anon, authenticated;
grant select, insert, update on table app_private.dpe_search_pause to service_role;
drop policy if exists dpe_search_pause_service_role on app_private.dpe_search_pause;
create policy dpe_search_pause_service_role
  on app_private.dpe_search_pause
  for all to service_role
  using (true)
  with check (true);

-- Seule lecture de l'application : diagnostic retenu, non expiré, recherché depuis moins de 120 jours (la recherche repasse
-- tous les 90 jours), vente non exclue.
create or replace view public.auction_sale_dpe_matches
with (security_invoker = true)
as
select
  sale.id as sale_id,
  sale.source_url,
  dpe.diagnostic_number,
  dpe.established_at,
  dpe.valid_until,
  dpe.dpe_class,
  dpe.ges_class,
  dpe.surface_m2,
  dpe.property_type,
  dpe.floor,
  dpe.address_number,
  dpe.confidence,
  dpe.dataset_updated_on
from public.auction_sale_dpe dpe
join public.auction_sales sale on sale.id = dpe.sale_id
where dpe.diagnostic_number is not null
  and dpe.rule_version = 'dpe-2'
  and dpe.valid_until >= (now() at time zone 'Europe/Paris')::date
  and dpe.checked_at >= now() - interval '120 days'
  and pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[sale.id])) = 0;

comment on view public.auction_sale_dpe_matches is
  'DPE de l''ADEME rapproché d''une vente : seule source lue par l''application (serveur). Voir public.auction_sale_dpe.';

revoke all on table public.auction_sale_dpe_matches from public, anon, authenticated;
grant select on table public.auction_sale_dpe_matches to service_role;

notify pgrst, 'reload schema';

commit;
