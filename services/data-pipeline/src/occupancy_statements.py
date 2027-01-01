"""Une seule lecture des phrases d'occupation (libre / occupé / loué), pour les pages sources et les pièces.

Audit du 03/11/2026 : chaque source avait sa liste de mots-clés, lue sur tout le texte avec un ordre de
priorité. « tenant son audience » (Lorient) devenait « loué », « Habitation à Loyer Modéré » ou la clause type
« Si l'immeuble est loué, par la perception des loyers » d'un cahier des conditions de vente aussi, « occupés
par la partie saisie » restait « occupé », « Le locataire a quitté les lieux » restait « loué », « le bien semble
inoccupé » s'affichait libre, et une page « libre » dont le PV dit « occupé » s'affichait libre.

Ici, chaque phrase est lue isolément :

* une clause type (« Si l'immeuble est loué… », « lorsque le bien fait l'objet d'un bail… », information
  acquéreur-locataire, obligations du bailleur…) n'est pas une déclaration sur le bien ;
* une phrase ne compte que par une tournure explicite (« le bien est libre », « occupés par la partie saisie »,
  « 4 appartements F2 loués »…), jamais par un mot isolé (« locataire », « bail », « vide ») ;
* une tournure prudente (« semble inoccupé », « paraissant inoccupée », « a priori libre ») est gardée comme
  preuve mais n'est pas un statut certain ;
* une phrase qui dit deux choses (« libre » et « loué », « partiellement occupé ») est mixte.

Puis :func:`resolve_occupancy` réunit les phrases : statuts compatibles (« occupé » + « occupé par le
propriétaire ») -> le plus précis ; contradiction, mixte ou seulement prudent -> ``unknown`` avec les preuves.
La contrainte SQL n'a pas de valeur « mixte » : ``unknown`` (« À confirmer ») la porte, preuves à l'appui.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from datetime import date

from src.text_folding import to_ascii

VACANT = "vacant"
OCCUPIED = "occupied"
OWNER_OCCUPIED = "owner_occupied"
RENTED = "rented"
SQUATTED = "squatted"
UNKNOWN = "unknown"
MIXED = "mixed"
OCCUPIED_FAMILY = frozenset({OCCUPIED, OWNER_OCCUPIED, RENTED, SQUATTED})
CERTAIN_STATUSES = OCCUPIED_FAMILY | {VACANT}


def fold(value: object) -> str:
    """Texte sans accents, en minuscules, apostrophes droites, « le(s) propriétaire(s) » -> « le propriétaire »."""
    text = re.sub(r"[\u2010-\u2015\u2212]", "-", str(value or ""))
    text = to_ascii(re.sub(r"[’`´]", "'", text)).lower()
    text = re.sub(r"\((?:s|e|es|x)\)", "", text)
    return re.sub(r"\s+", " ", text).strip()


_OWNER = (
    r"(?:co-?)?(?:proprietaires?|indivisaires?|coindivisaires?|partie\s+saisie|parties\s+saisies|saisie?s?"
    r"|debiteurs?|debitrices?|emprunteurs?|personnes?\s+saisies?|vendeurs?)(?:\s+saisie?s?)?"
)
# Clauses types d'un cahier des conditions de vente, d'une notice ou d'un état des risques : elles parlent de
# tout bien, jamais de celui-ci.
_TEMPLATE = re.compile(
    r"\bsi\s+(?:l'|le\s+|la\s+|les\s+)?(?:immeubles?|biens?|lots?|ventes?|locaux|local|logements?)\b[^.]{0,80}"
    r"\b(?:libres?|loue\w*|occupe\w*|bail|location)\b|\bsi\s+les\s+lieux\s+sont\b"
    r"|\blorsque\s+(?:le|l'|les)\s*(?:biens?|immeubles?|logements?|locaux)\b[^.]{0,40}\b(?:bail|loue\w*|location)"
    r"|\b(?:en\s+cas|s'il\s+existe|le\s+cas\s+echeant)\b[^.]{0,60}"
    r"\b(?:bail|baux|location|occupation|occupants?|occupe\w*|locataires?)\b|lorsqu'(?:il|ils|elle|elles)\s+exist"
    r"|devant\s+(?:etre\s+)?(?:\w+\s*,?\s+){0,5}(?:delivre\w*|libres?)\b|s'oblige\s+a\s+delivrer"
    r"|doi(?:t|vent)\s+etre\s+(?:delivre\w*|libres?)\b"
    r"|anteriorite\s+du\s+bail|entree\s+en\s+jouissance|vendeur\s+ou\s+(?:le\s+)?bailleur|bail\s+a\s+construction"
    r"|preemption|fera\s+son\s+affaire|(?:locataires?|occupants?)\s+(?:eventuels?|a\s+quelque\s+titre)"
    r"|surfaces?\s+occupees?\s+par|batiments?\s+occupes?\s+ou\s+frequentes?|niveaux\s+les\s+plus\s+bas\s+occupes"
    r"|loyers?\s+moderes?|habitations?\s+a\s+loyer"
    r"|acquereurs?\s*(?:et|ou|-|/)?\s*(?:des\s+)?locataires?|information\s+(?:des\s+)?acquereurs?"
    r"|aux\s+differents\s+locataires|contre\s+son\s+locataire|a\s+l'occasion\s+de\s+locations"
    r"|consentir\s+(?:un\s+)?bail|conferer\s+des\s+droits|\ble\s+bailleur\s+(?:est|doit|devra|s'oblige)"
    r"|(?:remettre|delivrer)\s+au\s+locataire|le\s+locataire\s+(?:executera|peut|doit|devra|a\s+le\s+choix)"
    r"|chose\s+louee|reparations?\s+locatives?|autres\s+que\s+locatives|acquerir\s+ou\s+louer"
    r"|successions?\s+vacantes?|vacants?\s+et\s+sans\s+maitre"
    r"|\bparcelles?\b[^.]{0,60}\b(?:donnee|consentie)s?\s+a\s+bail"
    r"|\bloi\s+(?:du|n)\s*\d|\barticles?\s+(?:[lrd]\.?\s*)?\d+[\w.-]*\s+(?:du|de\s+la|des)\s+(?:code|loi|decret)"
    r"|\barticle\s+[lrd]\.?\s*\d"
    rf"|\b(?:si|lorsque|tant\s+que|(?:cas|hypothese)\s+ou)\s+(?:le|la|les)\s+{_OWNER}\s+(?:\w+\s+)?demeure",
)
# « Vacant » qui ne parle pas de l'occupation du bien (succession déclarée vacante, taxe ou nombre de logements
# vacants) : la proposition est effacée, le reste de la phrase est lu (« …, maison occupée par un neveu »).
_FOREIGN_VACANCY = re.compile(
    r"\b(?:successions?\b[^,;.]{0,30}\bvacantes?|declare\w*\s+vacantes?"
    r"|(?:taxe|nombre|parc|taux)\b[^,;.]{0,30}\blogements?\s+vacants?)"
)


def _without_foreign_vacancy(text: str) -> str:
    """Le texte sans les propositions (entre deux ponctuations) qui portent une vacance étrangère."""
    for match in reversed(list(_FOREIGN_VACANCY.finditer(text))):
        start = max(text.rfind(mark, 0, match.start()) for mark in ",;.:") + 1
        ends = [index for index in (text.find(mark, match.end()) for mark in ",;.") if index >= 0]
        text = f"{text[:start]} {text[min(ends) if ends else len(text):]}"
    return text
# Une tournure prudente juste avant le mot d'état : « semble inoccupé », « paraissant inoccupée », « seraient occupés ».
_HEDGE = re.compile(
    r"\b(?:semble\w*|parai\w*|serai(?:t|ent)|apparemment|a\s+priori|vraisemblablement|probablement|presum\w*)\b"
    r"[^.]{0,40}?\b(?:in)?(?:occupe|libre|vide|loue|vacant|habite|squatt)"
)
_STATE_WORD = r"(?:occupe|inoccupe|loue|libre|vide|habite|inhabite)\w*"
_PARTIAL = re.compile(
    rf"\b(?:partiellement|en\s+partie|pour\s+partie)\s+{_STATE_WORD}|\b{_STATE_WORD}\s+(?:\w+\s+)?"
    r"(?:partiellement|en\s+partie|pour\s+partie)\b|\bquasi[- ]totalite\b|\bcertain(?:e)?s\b[^.]{0,80}\bd'autres\b"
)
_PROPERTY = (
    r"(?:biens?|immeubles?|appartements?|maisons?|local|locaux|logements?|lieux|terrains?|studios?|proprietes?"
    r"|pavillons?|villas?|lots?|site|ensemble\s+immobilier|bureaux|batiments?|parcelles?|habitations?|chalets?"
    r"|boxe?s?|garages?|parkings?|f\d|t\d)"
)
# « libre de toute hypothèque », « libre de tous privilèges », « libre de charges », « libre d'hypothèque », « libre
# accès » : pas une occupation. Lu sur le texte plié (``fold``) juste après « libre(s) » ; aussi par la lecture d'une
# occupation proposée par l'IA et par les règles des pièces (``information_agent_occupancy_reading``).
# « libre de tous privilèges et de toute occupation » reste libre : la charge est suivie de l'occupation.
NOT_OCCUPANCY_FREE = (
    r"(?!\s+(?:(?:de\s+(?:tou(?:t|te|s|tes)\s+)?|d')(?:droits?|constructions?|servitudes?|charges?|hypotheques?"
    r"|inscriptions?|privileges?|dettes?|encombrants?|meubles?|mobiliers?|gages?)"
    r"(?!\w*(?:\s+\w+){0,3}\s+et\s+(?:de\s+(?:tou(?:t|te|s|tes)\s+)?|d')(?:occupations?|occupants?|personnes?"
    r"|locations?|locataires?|habitants?|bail|baux)\b)"
    r"|acces|choix|service|passage|parcours|a\s+la\s+visite|d'acces|sanitaire|ordures|grenier|par\b))"
)

_VACANT_PATTERNS = (
    r"\blibres?\s+(?:de\s+tout(?:e|es)?\s+(?:occupations?|locations?|occupants?|baux?|habitants?)"
    r"|d'occupation|de\s+location|d'occupant|de\s+toute\s+location)",
    rf"\b{_PROPERTY}(?:\s+(?:immobiliers?|mis\s+en\s+vente|vendus?|dont\s+s'agit|objet\s+de\s+la\s+vente))?\s+"
    r"(?:(?:est|sont|sera|seront|etait|etaient|a\s+ete|ont\s+ete|se\s+trouvent?|reste|restent|demeure|demeurent)\s+)?"
    r"(?:actuellement\s+|totalement\s+|entierement\s+|en\s+l'etat\s+|donc\s+|aujourd'hui\s+)?"
    r"(?:constate(?:e|s|es)?\s+|cede(?:e|s|es)?\s+|vendu(?:e|s|es)?\s+|livre(?:e|s|es)?\s+)?"
    rf"(?:libres?|vides?|inoccupe(?:e|s|es)?|inhabite(?:e|s|es)?|vacant(?:e|s|es)?){NOT_OCCUPANCY_FREE}\b",
    r"\bvides?\s+(?:de\s+tout(?:e|es)?\s+(?:occupants?|occupations?|habitants?)|et\s+inoccupe|depuis)\b",
    r"\binoccupe(?:e|s|es)?\b(?!\s+par\b)",
    r"\binhabite(?:e|s|es)?\b",
    r"\bvacant(?:e|s|es)?\b",
    r"\b(?:libres?|vides?|inoccupe(?:e|s|es)?)\s+(?:mise\s+a\s+prix|cadastre|au\s+\d|a\s+la\s+date|et\s+en\s+travaux)\b",
    r"\(\s*(?:libres?|vides?)\s*\)",
    r"(?:^|\s[-|]|:)\s*libres?(?:\s+de\s+toute\s+occupation)?\s*(?:$|[-,;)]|\s+et\s)",
)
_DEPARTURE_PATTERNS = (
    r"\b(?:locataires?|occupants?)\s+(?:a|ont|avait|avaient)\s+quitte\s+les\s+lieux",
    r"\blieux\s+(?:ont\s+ete\s+|sont\s+)liberes\b",
)
_AT_SALE_PATTERNS = (
    r"\b(?:cede(?:e|s|es)?|vendu(?:e|s|es)?|livre(?:e|s|es)?)\s+libres?\b" + NOT_OCCUPANCY_FREE,
    r"\bdelivrer\s+(?:un|le|les)\s+(?:biens?|immeubles?|terrains?)\s+libres?\b",
    r"\b(?:sera|seront)\s+libres?\b[^.]{0,60}\b(?:(?:au|le)\s+jour\s+de|lors\s+de|a\s+la\s+date\s+de|avant"
    r"|(?<!\bmis\s)(?<!\bmise\s)(?<!\bmises\s)a)\s+(?:l'adjudication|la\s+vente|la\s+signature|l'acte)\b",
    r"\b(?:(?:au|le)\s+jour\s+de|lors\s+de|a\s+la\s+date\s+de)\s+(?:l'adjudication|la\s+vente|la\s+signature|l'acte)\b"
    r"[^.]{0,120}\b(?:sera|seront)\s+libres?\b",
)
_RENTED_PATTERNS = (
    r"\b(?:est|sont|actuellement|integralement|entierement|egalement)\s+(?:[^.]{0,25}?\s)?loue(?:e|s|es)?\b",
    r"\bloue(?:e|s|es)?\s+et\s+occupe",
    rf"\b(?:{_PROPERTY}|commerces?)\s+(?:\w+\s+)?(?::\s*)?loue(?:e|s|es)?\b",
    r"^(?:bien\s+)?loue(?:e|s|es)?$|(?:occupation|situation\s+locative)\s*:?\s*loue",
    r"\bloue(?:e|s|es)?\s+(?:a|au|aux|par|selon|suivant|moyennant|en\s+vertu|depuis|meuble)\b",
    # « 1er étage loué 450 € » ; pas « pouvant être loué 650 € » ni « était loué 650 € ».
    r"(?:^|[(:]\s*|\b(?:etage|chaussee|pieces?|\d+)\s+)loue(?:e|s|es)?\s+\d|\b(?:etage|chaussee)\s+loue(?:e|s|es)?,",
    r"\bconcede(?:e|s|es)?\s+(?:a\s+la|en)\s+location|\bdonne(?:e|s|es)?\s+(?:a\s+bail|en\s+location)"
    r"|\bmis(?:e|es)?\s+en\s+location",
    r"\b(?:occupe|habite|exploite)\w*\s+(?:\w+\s+){0,2}?par\s+(?:un|une|des|le|la|les|son|sa|ses)\s+(?:\w+\s+)?locataires?\b",
    r"\boccupe(?:e|s|es)?\s+(?:suivant|selon|en\s+vertu\s+d'|aux\s+termes\s+d')\s*(?:un\s+)?(?:contrat\s+de\s+location|bail)",
    r"\b(?:fait|faisant|faisait)\s+l'objet\s+d'un\s+(?:bail|contrat\s+de\s+location)",
    r"\bmoyennant\s+(?:un\s+)?loyer|\bloyer\s+(?:mensuel|annuel|trimestriel|de\s+\d|d'un\s+montant|hors\s+charges)",
    r"\bbail\s+(?:d'habitation|commercial|professionnel|rural|meuble|mixte|en\s+cours|verbal)\b"
    r"|\bnouveau\s+bail\s+a\s+ete\s+(?:consenti|conclu|signe)\b",
    r"(?:occupation|situation)[^:]{0,40}:\s*par\s+(?:un|une|des)\s+locataires?|,\s*locataires?\s+d(?:u|e\s+la|es)\s",
    r"\blocataires?\s+(?:en\s+place|actuels?|dans\s+les\s+lieux)",
    r"\b(?:rented|leased|tenanted|tenant[- ]occupied)\b",
    r"\bloue(?:e|s|es)?\s+(?:mise\s+a\s+prix|cadastre|au\s+\d|a\s+la\s+date)\b|\(\s*loue(?:e|s|es)?\s*\)"
    r"|\boccupe(?:e|s|es)?\s+\(\s*location\s*\)",
)
_RENTED_NEGATION = re.compile(
    r"\b(?:non|pas|plus|jamais|aucun(?:e)?|sans|ni|interdiction\s+de)\s+(?:\w+\s+){0,2}(?:loue\w*|bail|baux|loyers?|location|locataires?)\b"
)
_OWNER_WHO = (
    r"(?:le|la|les|l'un\s+des|l'une\s+des|un\s+des|une\s+des|leurs?|son|sa|ses)?\s*(?:actuel(?:le)?s?\s+)?"
    rf"{_OWNER}\b"
)
_STILL = r"(?:actuellement|toujours|encore)"
_OWNER_PATTERNS = (
    r"\bproprietaires?\s+occupants?\b",
    rf"\boccupe(?:e|s|es|nt)?\s+(?:\w+\s+){{0,2}}?par\s+{_OWNER_WHO}",
    rf"(?:occupation|situation)[^:]{{0,40}}:\s*par\s+{_OWNER_WHO}",
    r"\b(?:proprietaires?|debiteurs?|partie\s+saisie)\s+(?:(?!ne\b)\w+\s+){0,2}?(?:y\s+)?(?:vit|vivent|habite|habitent|reside"
    r"|resident|occupe|occupent)\b",
    # Le champ entier : « Occupation : propriétaire à contacter » ne dit pas qui occupe.
    rf"^(?:(?:statut|etat|situation|mode)\s+d')?occupation\s*:\s*{_OWNER_WHO}$",
    # « demeure » seul dit aussi « reste » ou un domicile ailleurs ; « dont le propriétaire… » peut parler d'un autre bien.
    rf"(?<!\bdont\sle\s)(?<!\bdont\sla\s)(?<!\bdont\sles\s)\b{_OWNER}\s+(?:{_STILL}\s+)?demeure(?:nt)?\s+"
    rf"(?:{_STILL}\s+)?(?:sur\s+place|dans\s+les\s+lieux)\b(?!\s+(?:jusqu|tant\s+que|en\s+qualite|sous\s+reserve|sauf))",
)
_SQUATTED_PATTERNS = (
    r"\bsans\s+droit\s+ni\s+titre\b",
    r"(?<!anti-)(?<!anti )\bsquatt?(?:e|es|ee|ees|s)?\b|\boccupe\w*\s+par\s+(?:des|un|une|les)\s+squatt?eurs?\b",
)
_OCCUPIED_PATTERNS = (
    r"\b(?:est|sont|etait|etaient|actuellement|encore|reste|restent|demeure|demeurent|integralement|entierement"
    r"|aujourd'hui|egalement|toujours)\s+(?:[^.]{0,30}?\s)?occupe(?:e|s|es)?\b",
    r"\boccupe(?:e|s|es)?\s+(?:\w+\s+){0,2}?par\b|\b(?:partiellement|en\s+partie)\s+occupe",
    r"\boccupe(?:e|s|es)?\s+(?:mise\s+a\s+prix|cadastre|au\s+\d|a\s+la\s+date|a\s+titre\s+gratuit)\b"
    r"|\(\s*occupe(?:e|s|es)?\s*\)",
    r"^(?:bien\s+)?occupe(?:e|s|es)?$|(?:occupation|situation\s+locative)\s*:?\s*occupe",
    rf"\b{_PROPERTY}\s+(?:\w+\s+)?occupe(?:e|s|es)?\b(?!\s+ou\b)",
    r"(?:occupation|situation)[^:]{0,40}:\s*par\s+(?:le|la|les|l'|un|une|des|m\.|mme|monsieur|madame)",
    r"\boccupent\s+(?:le|la|les|l')|\b(?:qu'il|qu'elle|qu'ils|qu'elles|il|elle|ils|elles)\s+(?:l'|les\s+)?occupe(?:nt)?\b"
    r"(?!\s+(?:une|la|un|le)\s+(?:surface|superficie|emprise|parcelle|terrain|position|place|angle|partie))",
    r"\b(?:vit|vivent|vivre|habite|habitent|reside|resident)\s+(?:dans\s+)?(?:les\s+lieux|le\s+bien|la\s+maison"
    r"|l'appartement|le\s+logement|sur\s+place)",
)
# « Terrain occupé (présence d'une construction à démolir) » est une nature de terrain, « chambre occupée par du
# mobilier » un encombrement : ni l'un ni l'autre ne dit qui occupe le bien.
_NEGATED_OCCUPANCY = re.compile(r"\b(?:non|pas|plus|jamais)\s+(?:\w+\s+)?(?:occupe|habite)(?:e|s|es)?\b")
# Choses et animaux (« habité par des pigeons », « occupé par des panneaux photovoltaïques ») ; aussi lu par le
# validateur de l'IA (``information_agent_occupancy_reading``) : une seule règle.
_THINGS = (
    r"(?:mobilier|meubles?|encombrants?|affaires|vegetation|gravats|vehicules?|dechets|objets|constructions?"
    r"|pigeons?|souris|chauves?-souris|insectes?|xylophages?|rongeurs?|rats?|animaux|cultures?|panneaux"
    r"|installations?|hangars?|chaufferies?|compteurs?|chaudieres?|cuves?|equipements?|materiels?|machines?)"
)
# Une chose suivie d'un occupant (« par une installation de climatisation et le cabinet du saisi ») reste une occupation.
NOT_AN_OCCUPANT = re.compile(
    r"\boccupe(?:e|s|es)?\s*\(\s*presence|\b(?:occupe|habite)(?:e|s|es)?\s+(?:par\s+)?"
    rf"(?:du|de\s+la|des|une?|la|le|les|l')\s*(?:colonies?\s+de\s+)?{_THINGS}"
    rf"(?![^.;,]*\bet\s+(?:par\s+)?(?:(?:le|la|les|un|une|des|du|son|sa|ses|leur|leurs)\s+|l')(?!{_THINGS}\b))"
)


# « n'est pas libre de location », « n'est pas vacant » : le contraire de « libre ». La valeur rendue est lue par les
# tournures ordinaires.
_FREE_OF = r"(?:de\s+|d')?(?:toute?s?\s+)?(?:locations?|locataires?|bail|baux|occupations?|occupants?)\b"
_NOT_FREE_OF = re.compile(
    r"\b(?:n'|ne\s+)(?P<verb>est|sont|etait|etaient|sera|seront|serait|seraient|soit|soient)\s+(?:pas|plus)\s+"
    rf"(?:(?:encore|actuellement)\s+)?(?:libres?\s+(?P<of>{_FREE_OF}(?:\s*(?:,|et|ou|ni)\s*{_FREE_OF})*)"
    r"|(?:inoccupe|inhabite|vacant)(?:e|s|es)?\b)"
)
_ANNEX = r"(?:parkings?|garages?|caves?|box|emplacements?|stationnements?)"
_OTHER_PREMISES_BEFORE = re.compile(rf"\b(?:voisine?s?|mitoyen(?:ne)?s?|{_ANNEX})\b[^,;:]*$")


def _denied_freedom(match: re.Match[str]) -> str:
    if match["verb"] not in {"est", "sont"} or _OTHER_PREMISES_BEFORE.search(
        match.string[max(0, match.start() - 100) : match.start()]
    ):
        return " "
    return " est loue " if match["of"] and "occup" not in match["of"] else " est occupe "


# « devrait être libre », « pas certain que le bien soit libre » : un doute. « Sera libre » promet sans rien constater,
# sauf au jour de la vente (``_AT_SALE_PATTERNS``). Même règle que ``NOT_ESTABLISHED`` et ``TO_COME`` de
# ``src/lib/occupancy-reading.ts``.
_FREE_WORD = rf"(?:libres?|vides?|vacante?s?|inoccupee?s?|inhabitee?s?){NOT_OCCUPANCY_FREE}\b"
_DOUBTED_FREEDOM = re.compile(
    r"\b(?:(?:devrai(?:t|ent)|pourrai(?:t|ent))\s+(?:\w+\s+)?(?:etre|rester)|soi(?:t|ent))\s+"
    rf"(?:(?:vendu|cede|livre|rendu|remis)\w*\s+|\w+ment\s+)?{_FREE_WORD}"
)
_PROMISED_FREEDOM = re.compile(rf"\b(?:sera|seront)\s+(?:\w+\s+)?{_FREE_WORD}")
# « libre après expulsion » : à venir, sauf si l'événement est accompli ou daté d'une année passée. Même règle que
# ``isAfterEventToCome`` de ``src/lib/occupancy-reading.ts``.
_FREE_AFTER = re.compile(r"[^,;.]{0,100}?(?<!\bd')\bapres\b(?P<event>[^,;.]{0,100})")
_EVENT_DONE = re.compile(r"\b(?:realise|effectue|intervenu)e?s?\b|\bdeces\b")
_EVENT_PLANNED = re.compile(r"(?:(?!\b(?:comme|avec|(?:19|20)\d\d)\b).)*\b(?:prevu|programme|envisage)e?s?\b")
_EVENT_YEAR = re.compile(r"\ben\s+((?:19|20)\d\d)\b")


def _is_free_after_event_to_come(free: re.Match[str]) -> bool:
    after = _FREE_AFTER.match(free.string, free.end())
    if not after or _EVENT_DONE.search(after["event"]):
        return False
    if _EVENT_PLANNED.match(after["event"]):
        return True
    year = _EVENT_YEAR.search(after["event"])
    return not year or int(year[1]) >= date.today().year


# --- Quel bien est loué, et par un bail en cours ? ---
# Mêmes règles que « Quel bien est loué » de ``src/lib/occupancy-reading.ts`` ; phrases communes dans
# ``tests/fixtures/occupancy_statement_cases.json``.
_LEASE = r"(?:bail|baux|contrats?\s+de\s+(?:location|bail))"
_LET = rf"(?:loue(?:e|s|es)?|donne(?:e|s|es)?\s+(?:a\s+bail|en\s+location)|{_LEASE})\b(?:(?!\bet\b)[^.,;:]){{0,60}}"


def _lease_on(premises: str) -> str:
    """« bail portant sur le garage », « bail du parking »."""
    return (
        rf"\b{_LEASE}\b(?:(?!\bloue)[^.,;:]){{0,60}}?\s(?:sur|concernant|relatif\s+(?:a|au|aux)|du|de\s+la|des)\s+"
        rf"(?:(?:le|la|les|une?|des)\s+|l')?{premises}\b(?!\s+(?:et|ou|d[eu]s?)\b)"
    )


_NEIGHBOUR_RENTAL = re.compile(
    # « la maison voisine est louée » ; « voisine de la gare » situe le bien vendu.
    rf"\bvoisine?s?(?:\s+(?!(?:d[eu]s?|et)\b|d')[\w']+){{0,4}}?\s+(?:(?:fait|font)\s+l'objet\s+d'un\s+)?{_LET}|"
    + _lease_on(r"(?:\w+\s+)?voisine?s?")
)
_DWELLING = r"(?:logements?|appartements?|maisons?|studios?|pavillons?|villas?|chalets?|duplex|[tf]\d)"
# « le garage est loué » ; « l'appartement et le garage sont loués » parle aussi du logement, comme « loué avec
# l'appartement » (pas celui du voisin, du dessus ou d'un tiers).
_LET_WITH_DWELLING = (
    rf"(?!loue(?:e|s|es)?\s+avec\s+(?:(?:le|la|les|son)\s+|l')?{_DWELLING}\b"
    r"(?!\s+(?:voisin|mitoyen|du\s+(?:voisin|gardien|dessus|dessous)|d'(?:un\s+tiers|a\s+cote))))"
)
_ANNEX_IS = (
    rf"(?<!\bet\s)(?<!\bavec\s)(?<!\bque\s)\b(?:le|la|les)\s+{_ANNEX}(?:\s+(?!(?:et|ou)\b)\w+){{0,2}}?"
    r"\s+(?:est|sont|fait|font)\s+(?:\w+\s+)?"
)
_ANNEX_RENTAL = re.compile(rf"{_ANNEX_IS}{_LET_WITH_DWELLING}(?:l'objet\s+d'un\s+)?{_LET}|" + _lease_on(_ANNEX))
_ANNEX_FREE = re.compile(_ANNEX_IS + _FREE_WORD)
# Ce qu'une annexe accompagne. « Garage dans un immeuble », « au sous-sol de l'immeuble » ne font que situer.
_MAIN_PREMISES = (
    rf"(?:{_DWELLING}|local|locaux|terrains?|parcelles?|bureaux|boutiques?|magasins?|hangars?|entrepots?"
    r"|(?<!\bdans\sun\s)(?<!\bdans\sle\s)(?<!\bdans\sl')(?<!\bde\sl')(?:immeubles?|batiments?))"
)
_MAIN_PREMISES_NAMED = re.compile(
    rf"\b(?:{_MAIN_PREMISES}"
    r"|(?<!\b(?:immeuble|batiment)\sa\s)(?<!\bcopropriete\sa\s)(?<!\bbail\sa\s)usage\s+d'habitation)\b"
)
_SEPARATE_PREMISES = re.compile(rf"\b(?:{_MAIN_PREMISES}|{_ANNEX}|lots?|etages?|rez[- ]de[- ]chaussee|dependances?)\b")
_DWELLING_NAMED = re.compile(rf"\b{_DWELLING}\b")

# --- Le commerce vendu avec un logement libre ---
# « Un commerce occupé et un appartement libre » : il n'établit pas l'occupation de la vente, mais interdit « libre ».
# Même énumération que ``soldShopInUse`` de ``src/lib/occupancy-reading.ts``, qui lit aussi d'une phrase à l'autre.
_SHOP_IN_USE = re.compile(
    r"(?<!\bancien\s)(?<!\bancienne\s)(?<!\banciens\s)(?<!\banciennes\s)\b(?:commerces?|boutiques?|magasins?)"
    r"(?:\s+(?:au|en|du)\s+(?:rez[- ]de[- ]chaussee|rdc)|\s+(?:de|d'environ)\s+\d[\d.,]*\s*m\S*)*[\s,(]+"
    r"(?:(?:est|sont)\s+)?(?:actuellement\s+)?(?:occupe|loue)(?:e|s|es)?\b"
    r"(?!\s+(?:(?:les?|la|une?)\s|l')|\s*[,(]\s*(?:lot\s+)?(?:non\s+(?:comprise?s?|vendue?s?)|hors\s+vente)\b"
    r"|(?:(?!\bet\b)[^,;]){0,60}?\b(?:precedemment|auparavant|autrefois|jadis"
    r"|a\s+proximite|dans\s+la\s+rue|hors\s+vente|(?:pas|non)\s+comprise?s?\s+(?:dans|a)|partie\s+de\s+la\s+vente)\b)"
)
_FREE_STATE = r"(?:(?!\btout\b)[^;]){0,60}?\b(?:libre|vide|vacante?|inoccupee?)s?\b"
# Après le commerce, un lien d'énumération : « et … », « , un … », « , au premier étage un … ». « Immeuble avec commerce
# occupé, appartement libre » ne fait que situer le bien.
_FREE_DWELLING_AFTER = re.compile(
    r"(?:(?!\btout\b)[^;])*?(?:\bet\s+(?:(?!\btout\b)[^;,])*?"
    r"|,\s+(?:aux?\s[^,;]{0,25}?\s)?(?:d')?(?:une?|deux|trois|quatre|\d+)\s+)"
    rf"{_DWELLING}\b{_FREE_STATE}"
)
_FREE_DWELLING_BEFORE = re.compile(
    rf"\b{_DWELLING}\b{_FREE_STATE}"
    r"(?:(?!\b(?:proches?|proximite|pres|dans|avec|sur|dessus|face)\b)[^,;]){0,60}?"
    r"\b(?:et|ainsi\s+qu(?:e\s|'))\s*(?:de\s+|d')?"
    r"(?:(?:une?|le|la|les|des|deux|trois|\d+)\s+)?$"
)


def _is_shop_listed_with_free_dwelling(text: str, shop: re.Match[str]) -> bool:
    before = text[max(0, shop.start() - 200) : shop.start()]
    after = text[shop.end() : shop.end() + 200]
    return bool(_FREE_DWELLING_AFTER.match(after) or _FREE_DWELLING_BEFORE.search(before))


# Le point de « M. X » ou de « 01.03.2020 » ne finit pas la phrase.
_IN_SENTENCE = r"(?:[^.;]|\.(?=\d)|(?<=\bm)\.|(?<=\bmm)\.)"
# Entre le bail et sa fin : ni négation (« n'a pas été résilié »), ni futur, ni loyer (« à terme échu »), ni autre bail.
_LEASE_TO_ITS_END = (
    r"(?:(?!\b(?:pas|non|ni|ne|jamais|sans|si|etre|ser(?:a|ont|ait|aient)|loyers?|terme|loue\w*|bail|baux|contrats?"
    rf"|precedent|en\s+cours)\b|\bn'){_IN_SENTENCE}){{0,100}}?"
)
# Un bail dont le terme est passé court encore s'il est reconduit, renouvelé, prolongé, se poursuit, ou si le preneur
# est toujours en place. La date seule ne prouve pas la fin.
_NOT_CONTINUED = (
    rf"(?!(?:(?!\b(?:pas|non|ni|jamais|sans)\b|\bn'){_IN_SENTENCE}){{0,80}}?"
    r"\b(?:tacite|reconduit|renouvele|proroge|prolonge|poursui|(?:toujours|encore|se\s+mainti\w+)\s+(?:en\s+place|dans\s+les\s+lieux)))"
)


def _ended_lease(lease: str, plural: str) -> str:
    """La fin s'accorde avec le bail : « taxes échues » ou « loyers échus » n'en sont pas une."""
    return (
        rf"\b{lease}\b{_LEASE_TO_ITS_END}\b(?:(?:resilie|caduc|caduque|declare{plural}\s+nul){plural}\b|pris\s+fin\b"
        rf"|(?:echu{plural}|arrive{plural}\s+a\s+(?:son|leur)\s+terme"
        rf"|(?:a|ont|ayant|est|sont|etant|desormais)\s+(?:expire|termine){plural}"
        # « le bail expire le 30 juin » court encore ; « expiré » s'écrit « a expire » (``_fold_statement``).
        rf"|expire(?!\s+(?:le|la|au|en|dans|a|fin|bientot|prochainement|\d)))\b{_NOT_CONTINUED})"
    )


_ENDED_LEASE = re.compile(
    _ended_lease(r"(?:bail|contrat\s+de\s+(?:location|bail))", "")
    + "|"
    + _ended_lease(r"(?:baux|contrats\s+de\s+(?:location|bail))", "s")
)
# « ancien bail …, moyennant un loyer de … » : le loyer est celui de l'ancien bail.
_NO_LEASE_YET_OR_ANY_MORE = re.compile(
    rf"\b(?:anciens?|precedents?|(?:projets?|promesses?)\s+(?:de|d'un))\s+{_LEASE}\b"
    rf"(?:(?:(?!\b(?:loue|bail|baux)){_IN_SENTENCE}){{0,100}}?\bloyers?\b(?:\s+(?!\d)\w+){{0,2}})?"
    r"|\b(?:anciennement|precedemment|auparavant|autrefois|jadis)\s+loue(?:e|s|es)?\b"
)
# Loué malgré la fin d'un bail : « toujours loué malgré un bail résilié », « … et un nouveau bail a été consenti ».
_LET_AFTER_THE_END = re.compile(
    r"(?<!\betait\s)(?<!\betaient\s)\b(?:toujours|encore)\s+loue|\bloue(?:e|s|es)?\s[^.,;:]{0,100}?\bmalgre\b"
    r"|(?<!\bsi\sun\s)(?<!\btout\s)\bnouveau\s+bail\s+a\s+ete\s+(?:consenti|conclu|signe)\b"
)
_OTHER_PREMISES = re.compile(rf"\b(?:voisin\w*|mitoyen\w*|{_ANNEX})\b")
# Ce qui désigne le bail fini, entre « bail » et son verbe : rien (« ce bail »), « commercial », « du 3 mai 2019 ».
_LEASE_NAME = re.compile(
    rf"{_LEASE}(?:\s+(?:d'habitation|verbal|ecrit|meuble))?"
    rf"(?P<business>\s+(?:commercia|professionnel|rura)\w+)?"
    r"(?P<name>(?:\s+(?!(?:a|ont|est|sont|ayant|etant|avait|avaient|cour\w+|jusqu|expirant|(?:resilie|echu|caduc|declare)\w*)\b)"
    r"[^\s,;:]+){0,8})"
)


@dataclass(frozen=True)
class _EndedLease:
    before: str  # la phrase jusqu'au bail
    business: bool
    name: str

    @property
    def clause_start(self) -> int:
        return max(self.before.rfind(mark) for mark in ",;.(") + 1

    def is_the_one_of(self, rental: str, own: str) -> bool:
        """Le bail fini est celui de la location que dit ``rental``, écrite avant lui, et non celui d'un bien que nomme
        ``own`` (la phrase du bail ; dans la phrase de la location, sa proposition)."""
        if _SEPARATE_PREMISES.search(own) or (self.business and _DWELLING_NAMED.search(rental)):
            return False
        return not self.name or self.name.split()[-1] in rental


def _fold_statement(sentence: str) -> str:
    """La phrase pliée, où « expiré » et « terminé » ne se confondent pas avec le présent (« expire », « se termine »)."""
    return fold(re.sub(r"\b(?:expir|termin)és?\b", r"a \g<0>", sentence, flags=re.IGNORECASE))


def _without_ended_leases(text: str) -> tuple[str, _EndedLease | None]:
    """Le texte sans les baux finis, et le premier d'entre eux."""
    first = _ENDED_LEASE.search(text)
    if not first:
        return text, None
    named = _LEASE_NAME.match(first.group())
    ended = _EndedLease(
        text[: first.start()],
        bool(named and named["business"]),
        named["name"].strip() if named else "",
    )
    return _ENDED_LEASE.sub(" ", text), ended


def _compiled(patterns: tuple[str, ...]) -> tuple[re.Pattern[str], ...]:
    return tuple(re.compile(pattern) for pattern in patterns)


_STATUS_PATTERNS: tuple[tuple[str, tuple[re.Pattern[str], ...]], ...] = (
    (VACANT, _compiled(_VACANT_PATTERNS)),
    (RENTED, _compiled(_RENTED_PATTERNS)),
    (OWNER_OCCUPIED, _compiled(_OWNER_PATTERNS)),
    (SQUATTED, _compiled(_SQUATTED_PATTERNS)),
    (OCCUPIED, _compiled(_OCCUPIED_PATTERNS)),
)
_DEPARTURE = _compiled(_DEPARTURE_PATTERNS)
_AT_SALE = _compiled(_AT_SALE_PATTERNS)


@dataclass(frozen=True)
class OccupancyReading:
    """Ce que dit une phrase : un statut, ou ``mixed`` ; ``hedged`` quand la tournure est prudente."""

    status: str
    evidence: str
    hedged: bool = False
    departure: bool = False
    at_sale: bool = False
    # Location d'une annexe ou dont le bail est fini, commerce en usage : n'établit pas « loué », mais interdit « libre ».
    aside: bool = False

    @property
    def certain(self) -> bool:
        return self.status in CERTAIN_STATUSES and not self.hedged


@dataclass(frozen=True)
class OccupancyDecision:
    status: str | None
    reason: str  # agreed | conflict | mixed | hedged | none
    evidence: list[str] = field(default_factory=list)


def same_occupancy_family(claimed: str, read: str | None) -> bool:
    """Libre avec libre, ou deux statuts de la famille occupée (occupé, loué, propriétaire, squat)."""
    if claimed == VACANT:
        return read == VACANT
    return claimed in OCCUPIED_FAMILY and read in OCCUPIED_FAMILY


def is_template_clause(text: str) -> bool:
    folded = fold(text)
    return bool(_TEMPLATE.search(folded) or _FOREIGN_VACANCY.search(folded))


def _hits(text: str, patterns: tuple[re.Pattern[str], ...]) -> list[re.Match[str]]:
    return [match for pattern in patterns for match in pattern.finditer(text)]


def read_occupancy_statement(sentence: str) -> OccupancyReading | None:
    """Statut déclaré par une phrase (ou un libellé court), ``None`` si elle ne parle pas d'occupation du bien."""
    reading, _ = _read_statement(sentence, annex_is_the_property=False)
    return None if reading is None or reading.aside else reading


def _read_statement(sentence: str, *, annex_is_the_property: bool) -> tuple[OccupancyReading | None, _EndedLease | None]:
    """Ce que dit une phrase, et le bail dont elle dit la fin."""
    text = _without_template_clauses(_without_foreign_vacancy(_fold_statement(sentence)).strip().rstrip(" .;:!?,"))
    if not text:
        return None, None
    text = _NEIGHBOUR_RENTAL.sub(" ", _NOT_FREE_OF.sub(_denied_freedom, text))
    text = _NO_LEASE_YET_OR_ANY_MORE.sub(" precedent ", text)  # sa fin n'est pas celle d'un autre bail
    text, doubted = _DOUBTED_FREEDOM.subn(" ", text)
    at_sale = bool(_hits(text, _AT_SALE))
    if not at_sale:
        text = _PROMISED_FREEDOM.sub(" ", text)
    text = _NEGATED_OCCUPANCY.sub(" inoccupe ", NOT_AN_OCCUPANT.sub(" ", text))
    denied = bool(_RENTED_NEGATION.search(text))  # « aucun bail », « interdiction de mise en location »
    aside = False
    if not annex_is_the_property:
        aside = any(not _says_its_end(text, match) for match in _ANNEX_RENTAL.finditer(text))
        text = _ANNEX_FREE.sub(" ", _ANNEX_RENTAL.sub(" ", text))
    # Après un bail fini, la phrase parle encore de lui ; avant, seulement si c'est le même bail.
    before_end = text
    text, ended = _without_ended_leases(text)
    if ended and _LET_AFTER_THE_END.search(text) and not _OTHER_PREMISES.search(ended.name):
        before_end = text
    elif ended:
        before_end = before_end[: ended.clause_start]
        if ended.is_the_one_of(before_end, ended.before[ended.clause_start :]):
            before_end = ""
    found: dict[str, list[re.Match[str]]] = {}
    for status, patterns in _STATUS_PATTERNS:
        if status == RENTED and denied:
            continue
        hits = _hits(before_end if status == RENTED else text, patterns)
        if hits:
            found[status] = hits
        elif status == RENTED and ended and _hits(text, patterns):
            aside = True
    aside = (aside and not denied) or any(
        _is_shop_listed_with_free_dwelling(text, shop) for shop in _SHOP_IN_USE.finditer(text)
    )
    first_match = min((match.start() for hits in found.values() for match in hits), default=0)
    departure = bool(_hits(text, _DEPARTURE))
    if departure or at_sale:
        found.setdefault(VACANT, [])
        # « Le locataire a quitté les lieux » clôt la location ; « sera libre au jour de l'adjudication » clôt
        # l'occupation en cours (pas un bail, qui reste une contradiction).
        found.pop(RENTED if departure else OCCUPIED, None)
    if not found:
        if aside:
            return OccupancyReading(RENTED, clean_evidence(sentence), aside=True), ended
        return (OccupancyReading(VACANT, clean_evidence(sentence), hedged=True) if doubted else None), ended
    if RENTED not in found and OCCUPIED in found and re.search(r"occupe\w*\b[^.]{0,150}\bresidence\s+principale", text):
        # « occupée par son compagnon et ses enfants, à titre de résidence principale » : pas un bail.
        found[OWNER_OCCUPIED] = found.pop(OCCUPIED)
    hedged = bool(_HEDGE.search(text)) or (
        set(found) == {VACANT}
        and not (departure or at_sale)
        and all(_is_free_after_event_to_come(free) for free in found[VACANT])
    )
    evidence = clean_evidence(sentence, near=first_match / max(len(text), 1))
    status = None if aside and not departure and VACANT in found else _merge_family(set(found))
    if status is None or _PARTIAL.search(text):
        return OccupancyReading(MIXED, evidence, hedged=hedged), ended
    return OccupancyReading(status, evidence, hedged=hedged, departure=departure, at_sale=at_sale), ended


def _says_its_end(text: str, rental: re.Match[str]) -> bool:
    """« Le bail du garage est résilié » : le garage n'est plus loué."""
    ended = _ENDED_LEASE.search(text, rental.start(), rental.end() + 100)
    return ended is not None and ended.start() < rental.end()


def _without_template_clauses(text: str) -> str:
    """Une phrase courte qui contient une clause type est écartée ; dans une page aplatie (une seule « phrase »
    de plusieurs milliers de caractères), seule la clause est effacée."""
    if not _TEMPLATE.search(text):
        return text
    if len(text) <= 400:
        return ""
    for match in reversed(list(_TEMPLATE.finditer(text))):
        start, end = max(0, match.start() - 100), min(len(text), match.end() + 100)
        text = f"{text[:start]} . {text[end:]}"
    return text


def clean_evidence(text: str, near: float | None = None) -> str:
    """La phrase, ou pour une phrase longue (page aplatie) la fenêtre autour de la tournure lue."""
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(text) <= 300 or near is None:
        return text[:300]
    start = max(0, min(int(near * len(text)) - 150, len(text) - 300))
    return text[start: start + 300]


_SENTENCE_SPLIT = re.compile(r"(?<=[.;!?])(?<!\bM\.)(?<!\bMM\.)(?<!\bMe\.)\s+|\n+|\s+[•·]\s+|\s+-\s+(?=[A-ZÉÈÀ])")


def split_sentences(text: str) -> list[str]:
    return [part.strip() for part in _SENTENCE_SPLIT.split(str(text or "")) if part and part.strip()]


def read_occupancy_statements(*texts: object, about: object = None) -> list[OccupancyReading]:
    """``about`` : la description du bien, quand ``texts`` n'en est qu'un extrait."""
    annex_is_the_property = not any(_MAIN_PREMISES_NAMED.search(fold(text)) for text in (*texts, about))
    readings: list[OccupancyReading] = []
    for text in texts:
        statements = [
            (sentence, *_read_statement(sentence, annex_is_the_property=annex_is_the_property))
            for sentence in split_sentences(str(text or ""))
        ]
        ended_later: list[_EndedLease] = []
        read: list[OccupancyReading] = []
        for sentence, reading, ended in reversed(statements):
            if reading and reading.status == RENTED and ended_later:
                # « Bail d'habitation au profit d'un tiers. Ce bail a été résilié. »
                rental = fold(sentence)
                aside = reading.aside or any(lease.is_the_one_of(rental, lease.before) for lease in ended_later)
                reading = replace(reading, aside=aside)
            if reading:
                read.append(reading)
            if ended:
                ended_later.append(ended)
        readings.extend(reversed(read))
    return readings


def _merge_family(statuses: set[str]) -> str | None:
    """« occupé » + « occupé par le propriétaire » -> le plus précis ; deux précisions différentes -> None."""
    if statuses == {VACANT}:
        return VACANT
    if VACANT in statuses:
        return None
    specific = statuses - {OCCUPIED}
    if len(specific) > 1:
        return None
    return next(iter(specific)) if specific else OCCUPIED


def resolve_occupancy(readings: list[OccupancyReading]) -> OccupancyDecision:
    if not readings:
        return OccupancyDecision(None, "none")
    if any(item.at_sale and item.certain for item in readings):
        # « sera libre au jour de l'adjudication » clôt une occupation en cours (convention, services de l'État),
        # pas un bail ni une occupation par le saisi : ceux-là restent une contradiction.
        readings = [item for item in readings if item.status != OCCUPIED]
    if any(item.departure and item.certain for item in readings):
        readings = [item for item in readings if item.status != RENTED]
    aside = [item for item in readings if item.aside]
    readings = [item for item in readings if not item.aside]
    if not readings:
        return OccupancyDecision(None, "none")
    certain = [item for item in readings if item.certain]
    mixed = [item for item in readings if item.status == MIXED]
    evidence = [item.evidence for item in readings]
    if mixed:
        return OccupancyDecision(UNKNOWN, "mixed", evidence)
    if not certain:
        return OccupancyDecision(UNKNOWN, "hedged", evidence)
    merged = _merge_family({item.status for item in certain})
    if merged is None or (merged == VACANT and aside):
        return OccupancyDecision(UNKNOWN, "conflict", evidence + [item.evidence for item in aside])
    return OccupancyDecision(merged, "agreed", [item.evidence for item in certain])


def occupancy_from_text(*texts: object) -> OccupancyDecision:
    return resolve_occupancy(read_occupancy_statements(*texts))


def occupancy_status_from_text(*texts: object) -> str | None:
    """Statut de la vente d'après ses phrases : certain, ``unknown`` (contradictoire, mixte, prudent) ou ``None``."""
    return occupancy_from_text(*texts).status


OCCUPANCY_ENUM = CERTAIN_STATUSES | {UNKNOWN}
_PDF_TEXT_MARKER = "--- PDF TEXT ENRICHMENT ---"


def page_text(text: object) -> str:
    """Le texte de la page source, sans les pièces recopiées à sa suite (elles ont leur propre lecture, classée)."""
    return str(text or "").split(_PDF_TEXT_MARKER, 1)[0]


def reconcile_occupancy(declared: str | None, decision: OccupancyDecision) -> str | None:
    """Le statut déclaré par un champ de la source, confronté aux phrases de la même page.

    Un champ « Libre » dont le texte dit « occupés par leur propriétaire actuelle » (Enchères Publiques, Rouen,
    03/11/2026) n'est pas un statut certain : ``unknown``. Un champ « Occupé » que le texte précise (« par la
    partie saisie ») prend la précision. Un texte seulement prudent ne retire pas un champ déclaré.
    """
    if decision.status is None:
        return declared
    if declared not in CERTAIN_STATUSES:
        return decision.status if declared is None or decision.status != UNKNOWN else declared
    if decision.status == UNKNOWN:
        return UNKNOWN if decision.reason in {"mixed", "conflict"} else declared
    return _merge_family({declared, decision.status}) or UNKNOWN


# Sources dont le statut ne vient que d'un libellé publié (Immo-Interactif « situationLocative », critère
# d'occupation d'Enchères Publiques) : sans ce libellé ni phrase, un « vacant » repris d'une ancienne ligne n'a
# pas de preuve (14 ventes Notaires et 1 Enchères Publiques affichées « libre » le 03/11/2026).
_LABEL_ONLY_SOURCES = frozenset({"notaires", "encheres_publiques"})
_OCCUPANCY_LABEL_KEYS = ("occupation", "critere_occupation_du_bien", "situationLocative", "situation_locative")


def vacancy_lacks_evidence(raw_sale: dict[str, object], status: str | None, decision: OccupancyDecision | None) -> bool:
    """« vacant » sans libellé publié ni phrase qui le dise, pour une source qui ne le tient que d'un libellé."""
    if status != VACANT or str(raw_sale.get("source_name") or "") not in _LABEL_ONLY_SOURCES:
        return False
    if decision is not None and decision.status == VACANT:
        return False
    if fold(raw_sale.get("occupancy_status")) not in {"", VACANT}:
        return False  # the source's own label (« LIBRE », « Libre de toute occupation »)
    snapshot = raw_sale.get("source_factual_snapshot")
    if isinstance(snapshot, dict) and fold(snapshot.get("occupancy_status")) not in {"", VACANT}:
        return False
    blocks = raw_sale.get("source_blocks")
    blocks = blocks if isinstance(blocks, dict) else {}
    return not any(fold(blocks.get(key)) not in {"", VACANT} for key in _OCCUPANCY_LABEL_KEYS)
