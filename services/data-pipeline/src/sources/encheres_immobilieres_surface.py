"""Surface du bien et surface du terrain lues dans le titre et le texte d'une vente Enchères Immobilières."""

from __future__ import annotations

import re
from decimal import Decimal

from src.enrichment.surface_reasoning import (
    SurfaceCandidate,
    extract_surface_facts_from_text,
    reason_about_surfaces,
)
from src.enrichment.surface_text_rules import value_belongs_to_other_object
from src.normalize import clean_text, parse_surface

# Terrain, extérieur ou annexe : leur mesure n'est jamais la surface du bien.
_ANNEX_NOUN = (
    r"(?:terrains?|parcelles?|jardins?|cour|parc|terrasses?|balcons?|loggias?|v[ée]randas?|piscines?|caves?|celliers?"
    r"|garages?|box|parkings?|stationnements?|d[ée]pendances?|annexes?|remises?|abris?|appentis|greniers?|combles?"
    r"|d[ée]barras)\b"
)
_ANNEX_RE = re.compile(rf"\b{_ANNEX_NOUN}", re.I)
_ANNEX_CLAUSE_RE = re.compile(rf"\s*(?:(?:une?|le|la|les|des|et)\s+)*{_ANNEX_NOUN}", re.I)
# Annexes que la règle commune (``value_belongs_to_other_object``) ne lit pas encore : « avec une cour de 40 m² »,
# « , terrasse de 20 m² ».
_MEASURED_ANNEX_RE = re.compile(
    rf"(?:\b(?:avec|et|plus|outre|dont)\s+|[,+]\s*)(?:(?:une?|le|la|les|des|son|sa|ses)\s+)?{_ANNEX_NOUN}"
    r"\s*(?:de|d['’]environ|:)?\s*$",
    re.I,
)
_PROPERTY_NOUN = (
    r"(?:appartement|studio|maison|villa|pavillon|chalet|duplex|triplex|loft|logement|immeuble|b[âa]timent|local)\b"
)
_PROPERTY_RE = re.compile(rf"\b{_PROPERTY_NOUN}", re.I)
_PROPERTY_OR_LAND_RE = re.compile(rf"\b(?:(?P<land>terrains?|parcelles?)\b|{_PROPERTY_NOUN})", re.I)
_AREA = r"(?P<value>[0-9]{1,6}(?:\s[0-9]{3})*(?:[,.][0-9]{1,3})?)\s*m\s?(?:2|²)(?!\w)"
_AREA_RE = re.compile(rf"(?<![\w,.]){_AREA}", re.I)
_LOOSE_AREA_RE = re.compile(
    r"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|logement)\b.{0,60}?"
    r"\b(?:de|surface\s+(?:de\s+)?)\s*(?P<value>[0-9][0-9\s.,]+)\s*m(?:2|²)\b",
    re.I,
)
# « Studio 18 m² », « Appartement 3 pièces 62,5 m² » : entre le type et la valeur, rien d'autre que ce qui décrit le
# bien entier. Tout autre mot (« et cave », « avec terrain », « comprenant ») peut porter la valeur.
_TITLE_AREA_RE = re.compile(
    rf"(?:une?\s+)?{_PROPERTY_NOUN}"
    r"(?:[\s,:(–-]+(?:d['’]habitation|de\s+(?:ville|village|plain[- ]pied)|individuelle|mitoyenne|meubl[ée]e?"
    r"|commercial|professionnel|industriel|artisanal|d['’]activit[ée]s?|de\s+rapport"
    r"|(?:de\s+)?type\s+[TF]?\s?[0-9]{1,2}|[TF]\s?[0-9]{1,2}(?:\s?bis)?"
    r"|(?:de\s+)?[0-9]{1,2}\s*(?:p|pi[eè]ces?(?:\s+principales?)?)|de|d['’]environ|environ)(?!\w))*"
    rf"[\s,:(–-]+{_AREA}",
    re.I,
)
# « 1 200 m² de terrain », « 500 m² terrain » : la valeur mesure le mot qui la suit, sauf s'il a la sienne
# (« 120 m² terrain 500 m² »).
_AREA_OF_ANNEX_RE = re.compile(
    rf"\s*(?:de\s+{_ANNEX_NOUN}|[(–-]?\s*{_ANNEX_NOUN}(?![^0-9]*{_AREA}))", re.I
)
# Motifs de rejet du tri commun qui disent « ce n'est pas le bien » ; les autres laissent la valeur lue jusqu'ici.
_OTHER_OBJECT_REASONS = frozenset(
    {"surface_of_land_or_annex", "parcel_total_land_surface", "secondary_building_surface"}
)
_SURFACE_KIND_RANK = {"explicit_carrez": 4, "explicit_habitable": 3, "explicit_total": 2, "explicit_built": 1}


def extract_property_surface(title: str | None, *texts: str | None) -> str | None:
    """Surface du bien, ou ``None`` dans le doute : la lecture commune (``normalize_sale``) décide alors.

    La première valeur du meilleur genre est rendue, sauf si elle mesure un terrain, une annexe ou un bâtiment
    secondaire (tri de la surface finale, ``reason_about_surfaces``) ; sinon la suivante, si elle est seule.
    """
    parts = [value for value in map(clean_text, (title, *texts)) if value]
    text = " ".join(parts)
    asset = extract_surface_facts_from_text(text)
    explicit = sorted(
        (item for item in (asset.explicit_surfaces if asset else []) if item.kind in _SURFACE_KIND_RANK),
        key=lambda item: (_SURFACE_KIND_RANK[item.kind], item.confidence),
        reverse=True,
    )
    first_noun = _PROPERTY_OR_LAND_RE.search(text)
    if explicit and first_noun and first_noun.group("land"):
        return _surface_text(explicit[0])  # le bien vendu est un terrain : sa mesure est la bonne
    if explicit:
        result = reason_about_surfaces([asset.model_copy(update={"explicit_surfaces": explicit})], context=text)
        rejected = {
            item["candidate"]["candidate_id"]
            for item in result.rejected_candidates
            if item["reason"] in _OTHER_OBJECT_REASONS
        }
        measured = [item for item in explicit if item.candidate_id not in rejected and not _measures_annex(item)]
        # Plusieurs valeurs restent après un rejet : plusieurs biens, aucune n'est sûre.
        if measured and (measured[0].value_m2 == explicit[0].value_m2 or len({x.value_m2 for x in measured}) == 1):
            return _surface_text(measured[0])
        if measured:
            return None
    # Les champs sont séparés ici : « Appartement avec cave » puis « Surface de 62 m² » mesure l'appartement.
    match = _LOOSE_AREA_RE.search(". ".join(parts))
    if match and not _lead_names_annex(match.string[: match.start("value")], parse_surface(match.group("value"))):
        return _same_text(match.group("value"), explicit)
    title_surface = _title_surface(clean_text(title))
    return _same_text(title_surface, explicit) if title_surface else None


def _same_text(value: str, explicit: list[SurfaceCandidate]) -> str | None:
    """Une même valeur s'écrit d'une seule façon, quel que soit le chemin qui l'a lue."""
    number = parse_surface(value)
    return next((_surface_text(item) for item in explicit if item.value_m2 == number), clean_text(value))


def _surface_text(candidate: SurfaceCandidate) -> str:
    """Écriture à garder telle quelle, exposant compris (« 7E+1 ») : elle entre dans ``evidence_fingerprint``, et une
    autre écriture de la même valeur relancerait l'extraction payante des faits de chaque vente concernée."""
    normalized = str(candidate.value_m2.normalize())
    return normalized if normalized in (candidate.evidence.quote or "") else normalized.replace(".", ",")


def _measures_annex(candidate: SurfaceCandidate) -> bool:
    """La valeur suit un terrain ou une annexe à un endroit au moins du texte cité (coupé, il peut perdre le mot).

    Une surface dite habitable ou Carrez porte sa propre preuve : « appartement avec cave, 62 m² habitables ».
    """
    if candidate.kind not in {"explicit_total", "explicit_built"}:
        return False
    quote = candidate.evidence.quote or ""
    return any(
        parse_surface(match.group("value")) == candidate.value_m2
        and _lead_names_annex(quote[: match.start()], candidate.value_m2)
        for match in _AREA_RE.finditer(quote)
    )


def _lead_names_annex(lead: str, value: Decimal | None) -> bool:
    """Entre le dernier bien nommé et la valeur, un terrain ou une annexe la reçoit.

    Une phrase « Surface de … » mesure le bien, même après « maison avec jardin. », sauf après « Terrain. » seul.
    """
    nouns = list(_PROPERTY_RE.finditer(lead))
    if not nouns:
        return False
    gap = lead[nouns[-1].end() :]
    *before, last = re.split(r"[.;:]\s", gap)
    if before and re.search(r"\b(?:surface|superficie)\b", last, re.I):
        if not _ANNEX_RE.search(last) and not _ANNEX_CLAUSE_RE.match(before[-1]):
            return False
    return value_belongs_to_other_object(gap, value) or bool(_MEASURED_ANNEX_RE.search(gap))


def _title_surface(title: str | None) -> str | None:
    """« Studio 18 m² » : lu dans le titre seul ; dans une description, cette forme mesure souvent une pièce."""
    match = _TITLE_AREA_RE.match(title or "")
    if match is None or _AREA_OF_ANNEX_RE.match(title, match.end()):
        return None
    # « Appartement 45 m² et 60 m² », « Appartement 45 m² et studio 18 m² » : plusieurs biens, rien de sûr.
    previous_end = match.end()
    for other in _AREA_RE.finditer(title, match.end()):
        if not (_ANNEX_RE.search(title[previous_end : other.start()]) or _AREA_OF_ANNEX_RE.match(title, other.end())):
            return None
        previous_end = other.end()
    return match.group("value")


def extract_land_surface(*values: str | None) -> str | None:
    text = " ".join(value for value in (clean_text(v) for v in values) if value)
    match = re.search(
        r"\b(?:terrain|parcelles?|jardin|contenance|cadastr[ée]e?).{0,120}?([0-9][0-9\s.,]+)\s*m(?:2|²)\b",
        text,
        flags=re.I,
    )
    if match:
        return clean_text(match.group(1))
    matches = re.findall(r"\b(\d{1,5})\s*a(?:\s*(\d{1,2})\s*ca)?\b", text, flags=re.I)
    if not matches or not re.search(r"\b(?:parcelles?|contenance|cadastr[ée]e?|terrain)\b", text, re.I):
        return None
    total = sum(int(ares) * 100 + int(centiares or 0) for ares, centiares in matches)
    return str(total) if total else None
