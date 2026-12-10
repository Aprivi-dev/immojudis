"""Droits partiels vendus : nue-propriété, usufruit, quote-part indivise (audit du 07/12/2026, n° 57, N-D14).

Pourquoi : la valeur estimée s'appuie sur des ventes en pleine propriété. Une nue-propriété, un usufruit ou une
moitié indivise valent bien moins que le bien entier : l'écart avec la mise à prix se lirait comme une décote.
Le pipeline repère ces droits dans le texte de l'annonce et les pose dans ``raw_payload["property_rights"]`` :

    {"kinds": ["bare_ownership", "usufruct"],
     "evidence": [{"kind": "bare_ownership", "field": "title", "quote": "Nue-propriété d'un appartement"}, …]}

* ``kinds`` : ``bare_ownership`` (nue-propriété), ``usufruct`` (usufruit), ``undivided_share`` (quote-part ou droits
  indivis), toujours dans cet ordre. Une nue-propriété dont l'annonce nomme l'usufruitier porte les deux : seul le
  texte dit quelle part est vendue.
* ``evidence`` : pour chaque nature, le premier extrait qui la prouve, le champ lu et le texte (noms de personnes et
  adresses email retirés par ``src.personal_data``, comme les champs d'où il vient).
* pas de clé : aucune mention lue. Ce n'est PAS une pleine propriété vérifiée ; l'information reste inconnue.

Lus : le titre de la source, la description et la description de la source, qui décrivent le bien vendu ; jamais le
reste de la page (en-tête du cabinet, autres lots d'une page Licitor, clauses types), ni les pièces ou les faits lus
par un modèle. Mots entiers, accents, tirets et apostrophes typographiques indifférents. Ne comptent pas :

* la quote-part de copropriété : « quote-part indivise des parties communes », « les 125/1000èmes indivis de la
  propriété du sol », « quote-part des charges », toute fraction en millièmes ou tantièmes ;
* l'indivision seule : « vente sur licitation entre indivisaires » vend le bien entier ;
* une négation : « libre de tout usufruit », « sans usufruit », « n'est grevé d'aucun usufruit ».
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from src.models import AuctionSale
from src.null_text import clean_text
from src.personal_data import redact_email_addresses, redact_personal_text
from src.text_fact_scope import fold_aligned

FIELD = "property_rights"
BARE_OWNERSHIP = "bare_ownership"
USUFRUCT = "usufruct"
UNDIVIDED_SHARE = "undivided_share"

_NUMBER_WORD = r"(?:un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix)"
_FRACTION_WORD = (
    r"(?:moitie|tiers|quarts?|cinquiemes?|sixiemes?|septiemes?|huitiemes?|neuviemes?|dixiemes?|douziemes?|seiziemes?)"
)
# « 1/2 », « 1/3ème », « 50 % », « la moitié », « deux tiers ».
_FRACTION = rf"(?:\d+\s*/\s*\d+(?:\s*i?e(?:me)?s?\b)?|\d+(?:[.,]\d+)?\s*%|(?:{_NUMBER_WORD}[\s-]+)?{_FRACTION_WORD}\b)"

# Natures repérées, dans l'ordre de ``kinds``. Le texte est replié par ``fold_aligned`` (minuscules sans accents,
# tirets et apostrophes droits) : un indice du texte replié vaut dans l'original.
_KIND_PATTERNS = (
    # « nue-propriété », « nue propriété », « nues-propriétés », « nu-propriétaire » (« nu » seul exige le tiret :
    # « terrain nu propriété de la commune » n'en est pas une).
    (BARE_OWNERSHIP, re.compile(r"\b(?:nues?[\s-]+|nus?-)propriet(?:e|es|aire|aires)\b")),
    (USUFRUCT, re.compile(r"\busufruit(?:s|ier|iers|iere|ieres)?\b")),
    (
        UNDIVIDED_SHARE,
        re.compile(
            # « droits indivis », « droits et parts indivis », « droits immobiliers indivis »
            r"\bdroits?\s+(?:et\s+parts?\s+|immobiliers?\s+)?indivis\b"
            # « quote-part indivise », « quotes-parts indivises »
            r"|\bquotes?[\s-]+parts?\s+indivises?\b"
            # « la moitié indivise », « 1/2 indivis », « 50 % indivis », « deux tiers indivis »
            rf"|(?<![\w/]){_FRACTION}\s+indivise?s?\b"
            # « quote-part de 50 % », « quote-part d'un tiers »
            rf"|\bquotes?[\s-]+parts?\s+(?:de\s+|d')\s*{_FRACTION}"
        ),
    ),
)

# Ce que la quote-part ou l'indivis désigne, juste après la mention : une partie commune ou un accessoire partagé
# (copropriété, chemin d'accès), pas le bien vendu ; « droits indivis y attachés » : ceux d'un lot de copropriété.
_SHARED_OBJECT_AFTER = re.compile(
    r"^\s*,?\s*(?:(?:(?:de|du|des|sur|dans)\s+(?:la\s+|le\s+|les\s+|l'\s*)?|d'\s*)(?:[a-z]+\s+){0,2}?"
    r"(?:parties?\s+communes?|propriete\s+du\s+sol|sol|charges?|chemins?|passages?|allees?|cour\s+commune"
    r"|voies?\s+privees?|acces)\b"
    r"|y\s+(?:attache|rattache|afferent)\w*)"
)
# Tantièmes de copropriété : « 125/1000èmes », « 250 tantièmes », « dix-millièmes ».
_COOWNERSHIP_SHARE = re.compile(r"/\s*\d{3,}|\b(?:dix-)?milliemes?\b|\btantiemes?\b")
_NEGATION_BEFORE = re.compile(
    r"\b(?:sans|aucune?|ni|pas\s+(?:de\s+|d')|(?:libres?|exempte?s?|franche?s?|francs?|quittes?)\s+de\s+tout)"
    r"\s*(?:droits?\s+(?:de\s+|d')\s*)?(?:l'|la\s+|le\s+|les\s+)?$"
)
_SENTENCE_END = re.compile(r"[.;!?\n]")
_QUOTE_RADIUS = 80


def detect_partial_rights(texts: Iterable[tuple[str, object]]) -> dict | None:
    """Droits partiels mentionnés dans ``texts`` (couples champ, texte), ou ``None`` si rien n'est lu."""
    evidence: dict[str, dict[str, str]] = {}
    for field, value in texts:
        text = clean_text(value)
        if not text:
            continue
        folded = fold_aligned(text)
        for kind, pattern in _KIND_PATTERNS:
            if kind in evidence:
                continue
            match = next((found for found in pattern.finditer(folded) if _states_the_right(folded, found, kind)), None)
            if match is not None:
                evidence[kind] = {"kind": kind, "field": field, "quote": _quote(text, match)}
    if not evidence:
        return None
    kinds = [kind for kind, _ in _KIND_PATTERNS if kind in evidence]
    return {"kinds": kinds, "evidence": [evidence[kind] for kind in kinds]}


def record_property_rights(sale: AuctionSale) -> None:
    """Pose ``raw_payload["property_rights"]`` d'après le texte actuel de l'annonce, ou retire une lecture périmée."""
    payload = sale.raw_payload
    if not isinstance(payload, dict):
        return
    rights = detect_partial_rights(
        (
            # Le titre de la source : ``sale.title`` devient un titre d'affichage (« Appartement 45 m² »,
            # src.asset_normalization), la source garde le sien dans ``raw_payload``.
            ("title", payload.get("title") or sale.title),
            ("description", sale.description),
            ("source_description", payload.get("source_description")),
        )
    )
    if rights is None:
        payload.pop(FIELD, None)
    else:
        payload[FIELD] = rights


def _states_the_right(folded: str, match: re.Match[str], kind: str) -> bool:
    start = max(match.start() - 60, 0)
    before = folded[start : match.start()]
    before = _SENTENCE_END.split(before)[-1]
    if _NEGATION_BEFORE.search(before):
        return False
    if kind != UNDIVIDED_SHARE:
        return True
    after = _SENTENCE_END.split(folded[match.end() : match.end() + 60])[0]
    if _SHARED_OBJECT_AFTER.match(after):
        return False
    return not _COOWNERSHIP_SHARE.search(match.group(0) + after[:40])


def _quote(text: str, match: re.Match[str]) -> str:
    start = max(match.start() - _QUOTE_RADIUS, 0)
    end = min(match.end() + _QUOTE_RADIUS, len(text))
    excerpt = " ".join(text[start:end].split())
    return redact_email_addresses(redact_personal_text(excerpt)) or ""
