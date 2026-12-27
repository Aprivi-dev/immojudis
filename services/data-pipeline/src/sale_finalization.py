"""Dernière préparation d'une vente normalisée avant sa publication dans l'application.

Sans lecture des pièces ni modèle : description de la source, position, tribunal, échéance d'un appel d'offres
lue sur la page, procédure, surfaces, caractéristiques et préparation au catalogue. Partagée par la collecte
(``src.main``) et la relecture d'une fiche (``src.source_detail``). Le recalcul d'une vente stockée
(``src.recompute_scoring``), la réparation des faits de la source (``src.source_extraction_backfill``) et la file des
pièces et des faits (``src.queued_runner``) en reprennent la partie commune, ``derive_sale_facts``.
"""

from __future__ import annotations

from collections.abc import Iterable

from src.asset_normalization import normalize_asset_features
from src.catalogue_readiness import apply_catalogue_readiness
from src.enrichment.extract_structured import extract_source_description
from src.enrichment.surface_reasoning import extract_and_apply_deterministic_surface_reasoning
from src.extraction_profiles import attach_source_property_features
from src.generated_blocks import GENERATED_SOURCE_BLOCKS
from src.geocode import geocode_sale, locate_sale_by_cadastre
from src.image_validation import filter_raw_image_url
from src.lot_scope import surface_reasoning_context
from src.models import AuctionSale
from src.pdf_offer_deadline import apply_page_offer_deadline
from src.property_rights import record_property_rights
from src.sale_procedure import PROCEDURE_FLAGS, classify_sale_procedure
from src.tribunal import fill_tribunal


def finalize_sale_for_app(sale: AuctionSale, *, geocode: bool = True) -> None:
    source_description = extract_source_description(sale)
    if source_description:
        sale.raw_payload["source_description"] = source_description
    else:
        sale.raw_payload.pop("source_description", None)
    (geocode_sale if geocode else locate_sale_by_cadastre)(sale)
    filter_raw_image_url(sale.raw_payload)
    apply_page_offer_deadline(sale)  # appel d'offres : date limite publiée sur la page (AGRASC, notaires, Cessions)
    derive_sale_facts(sale)
    apply_catalogue_readiness(sale)


def derive_sale_facts(sale: AuctionSale) -> None:
    """Tribunal, procédure, surfaces, caractéristiques et droits vendus : ce que la collecte, la file et les recalculs
    refont tous.

    L'ordre compte : la procédure lit le tribunal, et le contexte des surfaces se lit après la procédure, qui
    ajoute son bloc à ``source_blocks``.
    """
    fill_tribunal(sale)
    classify_sale_procedure(sale)
    context = surface_reasoning_context(sale)
    if context:
        extract_and_apply_deterministic_surface_reasoning(sale, context)
    normalize_asset_features(sale)
    attach_source_property_features(sale.raw_payload, property_type=sale.property_type)
    # Nue-propriété, usufruit, quote-part indivise : l'écart avec la valeur estimée ne vaut pas pour ces droits.
    record_property_rights(sale)


def settle_merged_facts(sale: AuctionSale) -> None:
    """Refait ces faits sur une vente réunie entre plusieurs sources, comme la finalisation finale les retrouvera.

    Deux fois : le premier passage pose un titre, un tribunal ou une surface que le second relit. Sans réseau ni lecture
    en base (le cadastre reste à ``finalize_sale_for_app``) : la publication l'appelle sous son verrou.
    """
    derive_sale_facts(sale)
    derive_sale_facts(sale)
    apply_catalogue_readiness(sale)


# Ce que ``derive_sale_facts`` réécrit en entier, d'après toute la vente. Le reste ne se reprend pas : une surface, un
# tribunal ou une caractéristique est aussi un fait de la page, et la description affichée le plus long de leurs textes.
_DERIVED_COLUMNS = (
    "investment_score", "investment_summary", "score_version", "score_confidence", "score_factors",
    "sale_venue_type", "sale_legal_framework", "sale_verification_status", "sale_procedure",
)
_DERIVED_PAYLOAD_KEYS = (
    "score_factors", "score_status", "investment_analysis", "asset_normalization", "sale_procedure",
    "source_procedure_profile", "source_field_observations",
)


def keep_derived_facts(sale: AuctionSale, stored: AuctionSale) -> None:
    """Rend à ``sale`` le score et la procédure de ``stored``, la même vente enregistrée avec toutes ses sources.

    Une page relue seule ne donne ni les pièces ni le texte des autres sources : son score et sa procédure ne sont pas
    ceux de la vente. L'appelant de la fusion les recalcule ensuite sur la vente entière. Rien n'est recopié en
    profondeur : ``sale`` ne doit pas être modifiée sur place ensuite.
    """
    for column in _DERIVED_COLUMNS:
        setattr(sale, column, getattr(stored, column))
    _copy_keys(sale.raw_payload, stored.raw_payload, _DERIVED_PAYLOAD_KEYS)
    if "surface_analysis" in sale.raw_payload:
        # Un texte sans surface n'efface pas l'analyse précédente : celle d'un texte disparu ne doit pas revenir.
        _copy_keys(sale.raw_payload, stored.raw_payload, ("surface_analysis",))
    blocks, stored_blocks = sale.raw_payload.get("source_blocks"), stored.raw_payload.get("source_blocks")
    if isinstance(blocks, dict) and isinstance(stored_blocks, dict):
        _copy_keys(blocks, stored_blocks, GENERATED_SOURCE_BLOCKS)
    sale.quality_flags = [
        *(flag for flag in sale.quality_flags if flag not in PROCEDURE_FLAGS),
        *(flag for flag in stored.quality_flags if flag in PROCEDURE_FLAGS),
    ]


def _copy_keys(target: dict, origin: dict, keys: Iterable[str]) -> None:
    for key in keys:
        if key in origin:
            target[key] = origin[key]
        else:
            target.pop(key, None)
