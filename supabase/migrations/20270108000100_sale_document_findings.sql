begin;

set local lock_timeout = '2s';

-- Constats tirés des pièces d'une vente : pour treize sujets, ce que les pièces établissent sur le bien vendu.
--
-- Une ligne par vente : la dernière lecture (quand, sur quel texte, avec quel résultat) et, seulement quand toutes les pages
-- envoyées ont reçu une réponse, la liste des constats (colonne findings). Un sujet dont les pièces ne disent rien n'y est pas.
-- Écrite par services/data-pipeline/src/document_findings_pass.py ; la forme d'un constat vient de document_findings_rows.py,
-- et la fonction ci-dessous la ferme : changer l'une, c'est changer l'autre (test tests/test_document_findings_pass.py).
--
-- Une phrase citée a perdu ses noms par des filtres automatiques ; une phrase qui parle d'une personne n'est pas gardée.
-- La ligne part avec la vente (on delete cascade). Celle d'une vente exclue (public.document_reading_exclusions) est effacée par
-- la commande d'exclusion et par le passage suivant.
--
-- QUI LIT LES CONSTATS passe par la vue public.auction_sale_current_document_findings : elle ne rend que ceux tirés du texte et
-- de la vente d'aujourd'hui, jamais ceux d'une vente exclue. Il compare seulement rule_version à la version qu'il connaît.
--
-- Pas d'autre index que la clé : une ligne par vente lue, prise par vente, ou parcourue en entier une fois par passage.
--
-- Verrous : création d'une table, clé étrangère sans donnée à vérifier (verrou bref sur auction_sales).
-- ORDRE : avant le code, qui écrit la table. RETOUR ARRIÈRE : remettre le code précédent, puis, hors collecte (supprimer la
-- table bloque auction_sales, lectures comprises, d'où le délai) :
--   begin;
--   set local lock_timeout = '2s';
--   drop view if exists public.auction_sale_current_document_findings;
--   drop table if exists public.auction_sale_document_findings;
--   drop function if exists app_private.sale_document_findings_context_key(uuid);
--   drop function if exists app_private.are_sale_document_findings(jsonb);
--   drop function if exists app_private.is_sale_document_finding_proof(jsonb);
--   notify pgrst, 'reload schema';
--   commit;
-- Les risques et les notes déjà réécrits restent : les refaire est décrit dans services/data-pipeline/README.md.
--
-- CHANGER UNE FONCTION PLUS TARD. Les deux fonctions de contrôle : create or replace ne relit pas les lignes déjà écrites ;
-- retirer la contrainte, remplacer la fonction, remettre la contrainte en not valid, corriger les lignes, puis la valider.
-- L'empreinte : un autre résultat retire tous les constats de l'écran jusqu'à leur relecture.

create or replace function app_private.is_sale_document_finding_proof(p_proof jsonb)
returns boolean
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_typeof(p_proof) = 'object'
    and p_proof ?& array[
      'element', 'place', 'quote', 'quote_withheld', 'document_index', 'document_type', 'document_label', 'document_url',
      'page', 'document_date'
    ]
    and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(
      case when pg_catalog.jsonb_typeof(p_proof) = 'object' then p_proof else '{}'::jsonb end
    )) = 10
    and not pg_catalog.jsonb_path_exists(
      p_proof,
      '$.keyvalue() ? ((@.key == "element" || @.key == "place" || @.key == "quote" || @.key == "document_label"
        || @.key == "document_url" || @.key == "document_date") && @.value.type() != "string" && @.value.type() != "null")',
      '{}', true
    )
    and pg_catalog.char_length(coalesce(p_proof ->> 'element', '-')) between 1 and 60
    and pg_catalog.char_length(coalesce(p_proof ->> 'place', '-')) between 1 and 60
    and pg_catalog.char_length(coalesce(p_proof ->> 'quote', '-')) between 1 and 400
    and p_proof -> 'quote_withheld' = pg_catalog.to_jsonb((p_proof ->> 'quote') is null)
    -- L'annonce de la vente n'a ni numéro, ni page, ni date, ni lien ; une pièce a toujours un numéro et une page.
    and case when p_proof -> 'document_index' = 'null'::jsonb then
      p_proof ->> 'document_type' = 'annonce_vente'
      and p_proof -> 'page' = 'null'::jsonb
      and p_proof -> 'document_date' = 'null'::jsonb
      and p_proof -> 'document_url' = 'null'::jsonb
    else
      pg_catalog.jsonb_typeof(p_proof -> 'document_index') = 'number'
      and p_proof ->> 'document_index' ~ '^[1-9][0-9]{0,3}$'
      and pg_catalog.jsonb_typeof(p_proof -> 'page') = 'number'
      and p_proof ->> 'page' ~ '^[1-9][0-9]{0,4}$'
    end
    and pg_catalog.jsonb_typeof(p_proof -> 'document_type') = 'string'
    and p_proof ->> 'document_type' ~ '^[a-z0-9_]{1,40}$'
    and pg_catalog.char_length(coalesce(p_proof ->> 'document_label', '-')) between 1 and 120
    and coalesce(p_proof ->> 'document_url', 'https://-') ~ '^https?://'
    and coalesce(p_proof ->> 'document_date', '2000-01-01') ~ '^(19|20)[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$',
    false
  );
$$;

comment on function app_private.is_sale_document_finding_proof(jsonb) is
  'Vrai pour la preuve d''un constat : ses dix champs et aucun autre, bornés ; une phrase non reprise est signalée (quote_withheld).';

create or replace function app_private.are_sale_document_findings(p_findings jsonb)
returns boolean
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_typeof(p_findings) = 'array', false)
    and (
      select pg_catalog.count(*) = pg_catalog.count(distinct item ->> 'subject')
        and coalesce(pg_catalog.bool_and(coalesce(
          pg_catalog.jsonb_typeof(item) = 'object'
          and item ?& array['subject', 'state', 'reason', 'detail', 'scope', 'proofs']
          and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(
            case when pg_catalog.jsonb_typeof(item) = 'object' then item else '{}'::jsonb end
          )) = 6
          and item ->> 'subject' in (
            'amiante', 'plomb', 'termites', 'electricite', 'gaz', 'assainissement', 'dpe', 'desordres', 'servitude',
            'occupation', 'copropriete', 'peril', 'inondation'
          )
          and case item ->> 'state'
            when 'present' then item ->> 'reason' is null
            when 'absent' then item ->> 'reason' is null
            when 'to_check' then item ->> 'reason' in (
              'not_visited', 'pending', 'no_conclusion', 'doubt', 'contradiction', 'partial_reading', 'announced',
              'lot_unclear', 'other_building'
            )
            else false
          end
          and item ->> 'scope' in ('property', 'common_areas')
          -- Le détail est écrit par une règle : une valeur fermée par sujet, et par état.
          and (
            item ->> 'detail' is null
            or case
              when item ->> 'state' = 'absent' then
                (item ->> 'subject' = 'dpe' and item ->> 'detail' in ('A', 'B', 'C', 'D', 'E'))
                or (item ->> 'subject' = 'occupation' and item ->> 'detail' = 'free')
              when item ->> 'state' = 'present' then item ->> 'detail' = any (case item ->> 'subject'
                when 'amiante' then array['degraded', 'monitoring', 'good_condition']
                when 'plomb' then array['class_1', 'class_2', 'class_3']
                when 'electricite' then array['danger']
                when 'gaz' then array['immediate_danger', 'a1', 'a2']
                when 'assainissement' then array['danger', 'non_compliant', 'defects']
                when 'dpe' then array['F', 'G']
                when 'desordres' then array['severe']
                when 'servitude' then array['burden', 'benefit']
                when 'occupation' then array['rented', 'owner', 'without_title', 'occupied']
                when 'copropriete' then
                  array['building_arrears', 'procedure', 'administrator', 'works_voted']
                when 'inondation' then array['red_zone', 'blue_zone']
                else array[]::text[]
              end)
              else false
            end
          )
          -- Le DPE ne se conclut qu'avec sa classe.
          and not (
            item ->> 'subject' = 'dpe' and item ->> 'state' in ('present', 'absent') and item ->> 'detail' is null
          )
          -- Une à deux preuves ; aucune pour un diagnostic seulement annoncé, deux pour une contradiction. Une lecture partielle
          -- peut n'en avoir aucune : le constat du modèle n'a pas été retrouvé dans la page.
          and case when pg_catalog.jsonb_typeof(item -> 'proofs') = 'array' then
            case item ->> 'reason'
              when 'announced' then pg_catalog.jsonb_array_length(item -> 'proofs') = 0
              when 'partial_reading' then pg_catalog.jsonb_array_length(item -> 'proofs') between 0 and 2
              when 'contradiction' then pg_catalog.jsonb_array_length(item -> 'proofs') = 2
              else pg_catalog.jsonb_array_length(item -> 'proofs') between 1 and 2
            end
          end
          and (
            select coalesce(pg_catalog.bool_and(app_private.is_sale_document_finding_proof(proof)), true)
            from pg_catalog.jsonb_array_elements(
              case when pg_catalog.jsonb_typeof(item -> 'proofs') = 'array' then item -> 'proofs' else '[]'::jsonb end
            ) proof
          ),
          false
        )), true)
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(p_findings) = 'array' then p_findings else '[]'::jsonb end
      ) item
    );
$$;

comment on function app_private.are_sale_document_findings(jsonb) is
  'Vrai pour la colonne findings de public.auction_sale_document_findings : un constat au plus par sujet, toutes ses valeurs fermées.';

-- L'empreinte de ce que le passage lit sur la vente, hors du texte des pièces : type, titre, description, lot vendu, et parcelles
-- écrites dans l'annonce (celles trouvées par la position ne disent pas ce qui est vendu).
-- « cost » : elle relit la vente et ses parcelles ; au coût par défaut, lire quelques ventes pourrait la lancer sur toutes.
create or replace function app_private.sale_document_findings_context_key(p_sale_id uuid)
returns text
language sql
stable
security invoker
cost 5000
set search_path = ''
as $$
  select pg_catalog.md5(pg_catalog.jsonb_build_array(
    sale.property_type, sale.title, sale.description,
    coalesce(sale.quality_flags, '[]'::jsonb) ? 'multi_lot_sale'
      or coalesce(pg_catalog.jsonb_typeof(lot.selection), 'null') <> 'null',
    lot.selection -> 'status',
    lot.selection -> 'lot_number',
    lot.selection -> 'lot_count',
    lot.selection -> 'lot_label',
    (
      select coalesce(
        pg_catalog.jsonb_agg(distinct parcel.section || ' ' || pg_catalog.ltrim(parcel.parcel_number, '0')), '[]'::jsonb
      )
      from public.auction_cadastre_parcels parcel
      where parcel.source_url = sale.source_url
        and parcel.match_kind = 'reference_lookup'
        and parcel.section is not null
        and parcel.parcel_number is not null
    )
  )::text)
  from public.auction_sales sale
  -- « offset 0 » : raw_payload n'est ouvert qu'une fois.
  cross join lateral (select sale.raw_payload -> 'source_lot_selection' as selection offset 0) lot
  where sale.id = p_sale_id;
$$;

comment on function app_private.sale_document_findings_context_key(uuid) is
  'Empreinte de ce que le passage des constats lit sur une vente (colonne context_key), lue par lui et par la vue des constats en vigueur.';

-- La contrainte de la table et la vue les exécutent avec les droits de qui écrit ou lit.
revoke all on function app_private.is_sale_document_finding_proof(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.are_sale_document_findings(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.sale_document_findings_context_key(uuid) from public, anon, authenticated, service_role;
grant execute on function app_private.is_sale_document_finding_proof(jsonb) to service_role;
grant execute on function app_private.are_sale_document_findings(jsonb) to service_role;
grant execute on function app_private.sale_document_findings_context_key(uuid) to service_role;

create table if not exists public.auction_sale_document_findings (
  sale_id uuid primary key references public.auction_sales (id) on delete cascade,
  rule_version text not null,
  context_key text not null,
  texts_updated_at timestamptz,
  outcome text not null check (outcome in ('read', 'no_document', 'withheld', 'ai_failed', 'ai_waiting')),
  checked_at timestamptz not null default now(),
  findings jsonb check (findings is null or app_private.are_sale_document_findings(findings)),
  ai_input_key text,
  ai_attempts integer not null default 0 check (ai_attempts between 0 and 4),
  ai_next_attempt_at timestamptz,
  ai_called_at timestamptz,
  constraint auction_sale_document_findings_only_when_read check (
    (outcome = 'read') = (findings is not null)
  )
);

comment on table public.auction_sale_document_findings is
  'Ce que les pièces d''une vente établissent, sujet par sujet, lu par un modèle et contrôlé par règle. Réservée au serveur. Une phrase citée a été filtrée de ses noms ; celle qui parle d''une personne n''est pas gardée.';
comment on column public.auction_sale_document_findings.rule_version is
  'Version de la lecture (READING_VERSION, document_findings_ai.py) ; vide pour une vente à relire. Une autre version que celle en cours ne s''affiche pas.';
comment on column public.auction_sale_document_findings.context_key is
  'Empreinte du type de bien, du titre, de la description, des lots et des parcelles lus sur la vente : différente, les pièces sont relues.';
comment on column public.auction_sale_document_findings.texts_updated_at is
  'Date du texte des pièces lu (auction_extractions.updated_at), nulle si la vente n''en a pas : différente, les pièces sont relues.';
comment on column public.auction_sale_document_findings.outcome is
  'read : lue en entier ; no_document : ni pièce ni annonce lisible ; withheld : aucune page ne peut être envoyée ; ai_failed, ai_waiting : sans réponse.';
comment on column public.auction_sale_document_findings.findings is
  'Constats, un par sujet au plus : [{"subject", "state", "reason", "detail", "scope", "proofs": [{"element", "place", "quote", "quote_withheld", "document_index", "document_type", "document_label", "document_url", "page", "document_date"}]}]. Un sujet absent de la liste : les pages lues n''en disent rien.';
comment on column public.auction_sale_document_findings.ai_input_key is
  'Empreinte SHA-256 de la dernière demande au modèle : la même, les appels ne sont pas refaits.';
comment on column public.auction_sale_document_findings.ai_attempts is
  'Essais échoués de suite pour cette demande, écrits avant le premier appel ; quatre au plus.';
comment on column public.auction_sale_document_findings.ai_next_attempt_at is
  'Date du prochain essai : après un échec (ai_failed), nulle quand il n''y en a plus ; ou une heure après un arrêt par le budget en cours de lecture (ai_waiting).';
comment on column public.auction_sale_document_findings.ai_called_at is
  'Dernière lecture par le modèle pour cette vente ; comptée dans le plafond du jour.';

alter table public.auction_sale_document_findings enable row level security;
revoke all on table public.auction_sale_document_findings from public, anon, authenticated, service_role;
grant select, insert, update on table public.auction_sale_document_findings to service_role;

drop policy if exists auction_sale_document_findings_service_role on public.auction_sale_document_findings;
create policy auction_sale_document_findings_service_role
  on public.auction_sale_document_findings
  for all to service_role
  using (true)
  with check (true);

-- Les constats en vigueur : une lecture complète, du texte enregistré le plus récent et de la vente telle qu'elle est.
create or replace view public.auction_sale_current_document_findings
with (security_invoker = true)
as
select
  reading.sale_id,
  reading.rule_version,
  reading.findings,
  reading.checked_at
from public.auction_sale_document_findings reading
join public.auction_sales sale on sale.id = reading.sale_id
left join lateral (
  select extraction.updated_at
  from public.auction_extractions extraction
  where extraction.source_url = sale.source_url
    and extraction.provider = 'pdf_text'
  order by extraction.updated_at desc, extraction.id
  limit 1
) latest on true
where reading.outcome = 'read'
  and reading.texts_updated_at is not distinct from latest.updated_at
  and reading.context_key = app_private.sale_document_findings_context_key(reading.sale_id)
  and pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[reading.sale_id])) = 0;

comment on view public.auction_sale_current_document_findings is
  'Constats tirés du texte et de la vente d''aujourd''hui, hors ventes exclues. Réservée au serveur. Une vente absente de la vue n''est pas jugée : ne rien en conclure.';

revoke all on table public.auction_sale_current_document_findings from public, anon, authenticated, service_role;
grant select on table public.auction_sale_current_document_findings to service_role;

notify pgrst, 'reload schema';

commit;
