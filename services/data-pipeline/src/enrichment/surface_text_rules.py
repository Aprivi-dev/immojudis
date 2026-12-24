"""Règles de lecture qui décident si une valeur en m² appartient bien au libellé qui la précède.

Audit du 03/11/2026 : des surfaces fausses étaient affichées parce qu'un libellé était rattaché à une
valeur qui ne le concernait pas :

* « une chambre, un bureau/chambre, présentant une superficie de 75,34 m² » lu comme une chambre de
  75,34 m², puis la même phrase, recopiée dans la description, le texte de la page et la description de
  la source, additionnée trois fois (226,02 m²) ;
* « Surface habitable Bureau n°1 ROC 13,450 m2 » (en-tête d'un tableau de pièces) lu comme la surface
  habitable du bien ;
* « surface habitable totale, 158,82 m² de surface au sol totale » : la surface au sol prise pour la
  surface habitable ;
* « 63,36 m² Loi Carrez (77,56 m² surface au sol) » : la surface au sol prise pour la Carrez.

Une valeur manquante est acceptable, une valeur fausse ne l'est pas : dans le doute, la valeur est écartée.
"""

from __future__ import annotations

import re
from decimal import Decimal

from src.text_folding import ascii_alnum_words, to_ascii

# Ce qui sépare une pièce de la valeur qui suit : fin de phrase, nouvel élément d'une énumération
# (« , un bureau », « , présentant »), ou un mot qui désigne le bien entier ou un autre local.
_MEASUREMENT_GAP_BREAK_RE = re.compile(
    r"[;!?]|\.(?=\s)"
    r"|,\s*(?:un|une|des|deux|trois|quatre|le|la|les|l['’]|et|pr[ée]sent\w*|d['’]une?|soit|pour|ainsi|outre)\b"
    r"|\b(?:biens?|tout|ensemble|lots?|logements?|appartements?|maisons?|villas?|local|locaux|entrep[ôo]ts?"
    r"|immeubles?|b[âa]timents?|propri[ée]t[ée]s?|pr[ée]sent\w*|totale?s?|superficies?\s+(?:de|d['’])"
    r"|surfaces?\s+(?:de|d['’])\s|pavillons?|studios?|habitation|unit[ée]s?)\b",
    re.I,
)
MAX_MEASUREMENT_GAP_CHARS = 60

# Après la valeur : une surface « au sol » (hauteur sous plafond < 1,80 m comprise) n'est ni une Carrez ni
# une surface habitable.
_GROUND_AREA_AFTER_RE = re.compile(
    r"^\s*(?:m\s*(?:2|²))?\s*(?:\)\s*)?(?:de\s+)?(?:la\s+)?(?:surface|superficie)?\s*(?:totale\s+)?au\s+sol\b",
    re.I,
)
# Entre un libellé (« surface habitable totale ») et sa valeur : pas de virgule (la valeur appartient alors à
# l'élément suivant de l'énumération) ni de nom de pièce (en-tête de tableau suivi d'une ligne de pièce).
_LABEL_GAP_ROOM_RE = re.compile(
    r"\b(?:bureaux?|chambres?|s[ée]jour|salon|cuisine|entr[ée]e|wc|w\.c|toilettes?|salle|d[ée]gagement|couloir"
    r"|palier|cellier|buanderie|dressing|garage|caves?|grenier|combles?|studio|v[ée]randa|loggia|balcon|terrasse"
    r"|pi[eè]ce|local|lot)\b",
    re.I,
)
_EXCLUDED_SPACE_RE = re.compile(
    r"\b(?:hors|sans|hormis|except[ée]e?s?|non\s+compris(?:e|es|s)?)\s+(?:(?:d[eu]s?|les?|la|l['’])\s*)?[\w-]+",
    re.I,
)


# Terrain ou annexe nommé entre le bien et sa valeur : « une maison … construite sur un terrain de forme
# rectangulaire de 207 m² », « une maison avec un jardin de 500 m² » (audit du 03/11/2026, e34acc33, db4a22d3).
_LAND_OBJECT_RE = re.compile(r"\b(?:terrains?|parcelles?|jardins?|contenance|cadastr\w*)\b", re.I)
# Annexes : la seule liste. Les premières reçoivent aussi une mesure indirecte dans le tri de la surface finale
# (« avec un garage d'une superficie de 25 m² ») ; les suivantes, seulement une mesure directe (« cour de 40 m² »).
# Une annexe ne reçoit la valeur que si elle est ajoutée au bien : « une maison sur cave partielle de 152,64 m² »
# (89179e7a) et « un appartement sur cour de 40 m² » mesurent le bien.
_INDIRECT_ANNEXES = (
    r"garages?|caves?|parkings?|box|terrasses?|balcons?|piscines?|greniers?|combles?|d[ée]pendances?|annexes?"
    r"|granges?|remises?|hangars?|abris?|celliers?"
)
ANNEX_NOUN = (
    rf"(?:{_INDIRECT_ANNEXES}|cour|courettes?|loggias?|v[ée]randas?|parc|stationnements?|appentis|d[ée]barras"
    r"|ateliers?|sous-sols?)\b"
)
# Plus grande taille plausible de chaque annexe : au-delà, « appartement avec balcon de 82 m² » mesure sans doute le bien,
# et la valeur reste celle du bien.
_LARGEST_ANNEXES_M2 = (
    (r"balcons?|loggias?|v[ée]randas?|caves?|celliers?|box|parkings?|stationnements?|d[ée]barras|abris?", Decimal("30")),
    (ANNEX_NOUN, Decimal("60")),
)
_ANNEX_NOUN_RE = re.compile(rf"\b{ANNEX_NOUN}", re.I)
_BUILT_ANNEX_RE = re.compile(rf"\b(?!cour\b|courettes?\b|parc\b){ANNEX_NOUN}", re.I)
_ANNEX_ARTICLE = r"(?:(?:une?|le|la|les|l['’]|des|son|sa|ses|deux|trois)\s+)?"
_ANNEX_OBJECT_RE = re.compile(
    rf"\b(?:avec|et|plus|outre|ainsi\s+que|dont)\s+{_ANNEX_ARTICLE}(?:{_INDIRECT_ANNEXES})\b", re.I
)
# La valeur suit aussitôt l'annexe : « avec une grande terrasse de 20 m² », « , cave 8 m² ».
_MEASURED_ANNEX_RE = re.compile(
    rf"(?:\b(?:avec|(?P<and>et)|plus|outre|ainsi\s+que|dont|comprenant)\s+|[,+/:–-]\s*)(?P<article>{_ANNEX_ARTICLE})"
    r"(?:(?:grande?s?|petite?s?|belles?|beaux?|vastes?|larges?|jolie?s?)\s+)?(?:places?\s+de\s+)?"
    rf"(?P<noun>{ANNEX_NOUN})(?:\s+(?:privati(?:f|ve)s?|attenante?s?|int[ée]rieure?s?|ext[ée]rieure?s?|commune?s?|ferm[ée]e?s?"
    r"|couverte?s?|double))?(?P<of>\s+(?:de|d['’]environ|d['’]env\.?))?\s*$",
    re.I,
)
# Sous 9 m² (surface minimale d'un logement décent), « cave 8 m² » ne peut mesurer que l'annexe ; au-dessus,
# « avec garage 95 m² » ou « avec cave et parking 62 m² » peut mesurer le bien.
_SMALLEST_DWELLING_M2 = Decimal("9")
_DWELLING_NOUN_RE = re.compile(
    r"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|logement|pavillon|studio|habitation)s?\b", re.I
)
# Une surface dite habitable, Carrez ou privative, ou un champ « Surface … » collé au texte précédent, mesure le bien ;
# « d'une surface de … » se rattache à ce qui précède, et la surface du terrain ou de la copropriété n'est pas la sienne.
_OTHER_AREA = (
    r"(?!\s*:?\s*(?:cadastr\w*|non\s+habitables?|au\s+sol|ext[ée]rieure|annexes?\b"
    rf"|(?:d[eu]s?|de\s+la|de\s+l['’])\s*(?:terrains?|parcelles?|jardins?|copropri[ée]t[ée]|lot|{ANNEX_NOUN})))"
)
_AREA_WORD = r"(?:surface|superficie)\b"
_PROPERTY_LABEL = (
    r"(?:(?<!non\s)\bhabitables?\b|(?<!hors\s)(?<!hors\sloi\s)(?<!loi\s)\b(?:loi\s+)?carrez\b"
    rf"|\b{_AREA_WORD}[^.;,\n]{{0,20}}\bprivative\b)"
)
_PROPERTY_FIELD_RE = re.compile(
    rf"{_PROPERTY_LABEL}|(?<!une\s)(?<!la\s)(?<!sa\s)(?<!de\s)(?<!en\s)(?<!et\s)(?<!pour\s)\b{_AREA_WORD}{_OTHER_AREA}", re.I
)


def value_belongs_to_other_object(gap: str, value: Decimal | None = None) -> bool:
    """Vrai quand, entre le nom du bien et la valeur, un terrain ou une annexe reçoit cette valeur.

    Seul le dernier objet nommé compte, et seulement s'il n'est séparé de la valeur ni par une virgule ni par
    un nouveau nom de logement : « maison avec jardin, d'une surface de 90 m² » reste la surface de la maison.
    Une contenance est un nombre entier de m² : « … et terrain attenant d'une superficie de 202,96 m2 » (afc981e0,
    terrain de 37 a 92 ca) est une surface mesurée du bâti.
    """
    others = [*_land_objects(gap, value), *_ANNEX_OBJECT_RE.finditer(gap)]
    if others and _reaches_the_value(gap[max(item.end() for item in others) :]):
        return True
    return _annex_is_measured(gap, value)


def value_clearly_measures_other_object(gap: str, value: Decimal | None) -> bool:
    """Comme ``value_belongs_to_other_object``, sans les tournures ambiguës : de quoi retirer une valeur lue d'une page.

    « avec balcon et cave d'une superficie de 78,42 m² », « avec cave et parking 62 m² » mesurent souvent l'appartement.
    """
    land = _land_objects(gap, value)
    if land:
        tail = gap[land[-1].end() :]
        # « avec parking d'une contenance de 54 m² » : une mesure indirecte de l'annexe, comme « d'une superficie de ».
        indirect = land[-1].group().lower() == "contenance" and _BUILT_ANNEX_RE.search(gap[: land[-1].start()])
        if not indirect and _reaches_the_value(tail) and not _ANNEX_NOUN_RE.search(tail) and not re.search(r"[()\n]|\.\s", tail):
            return True
    return _annex_is_measured(gap, value)


def _land_objects(gap: str, value: Decimal | None) -> list[re.Match[str]]:
    whole = value is None or value == value.to_integral_value()
    return list(_LAND_OBJECT_RE.finditer(gap)) if whole else []


def _reaches_the_value(tail: str) -> bool:
    return not ("," in tail or _DWELLING_NOUN_RE.search(tail) or _PROPERTY_FIELD_RE.search(tail))


def _annex_is_measured(gap: str, value: Decimal | None) -> bool:
    return _is_attached_to_an_annex(gap, value) and not _exceeds_its_annex(gap, value)


def _exceeds_its_annex(gap: str, value: Decimal | None) -> bool:
    measured = _MEASURED_ANNEX_RE.search(gap)
    if measured is None or value is None:
        return False
    return value > _largest_annex(measured["noun"])


def _largest_annex(noun: str) -> Decimal:
    return next(size for nouns, size in _LARGEST_ANNEXES_M2 if re.fullmatch(nouns, noun, re.I))


def _is_attached_to_an_annex(gap: str, value: Decimal | None) -> bool:
    measured = _MEASURED_ANNEX_RE.search(gap)
    if measured is None:
        return False
    if value is not None and value < _SMALLEST_DWELLING_M2:
        return True
    areas = list(re.finditer(r"m\s?(?:2|²)", gap, re.I))
    since_last_area = areas[-1].end() if areas else 0
    if measured["of"] is None or len(_ANNEX_NOUN_RE.findall(gap[since_last_area:])) != 1:
        return False
    # « avec réserve et cave de 85 m² », « maison et hangar de 300 m² » : la valeur peut couvrir les deux.
    if measured["and"] and (gap[since_last_area : measured.start()].strip(" ),") or not (areas or measured["article"])):
        return False
    return True


SENTENCE_END_RE = re.compile(r"[;\n]|\.(?=\s)")
# Bien vendu, et non l'immeuble où il se trouve : « dans un immeuble, un garage de 15 m² » vend le garage.
_SOLD_PROPERTY_RE = re.compile(
    r"(?<!dans\sun\s)(?<!dans\sl['’])(?<!d['’]un\s)(?<!de\sl['’])"
    r"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|logement|pavillon|studio|habitation|chalet|duplex|triplex"
    r"|loft|propri[ée]t[ée]|ferme|long[èe]re)s?\b",
    re.I,
)
_WHOLE_AREA_AFTER_RE = re.compile(
    r"^(?!\s*\(?\s*(?:hors|non|surface\s+non)\b)[^.;,\n0-9]{0,20}\b(?:carrez|habitables?|au\s+total)\b", re.I
)
# Preuve qu'une valeur mesure le bien : seule sur sa ligne, ou annoncée par « surface » ou par le nom du bien.
_ALONE_ON_ITS_LINE_RE = re.compile(r"(?:^|[\n;]|\.\s)[\s•–-]*(?:environ\s+)?$", re.I)
_PROPERTY_AREA_LABEL_RE = re.compile(rf"(?:{_PROPERTY_LABEL}|\b{_AREA_WORD}{_OTHER_AREA})[^,]{{0,40}}$", re.I)
_PROPERTY_AREA_LEAD_RE = re.compile(
    rf"(?:{_PROPERTY_LABEL}|\b{_AREA_WORD}{_OTHER_AREA}|\b(?:appartement|maison|villa|immeuble|b[âa]timent|logement|pavillon"
    r"|studio|local(?!\s+(?:technique|commun|poubelles?|v[ée]los?|[àa]\s)))\b)[^,]{0,40}$",
    re.I,
)


def value_measures_annex_of_property(text: str, start: int, end: int, value: Decimal | None) -> bool | None:
    """« Appartement avec terrasse de 20 m² » : dans la phrase, un bien est nommé puis un terrain ou une annexe reçoit
    clairement la valeur. ``None`` sans bien nommé avant (« Garage de 15 m² ») : la valeur est celle de l'objet vendu."""
    gap = _gap_after_sold_property(text, start, end)
    return None if gap is None else value_clearly_measures_other_object(gap, value)


AREA_PATTERN = r"(?P<value>[0-9]{1,6}(?:\s[0-9]{3})*(?:[,.][0-9]{1,3})?)\s*m\s?(?:2|²)(?!\w)"
_AREA_VALUE_RE = re.compile(rf"(?<![\w,.]){AREA_PATTERN}", re.I)


def property_surface_after_large_annex(text: str, start: int, end: int, value: Decimal | None) -> str | None:
    """« Maison avec cour de 200 m². Surface de 95 m² » : « 95 » quand la valeur lue est ce 200."""
    if not value_exceeds_its_annex(text, start, end, value):
        return None
    areas = _AREA_VALUE_RE.finditer(text, end)
    return next((area["value"] for area in areas if value_is_labelled_as_property(text, *area.span())), None)


def value_exceeds_its_annex(text: str, start: int, end: int, value: Decimal | None) -> bool:
    """« Maison avec cour de 200 m² » : trop grand pour une cour, donc peut-être la maison, sauf si une surface du bien
    est annoncée ensuite (``value_is_labelled_as_property``)."""
    gap = _gap_after_sold_property(text, start, end)
    return gap is not None and _is_attached_to_an_annex(gap, value) and _exceeds_its_annex(gap, value)


def _gap_after_sold_property(text: str, start: int, end: int) -> str | None:
    """Texte entre le bien vendu et la valeur, dans la phrase ; vide si la valeur est dite du bien, ou d'un autre lot."""
    lead = SENTENCE_END_RE.split(text[max(0, start - 120) : start])[-1]
    nouns = list(_SOLD_PROPERTY_RE.finditer(lead))
    if not nouns:
        return None
    gap = lead[nouns[-1].end() :]
    return "" if _WHOLE_AREA_AFTER_RE.match(text[end : end + 40]) or re.search(r"\blots?\b", gap, re.I) else gap


def value_is_labelled_as_property(text: str, start: int, end: int) -> bool:
    """« Surface de 95 m² », « 95 m² habitables » : la surface du bien, écrite comme telle ; ni celle d'une pièce, ni
    « cave d'une surface de 12 m² »."""
    if _says_whole_area(text, end):
        return True
    lead = _lead_since_last_area(text, start)
    other = _ANNEX_NOUN_RE.search(lead) or _LAND_OBJECT_RE.search(lead) or room_measurement_before(lead, len(lead), "")
    return bool(_PROPERTY_AREA_LABEL_RE.search(lead)) and not other


def _says_whole_area(text: str, end: int) -> bool:
    after = _WHOLE_AREA_AFTER_RE.match(text[end : end + 40])
    return bool(after) and "total" not in after.group().lower()


def _lead_since_last_area(text: str, start: int) -> str:
    return re.split(r"[;\n]|\.(?=\s)|m\s?(?:2|²)", text[max(0, start - 120) : start], flags=re.I)[-1]


def value_is_announced_as_property(text: str, start: int, end: int) -> bool:
    """« surface habitable 60 m² », « 89 m² » seul sur sa ligne ; ni « cuisine de 10 m² », ni « Titre : 48 256 m² »."""
    before = text[max(0, start - 120) : start]
    if _ALONE_ON_ITS_LINE_RE.search(before) or _says_whole_area(text, end):
        return True
    lead = _lead_since_last_area(text, start)
    return bool(_PROPERTY_AREA_LEAD_RE.search(lead)) and not room_measurement_before(lead, len(lead), "")


def measurement_gap_is_broken(gap: str) -> bool:
    """Vrai quand le texte entre le nom d'une pièce et la valeur montre qu'elle ne mesure pas cette pièce."""
    if len(gap) > MAX_MEASUREMENT_GAP_CHARS:
        return True
    return bool(_MEASUREMENT_GAP_BREAK_RE.search(gap))


def value_is_ground_area(text_after_value: str) -> bool:
    """« 77,56 m² surface au sol », « 158,82 m² de surface au sol totale », « (146 m² au sol) »."""
    return bool(_GROUND_AREA_AFTER_RE.match(text_after_value[:40]))


def label_gap_is_broken(gap: str) -> bool:
    """Le libellé ne qualifie pas la valeur : « habitable totale, 158,82 » ou « habitable Bureau n°1 13,45 »."""
    # « habitable totale (Loi Carrez hors garage) : 98,06 m² » : une pièce exclue ne remplace pas le libellé.
    gap = _EXCLUDED_SPACE_RE.sub(" ", gap)
    return "," in gap or bool(_LABEL_GAP_ROOM_RE.search(gap))


_ROOM_NAME_RE = re.compile(
    r"\b(?:bureaux?|chambres?|s[ée]jour|salon|cuisine|entr[ée]e|wc|w\.c|toilettes?|salle\s+(?:d['’]eau|de\s+bains?|[àa]\s+manger)"
    r"|d[ée]gagement|couloir|palier|cellier|buanderie|dressing|garage|caves?|grenier|v[ée]randa|loggia|balcon"
    r"|terrasse|pi[eè]ce)\b",
    re.I,
)
_STRONG_SURFACE_LABEL_RE = re.compile(
    r"habitable|carrez|privative|totale?\b|r[ée]f[ée]rence|appartement|maison|villa|logement|immeuble", re.I
)


def room_measurement_before(text: str, label_start: int, matched: str) -> bool:
    """« PREMIERE CHAMBRE ANGLE NORD-EST Surface: 10,5m2 » : surface d'une pièce, pas du bien.

    Seul un libellé générique (« Surface : ») est concerné ; « surface habitable », « Carrez », « totale »
    qualifient le bien.
    """
    if _STRONG_SURFACE_LABEL_RE.search(matched):
        return False
    prefix = text[max(0, label_start - MAX_MEASUREMENT_GAP_CHARS) : label_start]
    rooms = list(_ROOM_NAME_RE.finditer(prefix))
    if not rooms:
        return False
    return not measurement_gap_is_broken(prefix[rooms[-1].end() :])


# Champ ou phrase d'avant : « … et cuisine\nSuperficie 83,80 m² » ne mesure pas la cuisine.
_NEW_FIELD_RE = re.compile(rf"[;,]|\.(?=\s)|m\s?(?:2|²)|(?<!une\s)(?<!la\s)\b{_AREA_WORD}|{_PROPERTY_LABEL}", re.I)
_DIRECT_LAND_RE = re.compile(r"\b(?:terrains?|parcelles?|jardins?)\s*:?\s*(?:de|d['’]environ)?\s*$", re.I)
_PART_AFTER_RE = re.compile(rf"\s*(?:de\s+|[(–-]\s*)(?:{_ROOM_NAME_RE.pattern}|{ANNEX_NOUN}|terrain\b|jardin\b)", re.I)


def value_measures_part_of_property(text: str, start: int, end: int, value: Decimal) -> bool:
    """« séjour de 20,30 m² », « cave : 8 m² », « terrain de 84,20 m² », « 20,30 m² de séjour »,
    « emprise au sol : 84 m² » : une pièce, une annexe
    ou le terrain, nommé juste avant ou juste après. Au-delà de sa taille plausible, une annexe ne porte pas la valeur."""
    if _PART_AFTER_RE.match(text[end : end + 40]) or value_is_ground_area(text[end : end + 40]):
        return True
    lead = _NEW_FIELD_RE.split(text[max(0, start - MAX_MEASUREMENT_GAP_CHARS) : start])[-1]
    if _DIRECT_LAND_RE.search(lead) or re.search(r"\bau\s+sol\b", lead, re.I):
        return True
    parts = [*_ROOM_NAME_RE.finditer(lead), *_ANNEX_NOUN_RE.finditer(lead)]
    if not parts:
        return False
    last = max(parts, key=lambda part: part.start())
    if _DWELLING_NOUN_RE.search(lead, last.end()):
        return False
    return not _ANNEX_NOUN_RE.fullmatch(last.group()) or value <= _largest_annex(last.group())


def passage_key(text: str, value_start: int, value: object) -> str:
    """Clé d'un passage répété : la valeur et les 40 caractères qui la précèdent, normalisés.

    La même phrase recopiée dans la description, le texte de la page et la description de la source
    donne la même clé ; deux pièces différentes de même surface n'ont pas le même libellé juste avant.
    """
    lead = text[max(0, value_start - 40) : value_start]
    lead = ascii_alnum_words(to_ascii(lead).lower())
    return f"{value}|{lead}"


def base_space_label(label: str) -> str:
    """« chambre 3 » -> « chambre » (le numéro d'occurrence ajouté par l'extracteur)."""
    return re.sub(r"\s+\d+$", "", label.strip().lower())
