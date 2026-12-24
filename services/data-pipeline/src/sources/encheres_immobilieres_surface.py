"""Surface du bien et surface du terrain lues dans le titre et le texte d'une vente Enchères Immobilières."""

from __future__ import annotations

import re

from src.enrichment.surface_reasoning import (
    SurfaceCandidate,
    extract_surface_facts_from_text,
    reason_about_surfaces,
)
from src.enrichment.surface_text_rules import (
    ANNEX_NOUN,
    property_surface_after_large_annex,
    value_is_announced_as_property,
    value_measures_annex_of_property,
)
from src.normalize import clean_text, parse_surface

# Terrain ou annexe : leur mesure n'est jamais la surface du bien.
_OTHER_NOUN = rf"(?:(?:terrains?|parcelles?|jardins?)\b|{ANNEX_NOUN})"
_OTHER_RE = re.compile(rf"\b{_OTHER_NOUN}", re.I)
_PROPERTY_NOUN = (
    r"(?:appartement|studio|maison|villa|pavillon|chalet|duplex|triplex|loft|logement|immeuble|b[âa]timent|local)\b"
)
_PROPERTY_OR_LAND_RE = re.compile(rf"\b(?:(?P<land>terrains?|parcelles?)\b|{_PROPERTY_NOUN})", re.I)
# « Maison avec garage d'une surface habitable de 104 m² » : le garage n'est pas un bâtiment secondaire qu'on mesure.
_PROPERTY_WITH_ANNEX_RE = re.compile(rf"\b{_PROPERTY_NOUN}[^.;]*\b{ANNEX_NOUN}", re.I)
_AREA = r"(?P<value>[0-9]{1,6}(?:\s[0-9]{3})*(?:[,.][0-9]{1,3})?)\s*m\s?(?:2|²)(?!\w)"
_AREA_RE = re.compile(rf"(?<![\w,.]){_AREA}", re.I)
_LOOSE_AREA_RE = re.compile(
    r"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|logement)\b.{0,60}?"
    r"\b(?:de|surface\s+(?:de\s+)?)\s*(?P<value>[0-9][0-9\s.,]+)\s*m(?:2|²)\b",
    re.I,
)
# « Studio 18 m² », « Appartement 3 pièces 62,5 m² » : entre le type et la valeur, rien d'autre que ce qui décrit le
# bien entier. Tout autre mot (« et cave », « avec terrain », « comprenant ») peut porter la valeur. Répétition sans
# retour en arrière (``*+``) : « de 3 p de 3 p … » se lirait sinon de 2ⁿ façons.
_TITLE_AREA_RE = re.compile(
    rf"(?:une?\s+)?{_PROPERTY_NOUN}"
    r"(?:[\s,:(–-]+(?:d['’]habitation|de\s+(?:ville|village|plain[- ]pied)|individuelle|mitoyenne|meubl[ée]e?"
    r"|commercial|professionnel|industriel|artisanal|d['’]activit[ée]s?|de\s+rapport"
    r"|(?:de\s+)?type\s+[TF]?\s?[0-9]{1,2}|[TF]\s?[0-9]{1,2}(?:\s?bis)?"
    r"|(?:de\s+)?[0-9]{1,2}\s*(?:p|pi[eè]ces?(?:\s+principales?)?)|de|d['’]environ|environ)(?!\w))*+"
    rf"[\s,:(–-]+{_AREA}",
    re.I,
)
# « 1 200 m² de terrain », « 500 m² terrain » : la valeur mesure le mot qui la suit, sauf s'il a la sienne
# (« 120 m² terrain 500 m² »).
_AREA_OF_ANNEX_RE = re.compile(
    rf"\s*(?:de\s+{_OTHER_NOUN}|[(–-]?\s*{_OTHER_NOUN}(?![^0-9]*{_AREA}))", re.I
)
# Motifs de rejet du tri commun qui disent « ce n'est pas le bien » ; les autres laissent la valeur lue jusqu'ici.
# Son motif « terrain ou annexe » couvre des tournures ambiguës : ``_measures_other_object`` ne retient que les claires.
_OTHER_OBJECT_REASONS = frozenset({"parcel_total_land_surface", "secondary_building_surface"})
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
        reasons = {item["candidate"]["candidate_id"]: item["reason"] for item in result.rejected_candidates}
        measured = [item for item in explicit if not _measures_other_object(item, reasons.get(item.candidate_id))]
        if measured and measured[0].value_m2 == explicit[0].value_m2:
            return _surface_text(measured[0])
        # Après un rejet, seule une valeur unique annoncée comme celle du bien est sûre.
        if measured:
            sure = len({item.value_m2 for item in measured}) == 1 and any(map(_is_announced, measured))
            return _surface_text(measured[0]) if sure else None
    # Les champs sont séparés ici : « Appartement avec cave » puis « Surface de 62 m² » mesure l'appartement.
    match = _LOOSE_AREA_RE.search(". ".join(parts))
    if match:
        read = (match.string, match.start("value"), match.end(), parse_surface(match.group("value")))
        if stated := property_surface_after_large_annex(*read):
            return _same_text(stated, explicit)
        if not value_measures_annex_of_property(*read):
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


def _measures_other_object(candidate: SurfaceCandidate, reason: str | None) -> bool:
    """Terrain, annexe ou bâtiment secondaire, dit clairement ; ``reason`` est le motif de rejet du tri commun.

    La citation peut commencer au milieu d'un mot et répéter la phrase : la première occurrence qui suit un bien
    nommé décide. Une surface dite habitable ou Carrez porte sa propre preuve.
    """
    if reason in _OTHER_OBJECT_REASONS and not (
        reason == "secondary_building_surface" and _PROPERTY_WITH_ANNEX_RE.search(candidate.evidence.quote or "")
    ):
        return True
    if candidate.kind not in {"explicit_total", "explicit_built"}:
        return False
    quote = candidate.evidence.quote or ""
    spans = [
        match.span() for match in _AREA_RE.finditer(quote) if parse_surface(match.group("value")) == candidate.value_m2
    ]
    if any(property_surface_after_large_annex(quote, *span, candidate.value_m2) for span in spans):
        return True
    verdicts = (value_measures_annex_of_property(quote, *span, candidate.value_m2) for span in spans)
    return next((verdict for verdict in verdicts if verdict is not None), False)


def _is_announced(candidate: SurfaceCandidate) -> bool:
    quote = candidate.evidence.quote or ""
    return any(
        value_is_announced_as_property(quote, match.start(), match.end())
        for match in _AREA_RE.finditer(quote)
        if parse_surface(match.group("value")) == candidate.value_m2
    )


def _title_surface(title: str | None) -> str | None:
    """« Studio 18 m² » : lu dans le titre seul ; dans une description, cette forme mesure souvent une pièce."""
    match = _TITLE_AREA_RE.match(title or "")
    if match is None or _AREA_OF_ANNEX_RE.match(title, match.end()):
        return None
    # « Appartement 45 m² et 60 m² », « Appartement 45 m² et studio 18 m² » : plusieurs biens, rien de sûr.
    previous_end = match.end()
    for other in _AREA_RE.finditer(title, match.end()):
        if not (_OTHER_RE.search(title[previous_end : other.start()]) or _AREA_OF_ANNEX_RE.match(title, other.end())):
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
