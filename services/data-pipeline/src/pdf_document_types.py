"""Document type classification shared by the PDF extraction pipeline."""

from __future__ import annotations

import re

from src.normalize import clean_text
from src.text_folding import strip_accents

DOCUMENT_TYPE_ALIASES = {
    "pv_descriptif": "pv_huissier",
    "proces_verbal_descriptif": "pv_huissier",
    "proces_verbal_de_description": "pv_huissier",
    "proces_verbal_de_constat": "pv_huissier",
    "pvd": "pv_huissier",
    "diagnostic": "diagnostics_techniques",
    "diagnostics": "diagnostics_techniques",
    "diagnostic_technique": "diagnostics_techniques",
    "cahier_conditions": "cahier_conditions_vente",
    "cahier_des_conditions": "cahier_conditions_vente",
    "cahier_des_conditions_de_vente": "cahier_conditions_vente",
    "ccv": "cahier_conditions_vente",
}

GENERIC_DOCUMENT_TYPES = {"document", "documents", "file", "fichier", "pdf", "piece_jointe", "pieces_jointes"}

_PV_TITLE_PATTERN = (
    r"\bproces verbal (?:de )?(?:description|descriptif|constat)\b|\bpv (?:de )?(?:description|descriptif)\b"
)
_LEASE_TITLE_PATTERN = r"\bcontrat de (?:bail|location)\b|\bbail (?:d habitation|commercial|professionnel|rural)\b"


_CAHIER_TITLE_RE = re.compile(r"\bcahier des (?:conditions de (?:la )?vente|charges)\b")
# Mots d'un diagnostic : rapports (« dpe », « amiante »…, lus dans un mot), « diag(s) », attestation ou certificat de
# superficie (mesurage Carrez ou surface habitable, un diagnostic même quand l'URL contient « /annonce/ » : Licitor),
# risques. « ddt » et « dti » ne sont lus que dans le libellé (``_LABEL_DIAGNOSTIC_RE``).
_DIAGNOSTIC_RE = re.compile(
    r"diagnostic|dpe|erp|amiante|plomb|termites|crep|\bdiags?\b"
    r"|\b(?:attestation|certificat|metrage|mesurage)s? (?:de )?(?:la )?(?:superficie|surface)"
    r"|\bmesurage\b|\bcarrez\b|\bargiles?\b|\betat des risques\b|\bprevention des risques\b|\bgeorisques\b"
)
_LABEL_DIAGNOSTIC_RE = re.compile(r"\bddt\b|\bdti\b")
# Mention du cahier qui introduit une pièce annexée (sur les mots : « annexe au cahier », « annexee au cahier »,
# « piece n 3 du cahier »).
_ANNEXED_TO_CAHIER_RE = re.compile(
    r"\b(?:annexee?s? (?:au|a la|a l)|piece n o? ?\d+ du|piece n ?\d+ du|piece \d+ du) "
    r"(?:cahier|conditions de (?:la )?vente)\b(?: des? (?:conditions de (?:la )?vente|charges))?"
)
# Tête d'un texte lu (``classify_document_type`` reçoit le texte des pièces de l'agent à la place d'une URL) : sa
# première ligne, hors marque de page (« --- page 1 --- »), bornée (le texte d'une page lue n'a pas de saut de ligne).
_PAGE_MARKER_RE = re.compile(r"^--- page \d+ ---$")
_DOCUMENT_HEAD_CHARS = 160


def _document_head(text: str | None, *, lines: int = 1) -> str:
    kept = [line.strip() for line in (text or "").splitlines() if line.strip() and not _PAGE_MARKER_RE.match(line)]
    return " ".join(line[:_DOCUMENT_HEAD_CHARS] for line in kept[:lines])


def _url_file_name(url: str | None) -> str:
    """Nom du fichier d'une URL (dernier segment du chemin) ; vide pour un texte qui n'est pas une URL."""
    value = (url or "").strip()
    if not value.startswith(("http://", "https://", "/")):
        return ""
    return value.split("?", 1)[0].split("#", 1)[0].rstrip("/").rsplit("/", 1)[-1]


def classify_document_type(label: str | None, url: str | None = None) -> str:
    raw = normalize_document_classifier_text(f"{label or ''} {url or ''}")
    # Underscores, hyphens and dots separate words in file names
    # ("8_Certificat_durbanisme_240550005.pdf"); match on plain words.
    text = _words(raw)
    # Short abbreviations are only trusted in the label: they are too
    # ambiguous inside URL paths.
    label_text = _words(normalize_document_classifier_text(label))
    # Un procès-verbal descriptif ou un bail qui cite un diagnostic (« DPE », « amiante ») reste un procès-verbal ou un
    # bail : leurs titres passent avant les mots des diagnostics. Un cahier des conditions de vente cite souvent le
    # procès-verbal qui lui est annexé, et un procès-verbal se dit « annexé au cahier des conditions de vente » : le
    # premier des deux titres (nom du fichier compris) donne le type.
    cahier = re.search(r"\bcahier\b|\bconditions de (?:la )?vente\b", text)
    # Pièce envoyée seule mais annexée au cahier (« Annexe au cahier des charges – Bail d'habitation », « Pièce n° 3
    # du cahier des conditions de vente : procès-verbal de description ») : le titre qui suit, sur la ligne ou la
    # suivante, donne le type (contre-revue de sécurité du 30/11/2026).
    head_lines = _words(normalize_document_classifier_text(f"{label or ''} {_document_head(url, lines=2)}"))
    annexed = _ANNEXED_TO_CAHIER_RE.search(head_lines)
    if annexed:
        for pattern, kind in ((_PV_TITLE_PATTERN, "pv_huissier"), (_LEASE_TITLE_PATTERN, "bail")):
            if re.search(pattern, head_lines[annexed.end() :]):
                return kind
    for pattern, kind in ((_PV_TITLE_PATTERN, "pv_huissier"), (_LEASE_TITLE_PATTERN, "bail")):
        title = re.search(pattern, text)
        if title and (cahier is None or title.start() < cahier.start()):
            return kind
    # Un cahier dont le titre est en tête (libellé ou nom du fichier, ou première ligne du texte), avant tout mot d'un
    # diagnostic de cette tête, reste un cahier : sa désignation cite plus loin le « certificat de mesurage » et la « loi
    # Carrez » (banc du filtre des pages, revue du 30/11/2026). Un fichier d'URL nommé comme un diagnostic
    # (« /diagnostic-amiante.pdf ») reste un diagnostic ; sinon, l'ordre d'avant.
    head = _words(normalize_document_classifier_text(f"{label or ''} {_document_head(url)}"))
    head_diagnostics = [
        match.start() for match in (_DIAGNOSTIC_RE.search(head), _LABEL_DIAGNOSTIC_RE.search(label_text)) if match
    ]
    cahier_title = _CAHIER_TITLE_RE.search(head)
    if (
        cahier_title
        and (not head_diagnostics or cahier_title.start() < min(head_diagnostics))
        and not _DIAGNOSTIC_RE.search(_words(normalize_document_classifier_text(_url_file_name(url))))
    ):
        return "cahier_conditions_vente"
    if _DIAGNOSTIC_RE.search(text) or _LABEL_DIAGNOSTIC_RE.search(label_text):
        return "diagnostics_techniques"
    if any(
        pattern in text
        for pattern in (
            "cahier",
            "cahier des conditions",
            "cahier des charges",
            "ccv",
            "dossier de consultation",
            "dossier de presentation",
            "reglement de consultation",
        )
    ):
        return "cahier_conditions_vente"
    if "descriptif" not in text and (
        re.search(r"\burbanisme\b|\bdurbanisme\b", text) or re.search(r"\bcu\b|\bplu\b", label_text)
    ):
        return "cadastre"
    # A « dire » or an « additif » amends the cahier des conditions de vente.
    if re.search(r"\bdires?\b|\badditifs?\b", label_text):
        return "cahier_conditions_vente"
    if any(
        pattern in text
        for pattern in (
            "conditions de vente",
            "reglement de vente",
            "reglement des ventes",
            "reglement vente",
            "modalites de vente",
            "modele d offre",
            "modele doffre",
            "clause interessement",
            "clause d interessement",
        )
    ):
        return "conditions_vente"
    if re.search(r"\btitre de propriete\b|\bacte (?:de propriete|d acquisition|de vente)\b", text):
        return "titre_propriete"
    if any(pattern in text for pattern in ("pv notaire", "notaire", "notarie")):
        return "pv_notaire"
    if any(
        pattern in text
        for pattern in (
            "pv descriptif",
            "pv description",
            "pvd",
            "descriptif",
            "proces verbal de constat",
            "commissaire de justice",
            "huissier",
        )
    ):
        return "pv_huissier"
    if re.search(r"\bproces verbal\b.*\b(?:description|descriptif|constat)\b", text):
        return "pv_huissier"
    if re.search(r"\bdossier (?:de )?(?:diagnostics? )?techniques?\b", text):
        return "diagnostics_techniques"
    # Minutes of a co-ownership general meeting are not a procès-verbal
    # descriptif of the property.
    if re.search(
        r"copropriete|\bsyndic\b|\bassemblee generale\b|\betat date\b"
        r"|\bcarnet d entretien\b",
        text,
    ) or re.search(r"\b(?:pv|proces verbal) (?:de l |d )?ag[eos]?\b|\brcp\b", label_text):
        return "copropriete"
    if re.search(r"\bpv\b", text):
        return "pv_huissier"
    if re.search(r"\bproces verbal\b", text):
        return "proces_verbal"
    if re.search(r"\bactes? (?:de (?:la )?)?procedure\b", text):
        return "procedure_saisie"
    if any(
        pattern in text
        for pattern in (
            "avis",
            "simplifie",
            "affiche",
            "insertion",
            "annonce",
            "placard",
            "publicite",
            "texte complet",
        )
    ) or re.search(r"\bpub\b|\bvae\b", label_text):
        return "annonce_vente"
    if "bail" in text or "location" in text:
        return "bail"
    if any(pattern in text for pattern in ("hypothecaire", "commandement")):
        return "procedure_saisie"
    if any(pattern in text for pattern in ("cadastr", "plan", "parcelle")):
        return "cadastre"
    if ".pdf" in raw:
        return "pdf"
    return "other"


def normalize_document_classifier_text(value: object | None) -> str:
    text = clean_text(value) or ""
    return strip_accents(text).lower()


def _words(normalized: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", normalized))


# Titles printed at the top of the first page. Used only when the label and
# URL say nothing ("Document PDF"): the earliest title on the page wins.
_CONTENT_TITLES = (
    ("cahier_conditions_vente", r"cahier des conditions de (?:la )?vente|cahier des charges"),
    (
        "pv_huissier",
        r"proces verbal (?:de )?(?:description|descriptif|constat)|pv (?:de )?(?:description|descriptif)",
    ),
    (
        "diagnostics_techniques",
        r"dossier (?:de )?diagnostics? techniques?|diagnostic de performance energetique"
        r"|rapport de (?:mission de )?reperage|constat de risque d exposition au plomb|etat des risques"
        r"|etat de l installation interieure|etat relatif a la presence de termites"
        r"|(?:attestation|certificat) de (?:superficie|surface|mesurage)|loi carrez",
    ),
    (
        "cadastre",
        r"certificat d urbanisme|renseignements d urbanisme|plan local d urbanisme|extrait (?:du )?(?:plan )?cadastral",
    ),
    (
        "copropriete",
        r"reglement de copropriete|assemblee generale (?:ordinaire|extraordinaire|des coproprietaires)|etat date",
    ),
    ("annonce_vente", r"avis de vente|vente aux encheres publiques|vente sur (?:saisie|licitation)"),
)
_CONTENT_WINDOW_CHARS = 1500
GENERIC_CLASSIFIED_TYPES = frozenset({"pdf", "other"})


def classify_document_content(text: object | None) -> str | None:
    """Document type from the title of its first page, or None."""
    window = _words(normalize_document_classifier_text(text))[:_CONTENT_WINDOW_CHARS]
    best: tuple[int, str] | None = None
    for document_type, pattern in _CONTENT_TITLES:
        match = re.search(rf"\b(?:{pattern})\b", window)
        if match and (best is None or match.start() < best[0]):
            best = (match.start(), document_type)
    return best[1] if best else None


def _first_page_text(payload: object) -> str:
    if not isinstance(payload, dict):
        return ""
    pages = payload.get("pages")
    if isinstance(pages, list):
        texts = [str(page.get("text") or "") for page in pages[:3] if isinstance(page, dict)]
        # A cover page with a few words only: read the next one too.
        for index, text in enumerate(texts):
            if len(text.strip()) >= 200:
                return " ".join(texts[: index + 1])
        return " ".join(texts)
    return str(payload.get("text") or "")


def document_type_with_content(label: object | None, url: object | None, payload: object | None) -> str:
    """Label/URL classification, refined from the extracted text when generic."""
    classified = classify_document_type(clean_text(label), clean_text(url))
    if classified in GENERIC_CLASSIFIED_TYPES:
        return classify_document_content(_first_page_text(payload)) or classified
    return classified


def refined_document_type(payload: dict[str, object]) -> str:
    """Type of an extracted document: its known type, its label, then its text."""
    canonical = canonical_document_type(
        payload.get("document_type") or payload.get("type"),
        label=payload.get("label"),
        url=payload.get("url"),
    )
    if canonical in GENERIC_CLASSIFIED_TYPES:
        return classify_document_content(_first_page_text(payload)) or canonical
    return canonical


def with_content_document_types(payloads: list[dict[str, object]]) -> list[dict[str, object]]:
    for payload in payloads:
        if isinstance(payload, dict):
            payload["document_type"] = refined_document_type(payload)
    return payloads


def canonical_document_type(
    document_type: object | None,
    *,
    label: object | None = None,
    url: object | None = None,
) -> str:
    classified = classify_document_type(clean_text(label), clean_text(url))
    raw = clean_text(document_type)
    if raw:
        normalized = normalize_document_classifier_text(raw).replace("-", "_").replace(" ", "_")
        normalized = re.sub(r"_+", "_", normalized).strip("_")
        alias = DOCUMENT_TYPE_ALIASES.get(normalized)
        if alias:
            return alias
        if normalized in GENERIC_DOCUMENT_TYPES and classified != "other":
            return classified
        if normalized not in {"other", "unknown"}:
            return normalized
    return classified


PDF_DESCRIPTION_GROUP = frozenset({"pv_huissier", "pv_notaire", "proces_verbal"})

PDF_DIAGNOSTICS_GROUP = frozenset({"diagnostics_techniques"})

PDF_CONDITIONS_GROUP = frozenset({"cahier_conditions_vente", "conditions_vente"})

PDF_ANNOUNCE_GROUP = frozenset({"annonce_vente"})

PDF_BAIL_GROUP = frozenset({"bail"})

PDF_CADASTRE_GROUP = frozenset({"cadastre"})

DEFAULT_DOCUMENT_GROUPS = (
    PDF_DESCRIPTION_GROUP,
    PDF_DIAGNOSTICS_GROUP,
    PDF_CONDITIONS_GROUP,
    PDF_ANNOUNCE_GROUP,
    PDF_BAIL_GROUP,
    PDF_CADASTRE_GROUP,
)
