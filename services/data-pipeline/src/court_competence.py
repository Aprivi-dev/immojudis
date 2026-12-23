from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from src.commune_insee import commune_codes, stored_geocode_rejection_reason
from src.config import RAW_DIR
from src.models import AuctionSale
from src.official_sources.justice_open_data import (
    JUSTICE_COMPETENCES_DATASET_URL,
    JUSTICE_OPEN_DATA_SOURCE_NAME,
    JusticeOpenDataSchemaError,
    parse_justice_competences_csv,
    parse_justice_structures_csv,
    validate_justice_competence_semantics,
)
from src.sha256_digest import is_lowercase_sha256
from src.text_folding import ascii_alnum_words, strip_accents

LOGGER = logging.getLogger(__name__)
COURT_ASSIGNMENT_SCHEMA_VERSION = "justice_competent_court_assignment_v1"
COURT_ASSIGNMENT_METHOD = "justice_competence_insee_exact"
COURT_LABEL_ASSIGNMENT_SCHEMA_VERSION = "justice_court_label_assignment_v1"
COURT_LABEL_ASSIGNMENT_METHOD = "tribunal_label_exact"
_INSEE_CODE_RE = re.compile(r"^(?:\d{5}|2[AB]\d{3})$")
# Mirrors app_private.tribunal_label_court_key() in
# supabase/migrations/20261014100000_tribunal_history_outcome_graph.sql: the
# label must name a judicial court explicitly; a bare city never resolves.
_COURT_LABEL_PREFIX_RE = re.compile(
    r"^(?:tribunal judiciaire|tribunal de grande instance|tgi|tj)(?: (?:de|du|des|d))? (.+)$"
)

# Suffixe « (Département) » que Licitor ajoute au tribunal : « Tribunal Judiciaire d'Arras (Pas de Calais) ».
_TRAILING_PARENTHESES_RE = re.compile(r"(?:\s*\([^()]*\))+\s*$")
_COURT_PREFIX = r"(?:tribunal judiciaire|tribunal de grande instance|tgi|tj)"
_REPEATED_COURT_PREFIX_RE = re.compile(rf"^({_COURT_PREFIX})(?: {_COURT_PREFIX})+\b")
_ABBREVIATED_SAINT = {"st": "saint", "ste": "sainte"}
# Variante usuelle d'un tribunal -> clé du référentiel (« Briey » est le TJ de Val-de-Briey, « Toulouse Site
# Deville » le TJ de Toulouse : Deville est le site du tribunal où se tiennent les audiences d'adjudication).
COURT_LABEL_KEY_ALIASES = {"briey": "val de briey", "toulouse site deville": "toulouse"}

_DEFAULT_COMPETENCES_PATH = (
    RAW_DIR / "outcome_sources" / "justice_courts" / "resource-e2a1941b-observed-competences.csv"
)
_DEFAULT_STRUCTURES_PATH = RAW_DIR / "outcome_sources" / "justice_courts" / "2026-domaine-juridique-adresse.csv"

# Preserve the application codes already referenced by filters, lawyers and
# historical rows. Every other court receives a stable Ministry-SRJ code.
_LEGACY_CODE_BY_COURT = {
    "tribunal judiciaire de agen": "agen",
    "tribunal judiciaire d agen": "agen",
    "tribunal judiciaire de bayonne": "bayonne",
    "tribunal judiciaire de bergerac": "bergerac",
    "tribunal judiciaire de bordeaux": "bordeaux",
    "tribunal judiciaire de dax": "dax",
    "tribunal judiciaire de libourne": "libourne",
    "tribunal judiciaire de marmande": "marmande",
    "tribunal judiciaire de mont de marsan": "mont_de_marsan",
    "tribunal judiciaire de pau": "pau",
    "tribunal judiciaire de perigueux": "perigueux",
}


@dataclass(frozen=True)
class CompetentCourtAssignment:
    insee_code: str
    commune_name: str
    court_code: str
    court_name: str
    official_court_name: str
    court_origin_code: str
    court_srj_code: str
    court_department: str
    court_city: str
    reference_sha256: str
    court_address: str = ""
    court_postal_code: str = ""
    court_phone: str | None = None
    court_email: str | None = None

    def evidence(self) -> dict[str, object]:
        return {
            "schema_version": COURT_ASSIGNMENT_SCHEMA_VERSION,
            "status": "verified",
            "mapping_method": COURT_ASSIGNMENT_METHOD,
            "insee_code": self.insee_code,
            "commune_name": self.commune_name,
            "court_code": self.court_code,
            "court_name": self.court_name,
            "official_court_name": self.official_court_name,
            "court_origin_code": self.court_origin_code,
            "court_srj_code": self.court_srj_code,
            "court_department": self.court_department,
            "court_city": self.court_city,
            "court_address": self.court_address,
            "court_postal_code": self.court_postal_code,
            "court_phone": self.court_phone,
            "court_email": self.court_email,
            "reference_sha256": self.reference_sha256,
            "source_name": JUSTICE_OPEN_DATA_SOURCE_NAME,
            "source_url": JUSTICE_COMPETENCES_DATASET_URL,
        }

    def tribunal_reference_row(self) -> dict[str, object]:
        return {
            "code": self.court_code,
            "canonical_name": self.court_name,
            "department": self.court_department,
            "city": self.court_city,
            "aliases": [self.official_court_name, self.court_name],
        }

    def official_court(self) -> OfficialCourt:
        return OfficialCourt(
            court_code=self.court_code,
            court_name=self.court_name,
            official_court_name=self.official_court_name,
            court_origin_code=self.court_origin_code,
            court_srj_code=self.court_srj_code,
            court_department=self.court_department,
            court_city=self.court_city,
        )


@dataclass(frozen=True)
class OfficialCourt:
    """A tribunal judiciaire of the national Justice registry, without any commune."""

    court_code: str
    court_name: str
    official_court_name: str
    court_origin_code: str
    court_srj_code: str
    court_department: str
    court_city: str

    def label_evidence(self, source_label: str) -> dict[str, object]:
        """Evidence that an explicit source label, not a location, named this court."""
        return {
            "schema_version": COURT_LABEL_ASSIGNMENT_SCHEMA_VERSION,
            "status": "label_exact",
            "mapping_method": COURT_LABEL_ASSIGNMENT_METHOD,
            "source_label": source_label,
            "label_key": tribunal_label_court_key(source_label),
            "court_code": self.court_code,
            "court_name": self.court_name,
            "official_court_name": self.official_court_name,
            "court_origin_code": self.court_origin_code,
            "court_srj_code": self.court_srj_code,
            "court_department": self.court_department,
            "court_city": self.court_city,
            "source_name": JUSTICE_OPEN_DATA_SOURCE_NAME,
            "source_url": JUSTICE_COMPETENCES_DATASET_URL,
        }


class OfficialCourtLabelIndex:
    """Exact, unique label → court lookup over the whole national registry."""

    def __init__(self, courts: list[OfficialCourt]) -> None:
        codes_by_key: dict[str, set[str]] = {}
        self._courts: dict[str, OfficialCourt] = {}
        for court in courts:
            self._courts.setdefault(court.court_code, court)
            for label in (court.court_name, court.official_court_name):
                key = tribunal_label_court_key(label)
                if key:
                    # Le référentiel écrit « St Gaudens » : « Saint Gaudens » (et « St-Gaudens ») doit le retrouver,
                    # les libellés de la source étant nettoyés vers la forme « saint » (court_label_variants).
                    for variant in {key, _expand_saint_abbreviations(key)}:
                        codes_by_key.setdefault(variant, set()).add(court.court_code)
        # An ambiguous key (two courts) is dropped instead of picking one.
        self._code_by_key = {key: next(iter(codes)) for key, codes in codes_by_key.items() if len(codes) == 1}

    def resolve(self, label: object) -> OfficialCourt | None:
        # Le libellé tel quel d'abord, puis nettoyé (« (Département) », préfixe répété, St, alias).
        for variant in court_label_variants(label):
            key = tribunal_label_court_key(variant)
            code = self._code_by_key.get(key) if key else None
            if code:
                return self._courts.get(code)
        return None


def _expand_saint_abbreviations(key: str) -> str:
    return " ".join(_ABBREVIATED_SAINT.get(word, word) for word in key.split())


def tribunal_label_court_key(label: object) -> str | None:
    """Return the court part of an explicit TJ/TGI label, or ``None``.

    ``"Tribunal judiciaire d'Évry-Courcouronnes"`` and ``"TJ Evry Courcouronnes"``
    share the key ``"evry courcouronnes"``; ``"Marseille"`` (no court prefix)
    returns ``None`` so a commune can never be mistaken for a court.
    """

    fingerprint = _fingerprint(label)
    match = _COURT_LABEL_PREFIX_RE.fullmatch(fingerprint)
    return match.group(1) if match else None


def court_label_variants(label: object) -> list[str]:
    """Le libellé, puis sa forme nettoyée si elle diffère.

    Retire le suffixe « (Département) », les préfixes répétés (« TJ Tribunal judiciaire du Mans »), les
    abréviations « St » / « Ste » et applique les variantes connues (``COURT_LABEL_KEY_ALIASES``). Un libellé
    sans préfixe de tribunal (« Marseille ») n'a pas de forme nettoyée : une commune n'est jamais un tribunal.
    """

    variants = [label]
    text = _TRAILING_PARENTHESES_RE.sub("", str(label or ""))
    fingerprint = _REPEATED_COURT_PREFIX_RE.sub(r"\1", _fingerprint(text))
    fingerprint = " ".join(_ABBREVIATED_SAINT.get(word, word) for word in fingerprint.split())
    match = _COURT_LABEL_PREFIX_RE.fullmatch(fingerprint)
    if match:
        cleaned = f"tj {COURT_LABEL_KEY_ALIASES.get(match.group(1), match.group(1))}"
        if cleaned != _fingerprint(label):
            variants.append(cleaned)
    return variants


class CourtCompetenceReference:
    def __init__(
        self,
        competences_path: str | Path,
        structures_path: str | Path,
    ) -> None:
        competences = parse_justice_competences_csv(competences_path)
        validate_justice_competence_semantics(competences)
        structures = parse_justice_structures_csv(structures_path)

        structure_by_reference = {
            (str(row["origin_code"]), str(row["srj_code"])): row
            for row in structures.records
            if row.get("structure_type_code") == "TGI"
        }
        assignments: dict[str, CompetentCourtAssignment] = {}
        for row in competences.records:
            reference = (str(row["tj_origin_code"]), str(row["tj_srj_code"]))
            structure = structure_by_reference.get(reference)
            if structure is None or not _court_names_compatible(structure.get("name"), row.get("tj_name")):
                raise JusticeOpenDataSchemaError(
                    "territorial competence court does not match the Justice structure registry"
                )

            insee_code = str(row["insee_code"]).upper()
            official_name = str(row["tj_name"])
            court_name = _short_court_name(official_name)
            court_code = _LEGACY_CODE_BY_COURT.get(
                _fingerprint(official_name),
                f"justice_tj_{reference[0]}_{reference[1]}",
            )
            assignments[insee_code] = CompetentCourtAssignment(
                insee_code=insee_code,
                commune_name=str(row["commune_name"]),
                court_code=court_code,
                court_name=court_name,
                official_court_name=official_name,
                court_origin_code=reference[0],
                court_srj_code=reference[1],
                court_department=_department_from_insee(str(structure["insee_code"])),
                court_city=_court_city(official_name, str(structure.get("routing_line") or "")),
                reference_sha256=str(row["canonical_hash"]),
                court_address=str(structure.get("full_address") or ""),
                court_postal_code=str(structure.get("postal_code") or ""),
                court_phone=str(structure["phone"]) if structure.get("phone") else None,
                court_email=str(structure["email"]) if structure.get("email") else None,
            )
        self._assignments = assignments
        self._label_index = OfficialCourtLabelIndex(
            [assignment.official_court() for assignment in assignments.values()]
        )

    def resolve(self, insee_code: str) -> CompetentCourtAssignment | None:
        cleaned = insee_code.strip().upper()
        if not _INSEE_CODE_RE.fullmatch(cleaned):
            return None
        assignment = self._assignments.get(cleaned)
        if assignment is not None:
            return assignment
        # Paris, Lyon et Marseille : la BAN donne l'arrondissement, le référentiel peut ne lister que la commune.
        codes = commune_codes(cleaned)
        return self._assignments.get(codes[0]) if codes is not None else None

    def resolve_label(self, label: object) -> OfficialCourt | None:
        return self._label_index.resolve(label)


def resolve_competent_court(insee_code: str | None) -> CompetentCourtAssignment | None:
    """Tribunal compétent pour le code commune vérifié de la vente (``verified_sale_insee_code``)."""
    if insee_code is None:
        return None
    reference = _configured_reference()
    return reference.resolve(insee_code) if reference is not None else None


def resolve_court_by_label(label: object) -> OfficialCourt | None:
    """Resolve an explicit source label (``"TJ Marseille"``) to a national court.

    Only an exact, unique match against the Justice registry is accepted. The
    caller keeps the verified INSEE competence as the higher-priority signal.
    """

    reference = _configured_reference()
    return reference.resolve_label(label) if reference is not None else None


_REPORTED_REFERENCE_FAILURES: set[tuple[str, str]] = set()


def _configured_reference() -> CourtCompetenceReference | None:
    paths = (
        str(os.getenv("JUSTICE_COMPETENCES_PATH") or _DEFAULT_COMPETENCES_PATH),
        str(os.getenv("JUSTICE_STRUCTURES_PATH") or _DEFAULT_STRUCTURES_PATH),
    )
    try:
        return _load_reference(*paths)
    except (OSError, JusticeOpenDataSchemaError) as exc:
        # Loading is retried on every call (the cache may appear later), but
        # the error is reported once per path pair instead of once per sale.
        if paths not in _REPORTED_REFERENCE_FAILURES:
            _REPORTED_REFERENCE_FAILURES.add(paths)
            LOGGER.error("Official competent-court reference is unavailable: %s", exc)
        return None


def verified_sale_insee_code(sale: AuctionSale) -> str | None:
    raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
    geocode = raw_payload.get("geocode")
    if not isinstance(geocode, dict):
        return None
    if geocode.get("provider") != "ban_geoplateforme" or geocode.get("accepted") is not True:
        return None
    citycode = str(geocode.get("citycode") or "").strip().upper()
    if not _INSEE_CODE_RE.fullmatch(citycode):
        return None
    reason = stored_geocode_rejection_reason(sale, geocode)
    if reason is not None:
        # Preuve acceptée avant le contrôle de commune et de département, pas encore relue par src.geocode (une vente
        # qui a déjà un point ne repasse pas toujours par le géocodage) : son code ne désigne pas la commune de la vente.
        LOGGER.info(
            "Geocoded commune code not used for the competent court of %s (%s): %s", sale.source_url, reason, citycode
        )
        return None
    return citycode


def tribunal_reference_rows(sales: list[AuctionSale]) -> list[dict[str, object]]:
    rows: dict[str, dict[str, object]] = {}
    for sale in sales:
        raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
        assignment = raw_payload.get("tribunal_assignment")
        if not _valid_assignment_evidence(assignment):
            # An explicit label resolved against the national registry also
            # needs its FK target, but only while it still backs the sale code.
            assignment = raw_payload.get("tribunal_label_assignment")
            if not _valid_label_assignment_evidence(assignment) or assignment["court_code"] != sale.tribunal_code:
                continue
        code = str(assignment["court_code"])
        rows[code] = {
            "code": code,
            "canonical_name": str(assignment["court_name"]),
            "department": str(assignment["court_department"]),
            "city": str(assignment["court_city"]),
            "aliases": [
                str(assignment["official_court_name"]),
                str(assignment["court_name"]),
            ],
        }
    return [rows[code] for code in sorted(rows)]


def _valid_label_assignment_evidence(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    required_text = (
        "source_label",
        "label_key",
        "court_code",
        "court_name",
        "official_court_name",
        "court_origin_code",
        "court_srj_code",
        "court_department",
        "court_city",
    )
    return (
        value.get("schema_version") == COURT_LABEL_ASSIGNMENT_SCHEMA_VERSION
        and value.get("status") == "label_exact"
        and value.get("mapping_method") == COURT_LABEL_ASSIGNMENT_METHOD
        and value.get("source_name") == JUSTICE_OPEN_DATA_SOURCE_NAME
        and value.get("source_url") == JUSTICE_COMPETENCES_DATASET_URL
        and all(isinstance(value.get(key), str) and value[key].strip() for key in required_text)
        and value["label_key"] == tribunal_label_court_key(value["source_label"])
        and bool(re.fullmatch(r"\d+", str(value["court_origin_code"])))
        and bool(re.fullmatch(r"\d+", str(value["court_srj_code"])))
    )


def _valid_assignment_evidence(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    required_text = (
        "insee_code",
        "commune_name",
        "court_code",
        "court_name",
        "official_court_name",
        "court_origin_code",
        "court_srj_code",
        "court_department",
        "court_city",
        "reference_sha256",
    )
    return (
        value.get("schema_version") == COURT_ASSIGNMENT_SCHEMA_VERSION
        and value.get("status") == "verified"
        and value.get("mapping_method") == COURT_ASSIGNMENT_METHOD
        and value.get("source_name") == JUSTICE_OPEN_DATA_SOURCE_NAME
        and value.get("source_url") == JUSTICE_COMPETENCES_DATASET_URL
        and all(isinstance(value.get(key), str) and value[key].strip() for key in required_text)
        and bool(_INSEE_CODE_RE.fullmatch(str(value["insee_code"]).upper()))
        and bool(re.fullmatch(r"\d+", str(value["court_origin_code"])))
        and bool(re.fullmatch(r"\d+", str(value["court_srj_code"])))
        and is_lowercase_sha256(str(value["reference_sha256"]))
    )


@lru_cache(maxsize=4)
def _load_reference(competences_path: str, structures_path: str) -> CourtCompetenceReference:
    return CourtCompetenceReference(competences_path, structures_path)


_SHORT_NAME_ARTICLES = {"du": "Le ", "des": "Les "}


def _short_court_name(official_name: str) -> str:
    """« Tribunal judiciaire de Pau » -> « TJ Pau » ; « … du Mans » -> « TJ Le Mans » ; « … des Sables-d'Olonne »
    -> « TJ Les Sables-d'Olonne » (l'article contracté « du » / « des » redevient « Le » / « Les »)."""
    contracted = re.match(r"^tribunal\s+judiciaire\s+(du|des)\s+(.+)$", official_name.strip(), flags=re.IGNORECASE)
    if contracted:
        return f"TJ {_SHORT_NAME_ARTICLES[contracted.group(1).lower()]}{contracted.group(2).strip()}"
    suffix = re.sub(
        r"^tribunal\s+judiciaire\s+(?:de\s+|d['’])",
        "",
        official_name,
        flags=re.IGNORECASE,
    ).strip()
    return f"TJ {suffix}" if suffix else official_name


def _court_city(official_name: str, routing_line: str) -> str:
    short_name = _short_court_name(official_name)
    if short_name.startswith("TJ "):
        return short_name[3:]
    return routing_line.strip().title()


def _department_from_insee(insee_code: str) -> str:
    cleaned = insee_code.strip().upper()
    if cleaned.startswith(("97", "98")):
        return cleaned[:3]
    if cleaned.startswith("2A") or cleaned.startswith("2B"):
        return cleaned[:2]
    return cleaned[:2]


def _fingerprint(value: object) -> str:
    return ascii_alnum_words(strip_accents(str(value or "")).lower())


def _court_names_compatible(left: object, right: object) -> bool:
    left_fp = _fingerprint(left)
    right_fp = _fingerprint(right)
    if left_fp == right_fp:
        return True
    # The May 2026 structures file abbreviates the Saint-Denis court while the
    # July 2026 competence file adds the territorial suffix. The shared SRJ
    # identifiers remain exact and authoritative.
    reunion_aliases = {
        "tribunal judiciaire de saint denis",
        "tribunal judiciaire de saint denis de la reunion",
    }
    return {left_fp, right_fp} == reunion_aliases
