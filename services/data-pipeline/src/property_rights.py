"""Droits partiels vendus : nue-propriété, usufruit, quote-part indivise (audit du 07/12/2026, n° 57, N-D14).

Pourquoi : la valeur estimée s'appuie sur des ventes en pleine propriété. Une nue-propriété, un usufruit ou une
moitié indivise valent bien moins que le bien entier : l'écart avec la mise à prix se lirait comme une décote.
Le pipeline repère ces droits dans le texte de l'annonce et les pose dans ``raw_payload["property_rights"]`` :

    {"kinds": ["bare_ownership", "usufruct"],
     "evidence": [{"kind": "bare_ownership", "field": "title", "quote": "Nue-propriété d'un appartement"}, …]}

* ``kinds`` : ``bare_ownership`` (nue-propriété), ``usufruct`` (usufruit), ``undivided_share`` (quote-part ou droits
  indivis), toujours dans cet ordre. Une nue-propriété dont l'annonce nomme l'usufruitier porte les deux : seul le
  texte dit quelle part est vendue.
* ``evidence`` : pour chaque nature, le premier extrait qui la prouve, le champ lu et le texte. Les noms de personnes
  et adresses email sont retirés du texte entier (``src.personal_data``) AVANT la lecture et la découpe : un extrait
  qui commencerait après « Monsieur » garderait sinon le nom, que le filtre ne reconnaît plus sans sa civilité.
* pas de clé : aucune mention lue. Ce n'est PAS une pleine propriété vérifiée ; l'information reste inconnue.

Lus : le titre de la source, la description et la description de la source, qui décrivent le bien vendu ; jamais le
reste de la page (en-tête du cabinet, autres lots d'une page Licitor, clauses types), ni les pièces ou les faits lus
par un modèle. Mots entiers, accents, tirets, traits d'union conditionnels et apostrophes typographiques
indifférents. Ne comptent pas :

* la quote-part de copropriété : « quote-part indivise des parties communes », « quote-part indivise afférente au
  lot » (sans fraction dite : « les 1/2 indivis afférents au lot 3 » sont une part), « droits indivis dépendant de la
  copropriété », « les 125/1000èmes indivis de la propriété du sol », « quote-part des charges », une quote-part en
  millièmes ou tantièmes (la fraction de la mention elle-même : « la moitié indivise du lot 7 et les 85/1000èmes des
  parties communes » reste une moitié indivise) ;
* l'indivision seule : « vente sur licitation entre indivisaires » vend le bien entier ; sur une licitation, des
  « droits indivis » sans fraction rattachée à la mention (« pour le tout », une date, une parcelle « AB 12/13 »)
  ne disent pas qu'une part seulement est vendue ;
* une négation ou un droit éteint : « libre de tout usufruit », « non grevé d'usufruit », « pas vendu en
  nue-propriété », « usufruit éteint » (et les mentions qui suivent dans la phrase), « l'usufruitier est décédé »,
  « Usufruit : néant », « réunion de l'usufruit à la nue-propriété ».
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
    r"(?:moitie|demie?|tiers|quarts?|cinquiemes?|sixiemes?|septiemes?|huitiemes?|neuviemes?|dixiemes?|douziemes?"
    r"|seiziemes?)"
)
# « 1/2 », « 1/3ème », « 50 % », « la moitié », « une demie », « deux tiers ».
_FRACTION = rf"(?:\d+\s*/\s*\d+(?:\s*i?e(?:me)?s?\b)?|\d+(?:[.,]\d+)?\s*%|(?:{_NUMBER_WORD}[\s-]+)?{_FRACTION_WORD}\b)"

# Natures repérées, dans l'ordre de ``kinds``. Le texte est replié par ``fold_aligned`` (minuscules sans accents,
# tirets et apostrophes droits) : un indice du texte replié vaut dans l'original.
_KIND_PATTERNS = (
    # « nue-propriété », « nue propriété », « nues-propriétés », « nu-propriétaire » (« nu » seul exige le tiret :
    # « terrain nu propriété de la commune » n'en est pas une) ; « nue\u00adpropriété » perd son trait d'union
    # conditionnel avant la lecture.
    (BARE_OWNERSHIP, re.compile(r"\b(?:nues?[\s-]*|nus?-)propriet(?:e|es|aire|aires)\b")),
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
    r"^\s*,?\s*(?:(?:dependant\s+)?(?:(?:de|du|des|sur|dans)\s+(?:la\s+|le\s+|les\s+|l'\s*)?|d'\s*)"
    r"(?:[a-z]+\s+){0,2}?"
    r"(?:parties?\s+communes?|propriete\s+du\s+sol|sol|charges?|chemins?|passages?|allees?|cour\s+commune"
    r"|voies?\s+privees?|acces|copropriete)\b"
    r"|y\s+(?:attache|rattache|afferent|correspondant)\w*)"
)
# « afférente au lot », « attachée aux parties communes », « correspondante » en fin de phrase : la quote-part d'un lot
# de copropriété, quand la mention ne dit pas de fraction. Suivi d'autre chose (« correspondant à la moitié d'une
# maison », « afférents à la succession »), l'adjectif ne dit rien de ce qui est vendu.
_LOT_SHARE_AFTER = re.compile(
    r"^\s*,?\s*(?:attache|rattache|afferent|correspondant)\w*\s*(?:$|,|(?:a|au|aux|de|du|des|dans)\s+"
    r"(?:ce\s+|cet\s+|chaque\s+|la\s+|les\s+|l'\s*)?(?:lots?|parties?\s+communes?|copropriete)\b)"
)
# Tantièmes de copropriété : « 125/1000èmes », « 47/10 000èmes », « 250 tantièmes », « dix-millièmes ». Des centièmes
# (« 50/100èmes indivis d'une maison ») sont une part du bien.
_COOWNERSHIP_SHARE = re.compile(r"/\s*\d{1,3}(?:[\s.]?\d{3})+|\b(?:dix-)?milliemes?\b|\btantiemes?\b")
# La fraction rattachée à la mention, juste après elle : « droits indivis (1/2) », « droits indivis, soit la moitié »,
# « à concurrence de la moitié », « pour moitié », « quote-part indivise de 250/10000èmes ».
_ATTACHED_FRACTION = re.compile(
    r"^\s*(?:\(\s*|,?\s*soit\s+|(?:(?:a\s+concurrence|pour)\s+)?(?:de\s+|d'\s*)?|:\s*)?(?:la\s+|les\s+|l'\s*)?"
    rf"(?:{_FRACTION}|\d[\d\s./]*[a-z]*)"
)
# … ou juste avant elle : « la moitié des droits indivis ».
_FRACTION_BEFORE = re.compile(rf"(?<![\w/]){_FRACTION}\s+(?:des|de\s+(?:ses|leurs|ces))\s+$")
_EXPLICIT_FRACTION = re.compile(rf"(?<![\w/]){_FRACTION}")
_LICITATION = re.compile(r"\blicitations?\b")
_NEGATION_BEFORE = re.compile(
    r"\b(?:sans|aucune?|ni|pas\s+(?:de\s+|d'|(?:vendue?s?\s+)?en\s+)|non\s+grevee?s?\s+(?:de\s+|d')"
    # « libre de tout usufruit », « libre de toute occupation et de tout usufruit »
    r"|(?:libres?|exempte?s?|franche?s?|francs?|quittes?)\s+de\s+toute?(?:(?:\s+[a-z']+){1,4}?\s+et\s+de\s+toute?)?"
    # « réunion de l'usufruit à la nue-propriété » : l'usufruit s'éteint, la pleine propriété se reforme.
    r"|reunion\s+de\s+(?:l'\s*usufruit\s+a\s+)?)"
    r"\s*(?:droits?\s+(?:de\s+|d')\s*)?(?:l'|la\s+|le\s+|les\s+|une?\s+)?$"
)
# Juste après la mention : un droit éteint ou déclaré inexistant (« usufruit éteint », « l'usufruitier est décédé »,
# « Usufruit : néant »). « : aucun » ne vaut que s'il clôt la rubrique : « nue-propriété : aucune visite possible »
# dit bien une nue-propriété. Une mention éteinte invalide les suivantes de la même phrase (« l'usufruit est éteint par
# le décès de l'usufruitière »).
_ENDED_AFTER = re.compile(
    r"^\s*(?:(?:(?:est|sont|etant|a\s+ete|ayant\s+ete)\s+)?(?:eteinte?s?|decedee?s?)\b"
    r"|:\s*(?:neant|aucune?|sans\s+objet)\s*(?:[,)]|$))"
)
_SENTENCE_END = re.compile(r"[.;!?\n]")
_QUOTE_RADIUS = 80


def detect_partial_rights(texts: Iterable[tuple[str, object]]) -> dict | None:
    """Droits partiels mentionnés dans ``texts`` (couples champ, texte), ou ``None`` si rien n'est lu."""
    readable = [(field, text, fold_aligned(text)) for field, value in texts if (text := _redacted(value))]
    licitation = any(_LICITATION.search(folded) for _, _, folded in readable)
    evidence: dict[str, dict[str, str]] = {}
    for field, text, folded in readable:
        ended = _ended_spans(folded)
        for kind, pattern in _KIND_PATTERNS:
            if kind in evidence:
                continue
            match = next(
                (
                    found
                    for found in pattern.finditer(folded)
                    if not any(start <= found.start() < end for start, end in ended)
                    and _states_the_right(folded, found, kind, licitation)
                ),
                None,
            )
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


def _redacted(value: object) -> str:
    """Le texte lu, sans trait d'union conditionnel (« nue\u00adpropriété »), noms ni adresses email."""
    text = clean_text(value)
    if not text:
        return ""
    return redact_email_addresses(redact_personal_text(text.replace("\u00ad", ""))) or ""


def _after(folded: str, match: re.Match[str]) -> str:
    return _SENTENCE_END.split(folded[match.end() : match.end() + 60])[0]


def _ended_spans(folded: str) -> list[tuple[int, int]]:
    """De chaque mention éteinte (``_ENDED_AFTER``) à la fin de sa phrase : rien n'y prouve un droit vendu."""
    spans: list[tuple[int, int]] = []
    for _, pattern in _KIND_PATTERNS:
        for found in pattern.finditer(folded):
            if _ENDED_AFTER.match(_after(folded, found)):
                sentence_end = _SENTENCE_END.search(folded, found.end())
                spans.append((found.start(), sentence_end.start() if sentence_end else len(folded)))
    return spans


def _states_the_right(folded: str, match: re.Match[str], kind: str, licitation: bool) -> bool:
    start = max(match.start() - 60, 0)
    before = _SENTENCE_END.split(folded[start : match.start()])[-1]
    after = _after(folded, match)
    if _NEGATION_BEFORE.search(before):
        return False
    if kind != UNDIVIDED_SHARE:
        return True
    if _SHARED_OBJECT_AFTER.match(after):
        return False
    # La mention et la fraction qui lui est rattachée (avant ou après), jamais une fraction de passage (date,
    # référence cadastrale, « 10 % du prix », « demi-niveau »).
    preceding, attached = _FRACTION_BEFORE.search(before), _ATTACHED_FRACTION.match(after)
    stated = " ".join(found.group(0) for found in (preceding, match, attached) if found is not None)
    if _COOWNERSHIP_SHARE.search(stated):
        return False
    if _EXPLICIT_FRACTION.search(stated):
        return True
    # Sans fraction : la quote-part d'un lot de copropriété, ou une licitation, qui vend le bien indivis en général en
    # entier, ne disent pas qu'une part seulement est vendue.
    return not (licitation or _LOT_SHARE_AFTER.match(after))


def _quote(text: str, match: re.Match[str]) -> str:
    start = max(match.start() - _QUOTE_RADIUS, 0)
    end = min(match.end() + _QUOTE_RADIUS, len(text))
    return " ".join(text[start:end].split())
