"""Surface écrite dans le titre d'une vente Enchères Immobilières (« Maison 84 m² »), souvent arrondie.

Le site arrondit la surface du bien au m² le plus proche : le titre désigne la bonne mesure du texte (83,80 m²), même
mal rattachée ailleurs, et ne sert lui-même que si le texte n'en donne aucune qui s'arrondisse à la sienne, ou
plusieurs différentes.
"""

from __future__ import annotations

import re
from decimal import ROUND_HALF_UP, Decimal

from src.enrichment.surface_text_rules import ANNEX_NOUN, AREA_PATTERN, value_measures_part_of_property
from src.surface_text_recovery import to_decimal

_SOURCE_NAME = "encheres_immobilieres"
PROPERTY_NOUN = (
    r"(?:appartement|studio|maison|villa|pavillon|chalet|duplex|triplex|loft|logement|immeuble|b[âa]timent|local)\b"
)
# Terrain ou annexe : leur mesure n'est jamais la surface du bien.
_OTHER_NOUN = rf"(?:(?:terrains?|parcelles?|jardins?)\b|{ANNEX_NOUN})"
_OTHER_RE = re.compile(rf"\b{_OTHER_NOUN}", re.I)
_AREA_RE = re.compile(rf"(?<![\w,.]){AREA_PATTERN}", re.I)
# « Studio 18 m² », « Appartement 3 pièces 62,5 m² » : entre le type et la valeur, rien d'autre que ce qui décrit le
# bien entier. Tout autre mot (« et cave », « avec terrain », « comprenant ») peut porter la valeur. Répétition sans
# retour en arrière (``*+``) : « de 3 p de 3 p … » se lirait sinon de 2ⁿ façons.
_TITLE_AREA_RE = re.compile(
    rf"(?:une?\s+)?{PROPERTY_NOUN}"
    r"(?:[\s,:(–-]+(?:d['’]habitation|de\s+(?:ville|village|plain[- ]pied)|individuelle|mitoyenne|meubl[ée]e?"
    r"|commercial|professionnel|industriel|artisanal|d['’]activit[ée]s?|de\s+rapport"
    r"|(?:de\s+)?type\s+[TF]?\s?[0-9]{1,2}|[TF]\s?[0-9]{1,2}(?:\s?bis)?"
    r"|(?:de\s+)?[0-9]{1,2}\s*(?:p|pi[eè]ces?(?:\s+principales?)?)|de|d['’]environ|environ)(?!\w))*+"
    rf"[\s,:(–-]+{AREA_PATTERN}",
    re.I,
)
# « 1 200 m² de terrain », « 500 m² terrain » : la valeur mesure le mot qui la suit, sauf s'il a la sienne
# (« 120 m² terrain 500 m² »).
_AREA_OF_ANNEX_RE = re.compile(
    rf"\s*(?:de\s+{_OTHER_NOUN}|[(–-]?\s*{_OTHER_NOUN}(?![^0-9]*{AREA_PATTERN}))", re.I
)


def is_rounding_of(rounded: Decimal | None, exact: Decimal | None) -> bool:
    """84 pour 83,80 ; ni 84 pour 84, ni 156 pour 156,99."""
    if rounded is None or exact is None or rounded == exact:
        return False
    decimals = max(0, -int(rounded.normalize().as_tuple().exponent))
    return exact.quantize(Decimal(1).scaleb(-decimals), ROUND_HALF_UP) == rounded


def surface_confirmed_by_title(source_name: str | None, title: str | None, text: str, read: Decimal | None) -> Decimal | None:
    """``read``, la surface lue par le collecteur, complétée ou précisée par le titre.

    Une valeur que le titre n'arrondit pas reste telle quelle : le titre ne départage pas deux mesures différentes.
    """
    stated = _title_surface(source_name, title)
    if stated is None or (read not in (None, stated) and not is_rounding_of(stated, read)):
        return read
    measures, parts = _values_rounded_by_title(stated, text)
    if read not in (None, stated) and read not in parts:
        return read
    return next(iter(measures)) if len(measures) == 1 else stated


def values_ruled_out_by_title(source_name: str | None, title: str | None, text: str) -> frozenset[Decimal]:
    """Ce que le titre écarte du texte : son propre arrondi quand l'exact y est, la pièce de même taille que le bien, et
    plusieurs mesures différentes dont rien ne dit laquelle est la bonne."""
    stated = _title_surface(source_name, title)
    if stated is None:
        return frozenset()
    measures, parts = _values_rounded_by_title(stated, text)
    return parts | ({stated} if len(measures) == 1 else measures)


def _values_rounded_by_title(stated: Decimal, text: str) -> tuple[frozenset[Decimal], frozenset[Decimal]]:
    """Mesures du texte que le titre arrondit : (celles du bien, celles qui ne mesurent qu'une pièce ou une annexe)."""
    same = [
        (value, value_measures_part_of_property(text, *match.span(), value))
        for match in _AREA_RE.finditer(text)
        if is_rounding_of(stated, value := to_decimal(match["value"]))
    ]
    measures = frozenset(value for value, is_part in same if not is_part)
    return measures, frozenset(value for value, _ in same) - measures


def _title_surface(source_name: str | None, title: str | None) -> Decimal | None:
    """« Studio 18 m² » : lu dans le titre seul ; dans une description, cette forme mesure souvent une pièce."""
    if source_name != _SOURCE_NAME:
        return None
    match = _TITLE_AREA_RE.match(title or "")
    if match is None or _AREA_OF_ANNEX_RE.match(title, match.end()):
        return None
    # « Appartement 45 m² et 60 m² », « Appartement 45 m² et studio 18 m² » : plusieurs biens, rien de sûr.
    previous_end = match.end()
    for other in _AREA_RE.finditer(title, match.end()):
        if not (_OTHER_RE.search(title[previous_end : other.start()]) or _AREA_OF_ANNEX_RE.match(title, other.end())):
            return None
        previous_end = other.end()
    return to_decimal(match["value"])
