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
indifférents.

Une vente lue par plusieurs sources garde un seul titre et une seule description : la dernière page de chacune
(``src.source_readings``) est lue aussi. La mention dure donc tant qu'une source la donne, et part avec elle.

Une quote-part compte, sauf quand elle porte sur une annexe d'un bien vendu en entier (``_is_an_annex_share``) : la
liste des annexes est fermée (``_ANNEX`` : cour, puits, garage, cave, voirie…), tout autre nom garde la mention. Le
bien vendu en entier se connaît par le type de la vente (un logement) ou, à défaut, par un bâtiment nommé comme bien
vendu (« un appartement et la moitié indivise d'une cave ») et non comme lieu (« un box au sous-sol du bâtiment A ») :
un type « immeuble » ou « commercial » peut lui aussi venir du lieu.
Sur une vente de parking, le garage ou le box est le bien vendu : la mention reste. Quand l'annonce compte plusieurs
lots, chacun se lit seul. Dans le doute, la mention reste : mieux vaut pas d'estimation qu'une valeur en pleine
propriété d'une part.

Ne comptent pas non plus :

* la quote-part de copropriété : « quote-part indivise des parties communes », « quote-part indivise afférente au
  lot » (sans fraction dite : « les 1/2 indivis afférents au lot 3 » sont une part), « droits indivis dépendant de la
  copropriété », « les 125/1000èmes indivis de la propriété du sol », « quote-part des charges », une quote-part en
  millièmes ou tantièmes (la fraction de la mention elle-même : « la moitié indivise du lot 7 et les 85/1000èmes des
  parties communes » reste une moitié indivise) ;
* l'indivision seule : « vente sur licitation entre indivisaires » vend le bien entier ; sur une licitation, des
  « droits indivis » sans fraction rattachée à la mention (« pour le tout », une date, une parcelle « AB 12/13 »)
  ne disent pas qu'une part seulement est vendue ; « chacun pour moitié indivise » dit la part de chaque
  propriétaire, pas ce qui est vendu, comme « propriétaires pour 1/2 indivis » sur une licitation ;
* une négation ou un droit éteint : « libre de tout usufruit », « non grevé d'usufruit », « pas vendu en
  nue-propriété », « usufruit éteint » (et les mentions qui suivent dans la phrase), « l'usufruitier est décédé »,
  « Usufruit : néant », « extinction de l'usufruit », « réunion de l'usufruit et de la nue-propriété » ;
* les titulaires des deux droits qui vendent ensemble : « les nus-propriétaires et l'usufruitier vendent la pleine
  propriété », ou des « nus-propriétaires » quand l'usufruit du même lot est dit éteint dans la même phrase ou à côté.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from fractions import Fraction

from src.enrichment.extract_structured import extract_source_description
from src.models import AuctionSale
from src.null_text import clean_text
from src.personal_data import redact_email_addresses, redact_personal_text
from src.source_readings import pages_of_sources
from src.text_fact_scope import fold_aligned

FIELD = "property_rights"
BARE_OWNERSHIP = "bare_ownership"
USUFRUCT = "usufruct"
UNDIVIDED_SHARE = "undivided_share"

_NUMBERS = ("un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix")
_NUMBER_WORD = rf"(?:une|{'|'.join(_NUMBERS)})"
_FRACTION_WORD = (
    r"(?:moitie|demie?|tiers|quarts?|cinquiemes?|sixiemes?|septiemes?|huitiemes?|neuviemes?|dixiemes?|douziemes?"
    r"|seiziemes?)"
)
# Par leurs quatre premières lettres.
_DENOMINATORS = {
    "moit": 2, "demi": 2, "tier": 3, "quar": 4, "cinq": 5, "sixi": 6, "sept": 7, "huit": 8, "neuv": 9, "dixi": 10,
    "douz": 12, "seiz": 16,
}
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
            # et « 1/2 en indivision », « la moitié (1/2) indivise », « la moitié en pleine propriété »
            rf"|(?<![\w/]){_FRACTION}(?:\s*\(\s*{_FRACTION}\s*\))?"
            r"\s+(?:indivise?s?|en\s+indivision|(?P<full>en\s+(?:toute\s+)?pleine\s+propriete))\b"
            # « quote-part de 50 % », « quote-part d'un tiers »
            rf"|\bquotes?[\s-]+parts?\s+(?:de\s+|d')\s*{_FRACTION}"
        ),
    ),
)

# Ce que la quote-part ou l'indivis désigne, juste après la mention, quand c'est toujours un accessoire de copropriété ;
# « droits indivis y attachés » : ceux d'un lot de copropriété.
_SHARED_OBJECT_AFTER = re.compile(
    r"^\s*,?\s*(?:(?:dependant\s+)?(?:(?:de|du|des|sur|dans)\s+(?:la\s+|le\s+|les\s+|l'\s*)?|d'\s*)"
    r"(?:[a-z]+\s+){0,2}?(?:parties?\s+communes?|propriete\s+du\s+sol|sol|charges?|copropriete)\b"
    r"|y\s+(?:attache|rattache|afferent|correspondant)\w*)"
)
# Les annexes d'un bien vendu : liste FERMÉE. Tout autre nom (« bastide », « volume n° 3 », « un particulier » qui
# masque un nom) peut être le bien vendu. « garage automobile » est un commerce, « les murs d'une boutique » un bien.
_WAY = r"(?:chemins?|passages?|allees?|voies?\s+privees?|acces|cours?\s+communes?)\b"  # jamais le bien vendu
_ANNEX = (
    rf"(?:{_WAY}|(?:voiries?|voies?|impasses?|cours?|courettes?|puits|parkings?|box(?:es)?"
    r"|caves?(?!\s+(?:viticoles?|vinicoles?|cooperatives?)\b)"
    r"|celliers?|jardins?|piscines?|equipements?|garages?(?!\s+(?:auto|automobiles?|mecaniques?)\b)"
    r"|(?:places?|emplacements?|aires?)\s+(?:de\s+|du\s+)?(?:parking|stationnement|garage|jeux)"
    r"|espaces?\s+verts?|mur|murs\s+(?:mitoyens?|separatifs?|de\s+(?:cloture|soutenement|separation))"
    r"|loca(?:l|ux)\s+(?:a\s+(?:velos?|poubelles?)|poubelles?|velos?|techniques?|communs?))\b)"
)
_DETERMINER = rf"(?:(?:la|le|les|une?|ledit|ladite|cet?t?e?|ses|leurs?|{_NUMBER_WORD}|\d+)\s+|l'\s*)?"
_ADJECTIVE = r"(?:(?:petite?|grande?|vaste|ancien|ancienne|meme)s?\s+)?"
_OF = r"(?:(?:de|du|des)\s+|d'\s*)"
_LAND = r"(?:terrain|parcelle|terre|bois|vigne|pre|verger)s?\b"
# Ce que la part désigne, juste après la mention : une annexe, ou une parcelle qui en tient lieu (« une parcelle à usage
# de passage », « un terrain en nature de cour »).
_ON = rf"^\s*(?:portant\s+)?(?:{_OF}|(?:sur|dans)\s+){_DETERMINER}{_ADJECTIVE}"
_ON_AN_ANNEX = re.compile(
    rf"{_ON}(?:(?P<way>{_WAY})|{_ANNEX}"
    rf"|{_LAND}[^,;]{{0,40}}?\b(?:a\s+usage|en\s+nature|servant|formant)\s+{_OF}{_DETERMINER}{_ADJECTIVE}{_ANNEX})"
)
_ON_LAND = re.compile(rf"{_ON}{_LAND}")
# « d'une cour et d'un mazet » : la part porte aussi sur autre chose qu'une annexe (les mesures n'en sont pas une).
_ALSO_ON_SOMETHING_ELSE = re.compile(
    rf"(?:,|\bet|\bainsi\s+que)\s*(?>{_OF}{_DETERMINER}{_ADJECTIVE})"
    rf"(?!{_ANNEX}|(?:contenance|superficie|surface\s+(?:de|d')|longueur|largeur|profondeur|valeur)\b)[a-z]"
)
# Le bien principal d'une vente, quand son type ne le dit pas : un bâtiment ou un logement.
_BUILDING = (
    r"(?:(?:maison|maisonnette|villa|pavillon|appartement|studio|duplex|triplex|loft|immeuble|batiment|batisse|chalet"
    r"|ferme|fermette|longere|corps\s+de\s+ferme|grange|hangar|entrepot|usine|atelier|bureau|boutique|commerce|magasin"
    r"|hotel|chateau|manoir|demeure|logement|habitation|moulin|gite)[sx]?"
    r"|loca(?:l|ux)(?!\s+(?:a\s+(?:velos?|poubelles?)|poubelles?|velos?|techniques?|communs?)))\b"
)
# « un garage surmonté d'un appartement », « une cour avec maison » : l'annexe porte peut-être le bien vendu.
_CARRIES_A_BUILDING = re.compile(
    rf"\b(?:avec|comprenant|supportant|surmonte\w*|edifie\w*|construite?s?|(?:amenage|transforme)e?s?\s+en)\b"
    rf"[^,;]{{0,30}}?\b{_BUILDING}"
)
# Un bâtiment nommé comme bien vendu : en tête de phrase (« Maison de village », « Vente aux enchères publiques d'une
# maison »), ou auquel la part s'ajoute. « L'immeuble est en bon état », « Immeuble en copropriété » décrivent un lieu.
_SOLD_BUILDING = re.compile(
    r"^\W*(?:(?:vente|adjudication|licitation)\s+(?:(?:aux?|encheres?|publiques?|judiciaires?|immobilieres?|sur|en"
    r"|licitation|saisie|forcee|amiable|volontaire)\s+)*(?:de\s+(?:la\s+|l'\s*)|du\s+|d'\s*|:\s*))?"
    rf"(?:une?\s+|{_NUMBER_WORD}\s+)?{_ADJECTIVE}{_BUILDING}"
    r"(?!\s+(?:voisine?|est|en\s+(?:copropriete|(?:\w+\s+)?etat))\b)"
)
_ADDED_TO_A_BUILDING = re.compile(rf"\b{_BUILDING}[^,;]*\b(?:et|avec|ainsi\s+que)\s+{_DETERMINER}$")
_PLACE_BEFORE = re.compile(rf"\b(?:dans|sous|sein|etage|sous-sol|rez-de-chaussee|{_ANNEX})\b[^,;]*$")
_FOLLOWED_BY_A_BUILDING = re.compile(rf"\bet\s+une?\s+{_ADJECTIVE}{_BUILDING}")
# « Lot 1 : », « Premier lot : » ; « en deux lots ».
_LOT_NUMBER = r"\blot\s*(?:n\s*[°o]?\s*)?(\d+)\b"
_LOT_HEADING = re.compile(
    rf"(?:{_LOT_NUMBER}|\b(?:premier|1er|second|(?:{_NUMBER_WORD}|\d+)i?e(?:me)?|\w+ieme)\s+lot)\s*(?::|-\s)"
)
_SOLD_IN_LOTS = re.compile(rf"\ben\s+(?:{_NUMBER_WORD}|plusieurs|\d+)\s+lots\b")
# « chacun pour moitié indivise », « pour moitié en pleine propriété chacun », et sur une licitation « propriétaires
# pour 1/2 indivis » : la part de chacun. « vente pour moitié indivise d'une maison » dit ce qui est vendu.
# « lots vendus chacun pour moitié » parle des lots.
_EACH_OWNER_BEFORE = re.compile(
    r"^(?!.*\blots?\b).*\bchacune?\s+(?:proprietaires?\s+)?(?:(?:pour|de|a\s+(?:hauteur|concurrence)\s+de)\s+)?"
    r"(?:la\s+|une?\s+)?$"
)
_EACH_OWNER_AFTER = re.compile(r"^\s*,?\s*chacune?\b")
_OWNER_BEFORE = re.compile(
    r"\b(?:(?:co)?(?:proprietaires?|indivisaires?)|heritiers?|appartenant|appartient|detenue?s?)\b"
    r"(?:(?!\b(?:vente|vend(?:ent|ue?s?)?|cession|cede(?:nt|e?s?)?)\b).)*"
    r"\b(?:pour|a\s+(?:hauteur|concurrence)\s+de)\s+(?:la\s+|une?\s+)?$"
)
# « M. X (1/2 en pleine propriété) et Mme Y (1/2 en pleine propriété) » : des propriétaires qui se suivent, chacun avec
# sa part et rien d'autre. Une part que la phrase vend, attribue à un lot ou décrit autrement n'entre pas dans cette suite.
_FULL_SHARE = rf"{_FRACTION}(?:\s*\(\s*{_FRACTION}\s*\))?\s+en\s+(?:toute\s+)?pleine\s+propriete\b"
_OWNER_WITH_SHARE = (
    r"(?:une?\s+particuliers?|(?:m|mr|mme|mlle)\b\.?|monsieur|madame|mademoiselle)(?:\s+(?!(?:pour|a)\b)[a-z'-]+){0,3}"
    r"\s*(?:\(|:|,|,?\s*(?:pour|a\s+(?:hauteur|concurrence)\s+de))\s*(?:la\s+|une?\s+)?"
    rf"{_FULL_SHARE}\s*\)?"
)
_OWNERS_AND_SHARES = re.compile(
    rf"\b{_OWNER_WITH_SHARE}(?:\s*(?:,\s*et|,|et)\s+{_OWNER_WITH_SHARE})+"
    r"(?!\s*,?\s*(?:(?:de|du|des|sur|dans|conserv\w*|gard\w*|rest\w*)\b|d'))"
)
# « les droits de M. X (1/2 …), Mme Y (1/2 …) » : la part de qui est vendue reste incertaine.
_RIGHTS_BEFORE = re.compile(r"\b(?:droits?|parts?|quotes?-parts?)\b")
# « cadastré AB 12/13 en pleine propriété » : une parcelle.
_PARCEL_BEFORE = re.compile(
    r"\b(?:cadastre\w*|sections?|parcelles?)\s+(?:section\s+)?(?:[a-z]{1,2}\s+)?(?:n\s*[°o]?\s*)?$"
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
# « droits indivis d'un particulier, soit la moitié », « à concurrence de la moitié », « pour moitié », « quote-part
# indivise de 250/10000èmes ».
_ATTACHED_FRACTION = re.compile(
    rf"^\s*(?:\(\s*|(?:{_OF}[^,;]{{1,40}})?,?\s*soit\s+"
    rf"|(?:(?:a\s+concurrence|pour)\s+)?(?:de\s+|d'\s*)?|:\s*)?(?:la\s+|les\s+|l'\s*)?"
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
    # « réunion de l'usufruit à (et de) la nue-propriété » : l'usufruit s'éteint, la pleine propriété se reforme.
    r"|reunion\s+de\s+(?:l'\s*usufruit\s+(?:a|et\s+de|avec)\s+|la\s+nue[\s-]*propriete\s+(?:a|et\s+de|avec)\s+)?"
    # « extinction de l'usufruit », « renonciation à l'usufruit », « suite au décès de l'usufruitier »
    r"|extinction\s+de\s+|renonciation\s+a\s+|(?:suite\s+au|depuis\s+le|apres\s+le)\s+deces\s+de\s+)"
    r"\s*(?:droits?\s+(?:de\s+|d')\s*)?(?:l'|la\s+|le\s+|les\s+|une?\s+)?$"
)
# Juste après la mention : un droit éteint ou déclaré inexistant (« usufruit éteint », « l'usufruitier est décédé »,
# « Usufruit : néant »). « : aucun » ne vaut que s'il clôt la rubrique : « nue-propriété : aucune visite possible »
# dit bien une nue-propriété. Une mention éteinte invalide les suivantes de la même phrase (« l'usufruit est éteint par
# le décès de l'usufruitière »).
_ENDED_AFTER = re.compile(
    r"^\s*(?:(?:(?:est|sont|etant|a\s+ete|ayant\s+ete)\s+)?(?:eteinte?s?|decedee?s?)\b"
    # « l'usufruit de la mère s'est éteint », « l'usufruit ayant pris fin » (« s'éteint au décès » : il dure encore)
    r"|(?:(?:de|du|d')\s*(?:(?!\b(?:dont|qui|ou)\b)[^,;]){1,40}?\s)?"
    r"(?:s'\s*(?:est|etait|etant)\s+(?:\w+\s+)?eteinte?s?|(?:a|ayant|avait)\s+pris\s+fin)\b"
    r"|:\s*(?:neant|aucune?|sans\s+objet)\s*(?:[,)]|$))"
)
_STILL_RUNS = re.compile(r"\b(?:subsist\w*|perdur\w*|se\s+poursui\w*)\b")
# Les titulaires des droits (« usufruitier », « nus-propriétaires »), avant « vendent (la maison en) pleine propriété ».
_HOLDER = re.compile(r"(?:aires?|iers?|ieres?)$")
_SELL_FULL_OWNERSHIP = re.compile(
    r"\b(?:vend(?:ent|eur|eurs|u|us|ue|ues)?|cedent|cede)\b(?P<between>[^,;]{0,60}?)\bpleine\s+propriete\b"
)
_SENTENCE_END = re.compile(r"(?<!\bm)\.|[;!?\n]")  # « M. X » ne finit pas une phrase
# Types de vente (``src.normalize``) qui disent le bien vendu. « building » et « commercial » se lisent dans tout
# libellé qui cite un immeuble, même comme lieu (« un garage dans un immeuble »).
_HOME_TYPES = frozenset({"apartment", "house"})
_QUOTE_RADIUS = 80


def detect_partial_rights(texts: Iterable[tuple[str, object]], *, property_type: str | None = None) -> dict | None:
    """Droits partiels mentionnés dans ``texts`` (couples champ, texte), ou ``None`` si rien n'est lu.

    ``property_type`` : le type de la vente (``src.normalize``), qui dit si une annexe peut être le bien vendu.
    """
    readable = [(field, text, fold_aligned(text)) for field, value in texts if (text := _redacted(value))]
    licitation = any(_LICITATION.search(folded) for _, _, folded in readable)
    building_sold = property_type in _HOME_TYPES or any(
        _names_a_sold_building(folded) for _, _, folded in readable
    )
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
                    and (
                        not _is_an_annex_share(folded, found, property_type, building_sold)
                        if kind == UNDIVIDED_SHARE
                        else not _names_a_seller_of_the_whole(folded, found, kind)
                    )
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
    # Le titre de la source : ``sale.title`` devient un titre d'affichage (« Appartement 45 m² »,
    # src.asset_normalization), la source garde le sien dans ``raw_payload``.
    texts = [("title", payload.get("title") or sale.title), ("description", sale.description)]
    if pages := pages_of_sources(sale):
        for page in pages:
            texts += [("title", page.title), ("description", page.description)]
            texts.append(("source_description", extract_source_description(page)))
    else:
        texts.append(("source_description", payload.get("source_description")))
    rights = detect_partial_rights(texts, property_type=sale.property_type)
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


def _ended_mentions(folded: str, pattern: re.Pattern[str]) -> list[tuple[re.Match[str], str | None]]:
    """Les mentions éteintes (``_ENDED_AFTER``), chacune avec le numéro du lot qu'elle nomme."""
    return [
        (found, _lot_named(ended.group(0)))
        for found in pattern.finditer(folded)
        if (ended := _ENDED_AFTER.match(_after(folded, found)))
    ]


def _lot_named(folded: str) -> str | None:
    lot = re.search(_LOT_NUMBER, folded)
    return lot.group(1) if lot else None


def _ended_spans(folded: str) -> list[tuple[int, int]]:
    """De chaque mention éteinte à la fin de sa phrase, ou au lot suivant : rien n'y prouve un droit vendu."""
    spans: list[tuple[int, int]] = []
    for _, pattern in _KIND_PATTERNS:
        for found, lot in _ended_mentions(folded, pattern):
            end = _sentence_end(folded, found.end())
            if lot is not None:
                numbers = re.compile(_LOT_NUMBER).finditer(folded, found.end(), end)
                other = next((number.start() for number in numbers if number[1] != lot), None)
                if other is not None:
                    end = max(found.end(), *(folded.rfind(cut, found.end(), other) for cut in (",", " et ")))
            # « l'usufruitier est décédé pour la moitié, l'usufruit du survivant subsiste »
            if _STILL_RUNS.search(folded, found.end(), end) and (comma := folded.find(",", found.end(), end)) != -1:
                end = comma
            spans.append((found.start(), end))
    return spans


def _sentence_end(folded: str, start: int) -> int:
    end = _SENTENCE_END.search(folded, start)
    return end.start() if end else len(folded)


def _states_the_right(folded: str, match: re.Match[str], kind: str, licitation: bool) -> bool:
    start = max(match.start() - 60, 0)
    before = _SENTENCE_END.split(folded[start : match.start()])[-1]
    after = _after(folded, match)
    if _NEGATION_BEFORE.search(before):
        return False
    if kind != UNDIVIDED_SHARE:
        return True
    if _SHARED_OBJECT_AFTER.match(after) or _EACH_OWNER_BEFORE.search(before) or _EACH_OWNER_AFTER.match(after):
        return False
    full_ownership = match.group("full") is not None
    if full_ownership and (_PARCEL_BEFORE.search(before) or _adds_up_to_the_whole(folded, match)):
        return False
    if (licitation or full_ownership) and _OWNER_BEFORE.search(before):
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


def _adds_up_to_the_whole(folded: str, match: re.Match[str]) -> bool:
    """Le tout (« 100 % »), ou la part de chacun des propriétaires (``_OWNERS_AND_SHARES``) d'un bien vendu entier."""
    if _share_value(match.group(0)) >= 1:
        return True
    window = max(match.start() - 400, 0)
    start = max((end.end() for end in _SENTENCE_END.finditer(folded, window, match.start())), default=window)
    sentence_end = min(_sentence_end(folded, match.end()), match.end() + 400)
    for owners in _OWNERS_AND_SHARES.finditer(folded, start, sentence_end):
        if owners.start() <= match.start() < owners.end() and not _RIGHTS_BEFORE.search(folded, start, owners.start()):
            shares = re.findall(_FULL_SHARE, owners.group(0))
            return sum(map(_share_value, shares)) >= 1
    return False


def _share_value(stated: str) -> Fraction:
    if percent := re.match(r"(\d+)(?:[.,]\d+)?\s*%", stated):
        return Fraction(int(percent[1]), 100)
    if figures := re.match(r"(\d+)\s*/\s*(\d+)", stated):
        return Fraction(int(figures[1]), int(figures[2]) or 1)
    count, _, word = re.match(rf"(?:({_NUMBER_WORD})([\s-]+))?({_FRACTION_WORD})", stated).groups()
    return Fraction(_NUMBERS.index(count) + 1 if count in _NUMBERS else 1, _DENOMINATORS[word[:4]])


def _is_an_annex_share(folded: str, match: re.Match[str], property_type: str | None, building_sold: bool) -> bool:
    """La part porte sur une annexe (``_ANNEX``), et le bien principal est vendu en entier."""
    after = folded[match.end() : _sentence_end(folded, match.end())]
    before = _SENTENCE_END.split(folded[max(match.start() - 300, 0) : match.start()])[-1]
    annex = _ON_AN_ANNEX.match(after)
    if property_type == "parking" and not (annex and annex["way"]):
        return False
    if annex is None:
        # « une maison et la moitié indivise d'un terrain » : la maison est vendue en entier, le terrain vient en plus.
        return bool(_ON_LAND.match(after) and _added_to_a_building(before))
    if _ALSO_ON_SOMETHING_ELSE.search(after, annex.end()) or _CARRIES_A_BUILDING.search(after, annex.end()):
        return False
    if annex["way"] or _added_to_a_building(before) or _FOLLOWED_BY_A_BUILDING.search(after):
        return True
    lot = _own_lot(folded, match)
    return building_sold if lot is None else _names_a_sold_building(lot)


def _added_to_a_building(before: str) -> bool:
    building = _ADDED_TO_A_BUILDING.search(before)
    return building is not None and not _PLACE_BEFORE.search(before[: building.start()])


def _own_lot(folded: str, match: re.Match[str]) -> str | None:
    """Le texte du lot où se lit la mention, ou ``None`` si l'annonce n'en compte pas plusieurs."""
    headings = [heading.end() for heading in _LOT_HEADING.finditer(folded)]
    if len(headings) > 1:
        start = max((end for end in headings if end <= match.start()), default=0)
        return folded[start : match.end()]
    if _SOLD_IN_LOTS.search(folded):
        return _SENTENCE_END.split(folded[: match.start()])[-1]
    return None


def _names_a_sold_building(folded: str) -> bool:
    """Un bâtiment nommé comme bien vendu, avant la première quote-part du texte : ce qui la suit la décrit."""
    share = dict(_KIND_PATTERNS)[UNDIVIDED_SHARE].search(folded)
    return any(_SOLD_BUILDING.match(part) for part in _SENTENCE_END.split(folded[: share.start()] if share else folded))


def _names_a_seller_of_the_whole(folded: str, match: re.Match[str], kind: str) -> bool:
    """« Les nus-propriétaires et l'usufruitier vendent la pleine propriété » : les vendeurs, pas le droit vendu."""
    if not _HOLDER.search(match.group(0)):
        return False
    if kind == BARE_OWNERSHIP and _usufruct_ended_nearby(folded, match):
        return True
    sold = _SELL_FULL_OWNERSHIP.search(folded[match.end() : _sentence_end(folded, match.end())])
    return sold is not None and not _EXPLICIT_FRACTION.search(sold["between"])


def _usufruct_ended_nearby(folded: str, holder: re.Match[str]) -> bool:
    """L'usufruit du même lot est dit éteint dans la phrase du nu-propriétaire, ou dans une phrase voisine."""
    holder_lot = _lot_named(_after(folded, holder))
    for ended, lot in _ended_mentions(folded, dict(_KIND_PATTERNS)[USUFRUCT]):
        first, last = sorted((ended, holder), key=lambda found: found.start())
        between = folded[first.end() : last.start()]
        same_lot = not _LOT_HEADING.search(between) and (holder_lot is None or lot is None or holder_lot == lot)
        if same_lot and len(re.findall(r"[.;!?\n](?=\s)", between)) <= 1:
            return True
    return False


def _quote(text: str, match: re.Match[str]) -> str:
    start = max(match.start() - _QUOTE_RADIUS, 0)
    end = min(match.end() + _QUOTE_RADIUS, len(text))
    return " ".join(text[start:end].split())
