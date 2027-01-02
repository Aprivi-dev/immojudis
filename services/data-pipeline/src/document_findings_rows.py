"""Ce qui est gardé d'un verdict : la colonne ``findings`` qu'écrit ``src.document_findings_pass``.

Les noms sont filtrés une seconde fois, sur la phrase entière, l'élément et l'endroit. Une phrase qui parle d'une personne
n'est pas gardée : l'état, la pièce et la page restent (``quote_withheld``). ``detail`` vient d'une règle qui lit la citation,
jamais du modèle ; au moindre doute il est vide. La base refuse toute autre forme ou valeur (migration 20270108000100).
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from src.document_findings import ABSENT, LISTING_INDEX, OTHER, PRESENT, TO_CHECK, Opinion, Verdict, folded
from src.document_findings_checks import NEGATION, energy_class
from src.document_model_exchange import NAME_REMOVED, without_names
from src.enrichment.display_evidence import PUBLIC_EMAIL, PUBLIC_PHONE

MAX_PROOFS = 2
# Une phrase plus longue est souvent un tableau entier : la citation seule est gardée.
_MAX_SENTENCE_CHARS = 400
_MAX_LABEL_CHARS = 120
_DOCUMENT_TYPE = re.compile(r"[a-z0-9_]{1,40}")

# --- détail lu dans la citation --------------------------------------------------------------------------------------

# Par sujet, la première règle qui se lit donne le détail : la plus grave d'abord.
_SEVERITY = {
    "amiante": (
        ("degraded", r"\bac2\b|score 3|(?<!non )degrade"),
        ("monitoring", r"\bac1\b|score 2"),
        ("good_condition", r"non degrade|bon etat|evaluation periodique|\bep\b|score 1"),
    ),
    "plomb": (
        ("class_3", r"classe 3 ?: ?[1-9]|classe 3(?! ?:)|(?<!non )degrades? contenant"),
        ("class_2", r"classe 2 ?: ?[1-9]|classe 2(?! ?:)|etat d'usage"),
        ("class_1", r"classe 1 ?: ?[1-9]|classe 1(?! ?:)|non degrade"),
    ),
    "electricite": (("danger", r"\bdanger"),),
    "gaz": (("immediate_danger", r"\bdgi\b|danger grave"), ("a2", r"\ba2\b"), ("a1", r"\ba1\b")),
    "assainissement": (
        ("danger", r"\bdanger|risque environnemental"),
        ("non_compliant", r"non[- ]conforme"),
        ("defects", r"\bdefaut"),
    ),
    "desordres": (("severe", r"affaiss|effondr|traversante|\betais?\b|\bruine|gros travaux|infiltration"),),
    "inondation": (("red_zone", r"zone rouge"), ("blue_zone", r"zone bleue")),
}
# Des qualités qui s'excluent : deux à la fois dans une citation, et aucune n'est retenue.
_ONE_OF = {
    "occupation": (
        ("without_title", r"sans (?:droit ni )?titre|\bsquat"),
        ("rented", r"\blouee?s?\b|\blocataires?\b|\bbail\b"),
        ("owner", r"(?:occupe\w*|habite\w*) par (?:le |la |les |l'|son |ses )?(?:co-?)?(?:proprietaire|saisi|debiteur|partie saisie)"),
    ),
    "copropriete": (
        ("administrator", r"administrateur provisoire"),
        ("works_voted", r"(?:travaux|ravalement|refection)[^.;]{0,60}\bvote|\bvote\w*[^.;]{0,60}(?:travaux|ravalement|refection)"),
        ("procedure", r"\bprocedure|\bassign|\binstance\b|\bproces\b"),
        ("building_arrears", r"(?:impaye|arriere|dette|debiteur)[^.;]{0,60}(?:copropriete|immeuble|syndicat|coproprietaires)"),
        ("lot_arrears", r"(?:compte|charges?|arriere|solde)[^.;]{0,60}(?:du lot|du saisi|du vendeur|du coproprietaire)\b"),
    ),
    "servitude": (
        ("burden", r"\bgrev|fonds servant|\bsouffr|\bsupporte"),
        ("benefit", r"\bbenefici|fonds dominant"),
    ),
}  # fmt: skip
_OCCUPIED = re.compile(r"\boccup|\bhabit")
_FREE = re.compile(r"\blibres?\b|\binoccupe|\bvides?\b|\bvacant")
_ARREARS = re.compile(r"impaye|arriere|\bdette|\bdebit|\bsolde|\bdoit\b|\bdues?\b")


def _detail(subject: str, state: str, quote: str) -> str | None:
    """Valeur fermée par sujet, seulement si la citation l'écrit."""
    text = folded(quote)
    if state != PRESENT:
        return "free" if subject == "occupation" and _FREE.search(text) else None
    affirmed = NEGATION.sub(" ", text)
    for value, sign in _SEVERITY.get(subject, ()):
        if re.search(sign, affirmed):
            return value
    values = {value for value, sign in _ONE_OF.get(subject, ()) if re.search(sign, _without_denied_lease(text))}
    if len(values) == 1:
        return values.pop()
    return "occupied" if subject == "occupation" and _OCCUPIED.search(text) else None


def _without_denied_lease(text: str) -> str:
    """« Occupé par le propriétaire, sans bail » n'est pas loué."""
    return re.sub(r"\b(?:sans|aucun|pas de|ni|ancien(?:ne)?s?) (?:bail|locataires?)\b", " ", text)


# --- personnes -------------------------------------------------------------------------------------------------------

# Une personne désignée, ou ce qu'une fiche ne dit d'aucune : famille, santé, protection, ressources, origine, condamnation.
_PERSON = re.compile(
    r"\b(?:monsieur|madame|mademoiselle|messieurs|mesdames|consorts|epou(?:x|se)|conjoint|concubin|compagn(?:on|e)\b|veu(?:f|ve)\b"
    r"|divorce|celibataire|enfants?\b|(?:son|sa|ses|leurs?|le|un) (?:fils|fille|pere|mere|famille)|heriti|decede|deces"
    r"|nee? (?:le|a)\b|agee? de|tutelle|curatelle|handicap|malad|hospitalis|invalidite|retraite|chomage|rsa\b|revenus|salaire"
    r"|nationalite|condamn\w* (?:a (?:payer|verser|une)|pour)|incarcer|son identite|un (?:homme|particulier)\b"
    r"|une (?:femme|dame|personne)\b)"
)
_CIVILITY = re.compile(r"\b(?:MM?\.|Mmes?|Mlles?)(?=\s)")


def _speaks_of_a_person(text: str) -> bool:
    return bool(
        NAME_REMOVED in text
        or _PERSON.search(folded(text))
        or _CIVILITY.search(text)
        or PUBLIC_EMAIL.search(text)
        or PUBLIC_PHONE.search(text)
        or without_names(text) != text
    )


def _is_withheld(opinion: Opinion) -> bool:
    """La dette d'un copropriétaire est celle d'une personne, même sans son nom ; celle de l'immeuble se dit."""
    if _speaks_of_a_person(opinion.sentence):
        return True
    return (
        opinion.subject == "copropriete"
        and opinion.state != ABSENT
        and bool(_ARREARS.search(folded(opinion.sentence)))
        and _detail(opinion.subject, PRESENT, opinion.sentence) != "building_arrears"
    )


# --- forme gardée ----------------------------------------------------------------------------------------------------


def findings_payload(verdicts: Mapping[str, Verdict]) -> list[dict[str, Any]]:
    return [_finding(subject, verdict) for subject, verdict in verdicts.items()]


def _detail_of(subject: str, state: str, best: Opinion | None) -> str | None:
    if best is None or state == TO_CHECK:
        return None
    if subject != "dpe":
        return _detail(subject, state, best.quote)
    letter = energy_class(best.element or "", best.quote)
    return letter if letter and (letter in "FG") == (state == PRESENT) else None


def _finding(subject: str, verdict: Verdict) -> dict[str, Any]:
    proofs = _distinct(verdict.proofs)[:MAX_PROOFS]
    best = proofs[0] if proofs else None
    return {
        "subject": subject,
        "state": verdict.state,
        # Le modèle a parlé de contradiction sans en montrer les deux côtés.
        "reason": "doubt" if verdict.reason == "contradiction" and len(proofs) < 2 else verdict.reason,
        "detail": _detail_of(subject, verdict.state, best),
        "scope": "common_areas" if best and best.in_common_areas else "property",
        "proofs": [_proof(proof) for proof in proofs],
    }


def _distinct(proofs: Sequence[Opinion]) -> list[Opinion]:
    """Une phrase reprise d'un paquet au suivant, ou citée deux fois, n'est qu'une preuve."""
    kept: dict[tuple[int, int, str], Opinion] = {}
    for proof in proofs:
        kept.setdefault((proof.page.piece.index, proof.page.number, proof.sentence), proof)
    return list(kept.values())


def _proof(opinion: Opinion) -> dict[str, Any]:
    piece = opinion.page.piece
    withheld = _is_withheld(opinion)
    is_listing = piece.index == LISTING_INDEX
    return {
        "element": _kept(opinion.element),
        "place": _kept(opinion.place),
        "quote": None if withheld else _shown(opinion),
        "quote_withheld": withheld,
        "document_index": None if is_listing else piece.index,
        "document_type": piece.document_type if _DOCUMENT_TYPE.fullmatch(piece.document_type) else OTHER,
        "document_label": without_names(piece.label or "").strip()[:_MAX_LABEL_CHARS].rstrip() or None,
        "document_url": piece.url if re.match(r"https?://", piece.url or "") else None,
        "page": None if is_listing else opinion.page.number,
        "document_date": piece.date,
    }


def _shown(opinion: Opinion) -> str:
    sentence, quote = (" ".join(text.split()) for text in (opinion.sentence, opinion.quote))
    return sentence if len(sentence) <= _MAX_SENTENCE_CHARS else quote


def _kept(text: str | None) -> str | None:
    return None if text is None or _speaks_of_a_person(text) else text
