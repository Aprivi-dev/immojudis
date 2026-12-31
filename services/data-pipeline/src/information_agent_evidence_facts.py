"""Faits tirés par des règles du texte d'une page d'une pièce reçue par l'agent d'information.

Sorti de ``information_agent_evidence`` (limite de taille des sources) : le fait (``EvidenceFact``, sa forme
enregistrée dans ``extracted_facts`` et sa relecture), les règles par page et le dédoublonnage des faits d'une pièce.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from datetime import datetime

from src.document_reading import is_standard_clause
from src.information_agent_act_wording import (
    building_word_states_the_type,
    is_visit_template_clause,
    orientation_verdict,
)
from src.information_agent_auto_publication_lists import AUTO_PUBLICATION_CLOSED_LISTS
from src.information_agent_land_reading import LandReading
from src.information_agent_occupancy_reading import (
    FUTURE_JUST_BEFORE_RE,
    NEGATION_JUST_BEFORE_RE,
    doubtful,
    not_about_occupancy,
)
from src.information_agent_review_signals import POSTPONEMENT_RE
from src.normalize import clean_text
from src.occupancy_statements import is_template_clause
from src.pdf_starting_price import debt_price_lead, deposit_price_context, foreign_price_lead

# Mise à prix plausible, de 1 € à 100 millions d'euros : la seule borne du pipeline (règles, lecture par l'IA, arbitre),
# celle des listes fermées, la même que le moteur TypeScript et la base (test de concordance).
STARTING_PRICE_EUR_RANGE = AUTO_PUBLICATION_CLOSED_LISTS.starting_price_eur


@dataclass(frozen=True)
class EvidenceFact:
    fact_key: str
    value: str | int | float
    display_value: str
    evidence_excerpt: str
    confidence: float
    source_page: int
    unit: str | None = None
    extraction_method: str = "document_ocr_v1"
    # Motifs de relecture posés par la lecture sémantique (`SEMANTIC_REVIEW_REASONS`).
    review_reasons: tuple[str, ...] = ()
    # Lu par l'IA sur une page de l'échantillon de contrôle du filtre des pages : ce que le filtre aurait manqué
    # (jamais publié : motif source_page_in_control_sample).
    sample_page: bool = False
    # Terrain que les règles tirent des contenances de toute la pièce : relu en entier à chaque passage de lecture.
    from_contenances: bool = False

    def as_json(self) -> dict[str, object]:
        proposed_value: dict[str, object] = {"value": self.value}
        if self.unit:
            proposed_value["unit"] = self.unit
        payload: dict[str, object] = {
            "fact_key": self.fact_key,
            "proposed_value": proposed_value,
            "display_value": self.display_value,
            "evidence_excerpt": self.evidence_excerpt,
            "confidence": self.confidence,
            "source_page": self.source_page,
            "extraction_method": self.extraction_method,
        }
        if self.review_reasons:
            payload["review_reasons"] = list(self.review_reasons)
        if self.sample_page:
            payload["sample_page"] = True
        if self.from_contenances:
            payload["from_contenances"] = True
        return payload

    @classmethod
    def from_json(cls, payload: object) -> EvidenceFact:
        """Fait relu de ``extracted_facts`` (lecture reprise d'un passage précédent) ; une entrée mal formée lève."""
        if not isinstance(payload, dict) or not isinstance(payload.get("proposed_value"), dict):
            raise ValueError("Invalid stored evidence fact")
        proposed = payload["proposed_value"]
        value = proposed.get("value")
        unit = proposed.get("unit")
        confidence = payload.get("confidence")
        source_page = payload.get("source_page")
        reasons = payload.get("review_reasons", [])
        text_fields = ("fact_key", "display_value", "evidence_excerpt", "extraction_method")
        if (
            isinstance(value, bool)
            or not isinstance(value, (str, int, float))
            or not (unit is None or isinstance(unit, str))
            or isinstance(confidence, bool)
            or not isinstance(confidence, (int, float))
            or isinstance(source_page, bool)
            or not isinstance(source_page, int)
            or not all(isinstance(payload.get(field), str) for field in text_fields)
            or not isinstance(reasons, list)
            or not all(isinstance(reason, str) for reason in reasons)
        ):
            raise ValueError("Invalid stored evidence fact")
        return cls(
            fact_key=payload["fact_key"],
            value=value,
            display_value=payload["display_value"],
            evidence_excerpt=payload["evidence_excerpt"],
            confidence=float(confidence),
            source_page=source_page,
            unit=unit,
            extraction_method=payload["extraction_method"],
            review_reasons=tuple(reasons),
            sample_page=payload.get("sample_page") is True,
            from_contenances=payload.get("from_contenances") is True,
        )


_BUILDING_WORD_RE = re.compile(r"\bimmeuble\b", re.IGNORECASE)


def extract_evidence_facts(
    pages: list[dict[str, object]], *, land: LandReading | None = None
) -> list[EvidenceFact]:
    """Faits des pages, et le terrain ``land`` que les contenances de toute la pièce donnent (``sold_plot``)."""
    facts: list[EvidenceFact] = []
    texts = page_texts(pages)
    for page_number, text in texts:
        if not text:
            continue
        facts.extend(_surface_facts(text, page_number))
        facts.extend(_sale_date_facts(text, page_number))
        facts.extend(_property_type_facts(text, page_number))
        facts.extend(_address_facts(text, page_number))
        facts.extend(_rooms_facts(text, page_number))
        facts.extend(_occupancy_facts(text, page_number))
        facts.extend(_starting_price_facts(text, page_number))
        facts.extend(_diagnostic_facts(text, page_number))
        facts.extend(_visit_facts(text, page_number))
    if land is not None:
        display = f"{land.value} m²"
        facts.append(
            EvidenceFact(
                "land_surface_m2", float(land.value), display, land.evidence[:1000], 0.88, land.page, "m2",
                from_contenances=True,
            )  # fmt: skip
        )
    if _only_an_annex_type(facts) and any(_BUILDING_WORD_RE.search(text) for _page, text in texts):
        facts = [fact for fact in facts if fact.fact_key != "property_type"]
    return deduplicate_facts(facts)


def page_texts(pages: list[dict[str, object]]) -> list[tuple[int, str]]:
    return [(int(page.get("page") or 1), clean_text(page.get("text")) or "") for page in pages]


def _only_an_annex_type(facts: list[EvidenceFact]) -> bool:
    """Seul type lu : un terrain, un local ou un garage. À côté de « l'immeuble », c'en est le sol ou une partie."""
    types = {fact.value for fact in facts if fact.fact_key == "property_type"}
    return len(types) == 1 and types <= {"land", "commercial", "parking"}


def _surface_facts(text: str, page: int) -> list[EvidenceFact]:
    facts: list[EvidenceFact] = []
    patterns = (
        ("land_surface_m2", r"(?:terrain|parcelle|contenance)[^\d]{0,45}(\d{1,8}(?:[.,]\d{1,2})?)\s*m(?:²|2)\b", 0.88),
        ("surface_m2", r"(?:surface(?:\s+(?:habitable|carrez|privative|utile))?)[^\d]{0,45}(\d{1,6}(?:[.,]\d{1,2})?)\s*m(?:²|2)\b", 0.9),
    )
    for fact_key, pattern, confidence in patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            value = float(match.group(1).replace(",", "."))
            if value <= 0:
                continue
            facts.append(
                EvidenceFact(
                    fact_key=fact_key,
                    value=value,
                    display_value=f"{value:g} m²",
                    evidence_excerpt=_excerpt(text, match.start()),
                    confidence=confidence,
                    source_page=page,
                    unit="m2",
                )
            )
    return facts


def _sale_date_facts(text: str, page: int) -> list[EvidenceFact]:
    pattern = (
        r"(?:date\s+(?:de\s+)?(?:la\s+)?vente|audience\s+d['’]adjudication|date\s+d['’]adjudication)"
        r"[^\d]{0,35}(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b"
    )
    facts: list[EvidenceFact] = []
    for match in re.finditer(pattern, text, re.IGNORECASE):
        day, month, year = (int(value) for value in match.groups())
        try:
            sale_date = datetime(year, month, day).date().isoformat()
        except ValueError:
            continue
        verdict = orientation_verdict(text, match.start(1), match.end())
        if verdict == "orientation":
            continue
        reasons = ("orientation_hearing_nearby",) if verdict == "doubt" else ()
        if POSTPONEMENT_RE.search(_sentence_around(text, match.start(), match.end())):
            reasons = (*reasons, "postponement")
        facts.append(
            EvidenceFact(
                "sale_date",
                sale_date,
                sale_date,
                _excerpt(text, match.start()),
                0.9,
                page,
                review_reasons=reasons,
            )
        )
    return facts


def _property_type_facts(text: str, page: int) -> list[EvidenceFact]:
    patterns = (
        ("commercial", r"\b(?:local|fonds? de commerce|commerce|boutique)\b"),
        ("apartment", r"\b(?:appartement|studio|duplex|triplex|T[1-5])\b"),
        ("house", r"\b(?:maison|villa|pavillon)\b"),
        ("building", r"\b(?:immeuble|bâtiment|batiment)\b"),
        ("land", r"\b(?:terrain|parcelle)\b"),
        ("parking", r"\b(?:parking|stationnement|garage)\b"),
    )
    facts: list[EvidenceFact] = []
    for value, pattern in patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            if match.group().casefold() == "immeuble" and not building_word_states_the_type(text, *match.span()):
                continue
            facts.append(
                EvidenceFact(
                    "property_type",
                    value,
                    value,
                    _excerpt(text, match.start()),
                    0.78,
                    page,
                )
            )
    return facts


def _address_facts(text: str, page: int) -> list[EvidenceFact]:
    pattern = (
        r"(?:adresse|situé(?:e)?|sis(?:e)?)\s*[:\-]?\s*"
        r"(\d{1,5}(?:\s*(?:bis|ter|quater))?\s+(?:rue|avenue|av\.?|boulevard|bd\.?|chemin|route|impasse|allée|allee|place|quai|cours|faubourg|passage|square|voie)\b[^\n;|]{2,160}?)"
        r"(?=\.\s+(?:date|surface|mise|diagnostic|dpe|visite)\b|$)"
    )
    facts: list[EvidenceFact] = []
    for match in re.finditer(pattern, text, re.IGNORECASE):
        value = clean_text(match.group(1))
        if value:
            facts.append(EvidenceFact("address", value, value, _excerpt(text, match.start()), 0.72, page))
    return facts


def _rooms_facts(text: str, page: int) -> list[EvidenceFact]:
    facts: list[EvidenceFact] = []
    for match in re.finditer(r"(?<!\d)(\d{1,2})(?!\d)\s+pi[eè]ces?\b", text, re.IGNORECASE):
        value = int(match.group(1))
        if 1 <= value <= 100:
            facts.append(EvidenceFact("rooms_count", value, f"{value} pièce(s)", _excerpt(text, match.start()), 0.86, page))
    return facts


_NEIGHBOURS_AFTER_RE = re.compile(r"\s+d(?:es?|u)\s+[^.;,]{0,40}?\bvoisin", re.IGNORECASE)
# Formes lues avant l'élargissement (relectures de la PR #601) : leur valeur est toujours gardée, comme avant, car une
# valeur des règles sert de valeur contraire (elle bloque la publication d'une autre valeur de la pièce). Les filtres
# ci-dessous ne portent que sur les formes accordées ajoutées (« libres », « occupés », « louée », « locataires »).
_MAIN_FORM_RE = re.compile(
    r"libre de toute occupation|libre|vacant|inoccup[eé]|lou[eé]|location|bail en cours|locataire|squat"
    r"|occupant sans droit ni titre|occup[eé]|occup[eé]\s+par\s+(?:le|la|les)\s+propri[eé]taire",
    re.IGNORECASE,
)
# État révolu dans la phrase (« les anciens locataires ont quitté les lieux », « étaient occupés », « locataires
# successifs », « ont donné congé ») : aucune valeur pour une forme accordée.
_PAST_SENTENCE_RE = re.compile(
    r"\banci(?:en|enne)s?\b|\b[ée]tai(?:t|ent)\b|\b(?:ont|a)\s+quitt|\bsuccessi(?:f|fs|ve|ves)\b|\bdonn[ée]\s+cong",
    re.IGNORECASE,
)
# Les formes accordées (« libres », « occupés », « louée », « locataires ») ne comptent qu'après le nom d'un bien dans la
# phrase (« les honoraires … sont libres » ne dit rien du bien).
_PROPERTY_SUBJECT_RE = re.compile(
    r"\b(?:biens?|lieux|logements?|maisons?|appartements?|local|locaux|immeubles?|pavillons?|studios?|villas?"
    r"|chambres?|garages?|parkings?|box|terrains?|parcelles?|lots?)\b",
    re.IGNORECASE,
)


def _agreed_form_skipped(text: str, match: re.Match[str], value: str, sentence_start: int) -> bool:
    """Forme accordée sans valeur : au passé, sans nom de bien avant elle, dans une phrase qui doute, « libres de toute
    sûreté », niée ou au futur juste avant elle, ou locataires d'un bien voisin (mêmes règles que le validateur de l'IA,
    ``information_agent_occupancy_reading``)."""
    sentence = text[sentence_start : _sentence_bounds(text, match.start(), match.end())[1]]
    before = text[max(0, match.start() - 60) : match.start()]
    return bool(
        _PAST_SENTENCE_RE.search(sentence)
        or not _PROPERTY_SUBJECT_RE.search(text, sentence_start, match.start())
        or doubtful(sentence)
        or (match.group().casefold().startswith("libre") and not_about_occupancy(text, match.end()))
        or NEGATION_JUST_BEFORE_RE.search(before)
        or FUTURE_JUST_BEFORE_RE.search(before)
        or (value == "rented" and _NEIGHBOURS_AFTER_RE.match(text, match.end()))
    )


def _occupancy_facts(text: str, page: int) -> list[EvidenceFact]:
    # Qui occupe et pourquoi ne s'affichent jamais (la fiche dit libre, occupé ou loué) : « occupé par le
    # propriétaire » et « squatté » se lisent « occupé ». Féminin et pluriel compris (relecture de la PR #601) : une
    # valeur contraire des règles (« les lieux sont occupés ») bloque la publication d'une autre valeur de la pièce.
    owner_pattern = r"\boccup[eé](?:e|s|es)?\s+par\s+(?:le|la|les)\s+propri[eé]taire"
    plain_occupied_pattern = r"\boccup[eé](?:e|s|es)?\b"
    patterns = (
        ("vacant", r"\b(?:libres? de toute occupation|libres?|vacant(?:e|s|es)?|inoccup[eé](?:e|s|es)?)\b"),
        ("rented", r"\b(?:lou[eé](?:e|s|es)?|location|bail en cours|locataires?)\b"),
        ("occupied", owner_pattern),
        ("occupied", r"\b(?:squat|occupant sans droit ni titre)\b"),
        ("occupied", plain_occupied_pattern),
    )
    labels = {
        "vacant": "Libre / vacant",
        "rented": "Loué",
        "occupied": "Occupé",
    }
    owner_spans = [match.span() for match in re.finditer(owner_pattern, text, re.IGNORECASE)]
    facts: list[EvidenceFact] = []
    for value, pattern in patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            # Clause type d'un cahier (« si l'immeuble est loué, par la perception des loyers », « aux différents
            # locataires ») : elle parle de tout bien, jamais de celui-ci (``occupancy_statements``).
            sentence_start, sentence_end = _sentence_bounds(text, match.start(), match.end())
            sentence = text[sentence_start:sentence_end]
            if is_template_clause(sentence) or is_standard_clause(sentence):
                continue
            # « n'est pas libre de location » : jamais « libre » ; « location » garde sa valeur « loué ». Les autres mots
            # niés (« plus vacant ») gardent leur valeur contraire (``_MAIN_FORM_RE``).
            if match.group().casefold().startswith("libre") and NEGATION_JUST_BEFORE_RE.search(
                text[sentence_start : match.start()]
            ):
                continue
            if not _MAIN_FORM_RE.fullmatch(match.group()) and _agreed_form_skipped(text, match, value, sentence_start):
                continue
            if pattern == plain_occupied_pattern and any(
                start <= match.start() < end or start < match.end() <= end
                for start, end in owner_spans
            ):
                continue
            facts.append(
                EvidenceFact(
                    "occupancy_status",
                    value,
                    labels[value],
                    _excerpt(text, match.start()),
                    0.82,
                    page,
                )
            )
    return facts


def _starting_price_facts(text: str, page: int) -> list[EvidenceFact]:
    pattern = r"mise\s+[àa]\s+prix[^\d]{0,30}(\d{1,3}(?:[ .\u202f]\d{3})*(?:[.,]\d{1,2})?)\s*(?:€|euros?)"
    facts: list[EvidenceFact] = []
    for match in re.finditer(pattern, text, re.IGNORECASE):
        # Garantie ou consignation (« caution … 10 % du montant de la mise à prix, avec un minimum de 3 000 euros ») :
        # mêmes garde-fous que la lecture des annonces (``pdf_starting_price``) : début de la phrase, et proposition
        # qui porte le montant (« mise à prix de 85 000 euros, l'enchérisseur remettant un chèque de banque » est la
        # mise à prix).
        start, end = _sentence_bounds(text, match.start(), match.end())
        clause_start = max(start, text.rfind(",", start, match.start(1)) + 1)
        clause_ends = [position for position in (text.find(",", match.end()), end) if 0 <= position <= end]
        clause = text[clause_start : min(clause_ends)]
        if (
            foreign_price_lead(text[start : match.start()])
            or deposit_price_context(clause)
            or debt_price_lead(text[match.start() : match.start(1)])
        ):
            continue
        raw = re.sub(r"[ .\u202f]", "", match.group(1)).replace(",", ".")
        value = float(raw)
        if not STARTING_PRICE_EUR_RANGE[0] <= value <= STARTING_PRICE_EUR_RANGE[1]:
            continue
        facts.append(
            EvidenceFact(
                "starting_price_eur",
                value,
                f"{value:,.0f} €".replace(",", " "),
                _excerpt(text, match.start()),
                0.94,
                page,
                "EUR",
            )
        )
    return facts


def _sentence_bounds(text: str, start: int, end: int) -> tuple[int, int]:
    """La phrase du passage ``start``-``end`` : du point ou point-virgule qui la précède au suivant."""
    begin = max(text.rfind(".", 0, start), text.rfind(";", 0, start)) + 1
    ends = [position for position in (text.find(". ", end), text.find(";", end)) if position >= 0]
    return begin, min(ends, default=len(text))


def _sentence_around(text: str, start: int, end: int) -> str:
    """Sa phrase, au plus 300 caractères de chaque côté (un tableau sans ponctuation n'est qu'une longue phrase)."""
    begin, finish = _sentence_bounds(text, start, end)
    return text[max(begin, start - 300) : min(finish, end + 300)]


def _diagnostic_facts(text: str, page: int) -> list[EvidenceFact]:
    facts: list[EvidenceFact] = []
    pattern = r"(?:DPE|diagnostic de performance [ée]nerg[ée]tique)[^A-G]{0,30}([A-G])\b"
    for match in re.finditer(pattern, text, re.IGNORECASE):
        value = match.group(1).upper()
        facts.append(EvidenceFact("energy_diagnostics", value, f"DPE {value}", _excerpt(text, match.start()), 0.88, page))
    return facts


_VISIT_RE = re.compile(r"\bvisites?\b.{0,180}", re.IGNORECASE)


def _visit_facts(text: str, page: int) -> list[EvidenceFact]:
    facts: list[EvidenceFact] = []
    position = 0
    while match := _VISIT_RE.search(text, position):
        position = match.end()
        if is_visit_template_clause(_sentence_around(text, match.start(), match.start() + len("visite"))):
            position = _sentence_bounds(text, match.start(), match.start() + len("visite"))[1]
            continue
        excerpt = _excerpt(text, match.start(), radius=220)
        facts.append(EvidenceFact("visit_information", excerpt, excerpt[:500], excerpt, 0.72, page))
    return facts


def deduplicate_facts(facts: list[EvidenceFact]) -> list[EvidenceFact]:
    unique: dict[tuple[str, str], EvidenceFact] = {}
    for fact in facts:
        key = (fact.fact_key, str(fact.value).strip().lower())
        current = unique.get(key)
        # La lecture par l'IA l'emporte sur les règles pour la même valeur (elle porte le contrôle de la
        # phrase) ; sinon, la confiance la plus haute.
        if current is None or (
            fact.extraction_method.startswith("semantic") != current.extraction_method.startswith("semantic")
            and fact.extraction_method.startswith("semantic")
        ):
            kept = fact
        elif current.extraction_method.startswith("semantic") and not fact.extraction_method.startswith("semantic"):
            kept = current
        elif fact.confidence > current.confidence:
            kept = fact
        else:
            kept = current
        # Un motif de relecture posé sur l'une des occurrences reste sur le fait gardé : la même valeur
        # trouvée ailleurs ne la rend pas nette.
        reasons = tuple(dict.fromkeys([*(current.review_reasons if current else ()), *fact.review_reasons]))
        unique[key] = replace(kept, review_reasons=reasons) if reasons != kept.review_reasons else kept
    return _bounded_facts(list(unique.values()))


# Faits gardés d'une pièce (``extracted_facts``, borné en taille en base).
MAX_FACTS = 30


def _bounded_facts(facts: list[EvidenceFact]) -> list[EvidenceFact]:
    """Au plus ``MAX_FACTS`` faits, dans l'ordre. Au-delà de la borne, les deux premières valeurs de chaque clé restent
    d'abord : une valeur contraire ne disparaît jamais derrière la borne, et une clé à plusieurs valeurs reste écartée
    des candidats (``candidate_facts_for_insertion``), même après une lecture en plusieurs passages ou fenêtres. Dix
    clés au plus : vingt places au plus."""
    if len(facts) <= MAX_FACTS:
        return facts
    kept: set[int] = set()
    per_key: dict[str, int] = {}
    for index, fact in enumerate(facts):
        if per_key.get(fact.fact_key, 0) < 2:
            kept.add(index)
            per_key[fact.fact_key] = per_key.get(fact.fact_key, 0) + 1
    for index in range(len(facts)):
        if len(kept) >= MAX_FACTS:
            break
        kept.add(index)
    return [fact for index, fact in enumerate(facts) if index in kept]


def _excerpt(text: str, position: int, *, radius: int = 160) -> str:
    start = max(0, position - radius)
    end = min(len(text), position + radius)
    return (clean_text(text[start:end]) or "")[:1000]
