"""Un cahier des conditions de vente et un procès-verbal mal numérisé, lus sans bruit : terrain en hectares, ares et
centiares, audience d'orientation, clause type sur les visites, « l'immeuble », images de signature (exemples inventés)."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import date
from pathlib import Path

import httpx
import pymupdf
import pytest

from src import information_agent_auto_publication_arbiter as arbiter
from src.information_agent_act_wording import orientation_verdict
from src.information_agent_evidence_analysis import _completed_analysis, _page_reading
from src.information_agent_evidence_facts import EvidenceFact, extract_evidence_facts
from src.information_agent_evidence_model import LAND_SURFACE, merge_semantic_facts
from src.information_agent_evidence_progress import EvidenceAnalysis, reading_progress
from src.information_agent_fact_candidates import (
    candidate_facts_for_insertion,
    facts_after_reception,
    insert_fact_candidates,
)
from src.information_agent_semantic import PhotoObservation, PhotoSemanticAnalysis, validate_semantic_facts
from src.information_agent_signature_images import is_signature_image

TABLE = "Figurant au cadastre sous les références suivantes : Section N° Lieudit Surface "


def _values(key: str, *pages: str) -> list[object]:
    return [fact.value for fact in _read_in_passes(*[[page] for page in pages], passes=1).facts if fact.fact_key == key]


def _read_in_passes(*groups: list[str], passes: int) -> EvidenceAnalysis:
    """Lecture d'une pièce, un groupe de pages par passage (``passes`` vaut 1 : tout en un seul) ; entre deux passages,
    elle est relue de la ligne d'extraction."""
    if passes == 1:
        groups = ([page for group in groups for page in group],)
    total = sum(len(group) for group in groups)
    previous, read = None, 0
    for number, group in enumerate(groups, 1):
        pages = [_page_reading(read + index, text, "native", 0.9) for index, text in enumerate(group, 1)]
        read += len(group)
        analysis = _completed_analysis(
            filename="piece.pdf", detected_mime_type="application/pdf", pages=pages, is_encrypted=False,
            total_pages=total, previous=previous, next_page=read + 1 if read < total else None, passes=number,
        )  # fmt: skip
        row = {"metadata": {"reading": analysis.reading}, "pages": analysis.pages,
               "extracted_text": analysis.extracted_text,
               "extracted_facts": [fact.as_json() for fact in analysis.facts]}  # fmt: skip
        previous = reading_progress(json.loads(json.dumps(row)))
    return analysis


def _ai(key: str, value: object, text: str, citation: str | None = None) -> list[object]:
    return [value for value, _reasons in _ai_reasons(key, value, text, citation)]


def _ai_reasons(
    key: str, value: object, text: str, citation: str | None = None
) -> list[tuple[object, tuple[str, ...]]]:
    raw = {
        "fact_key": key, "proposed_value": {"value": value}, "evidence_excerpt": citation or text,
        "source_page": 1, "confidence": 0.9,
    }
    return [(fact.value, fact.review_reasons) for fact in validate_semantic_facts([raw], [{"page": 1, "text": text}])]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (f"{TABLE}B 1207 LES ESSARTS 00 ha 07 a 32 ca", [732.0]),
        ("Une maison cadastrée section B n° 1207 pour une contenance de 7 a 32 ca.", [732.0]),
        # Plusieurs parcelles : le total écrit, une somme où chacune annonce sa contenance, sinon rien.
        (f"{TABLE}B 1207 LES ESSARTS 00 ha 07 a 32 ca B 1208 LE PRE 00 ha 02 a 10 ca Total 00 ha 09 a 42 ca", [942.0]),
        (
            "Parcelles cadastrées section B n° 1207 pour une contenance de 7 a 32 ca et section B n° 1208 pour une "
            "contenance de 2 a 10 ca.",
            [942.0],
        ),
        (f"{TABLE}B 1207 LES ESSARTS 00 ha 07 a 32 ca B 1208 LE PRE 00 ha 02 a 10 ca", []),
        (f"{TABLE}B 1207 LES ESSARTS 00 ha 07 a 32 ca B 1208 LE PRE", []),
        ("Maison cadastrée section B n° 1207 et 1208 pour 07 a 32 ca.", []),
        # Parcelle d'origine, relevé cadastral annexé, autre lot, copropriété, clause type.
        (
            "Parcelle B n° 1207 d'une contenance de 7 a 32 ca, issue de la division d'une parcelle d'une contenance "
            "de 12 a 40 ca.",
            [],
        ),
        ("RELEVÉ DE PROPRIÉTÉ : parcelle B 88, contenance de 21 a 07 ca, terre.", []),
        ("Lot n° 2 : une maison cadastrée section B n° 1207 pour une contenance de 7 a 32 ca.", []),
        ("Terrain cadastré ZZ 9 pour une contenance de 20 a 10 ca, et les 50/1000èmes des parties communes.", []),
        ("Aucune garantie de contenance du terrain, la différence excédât-elle un vingtième.", []),
    ],
)
def test_the_rules_read_the_land_written_in_hectares_ares_and_centiares(text: str, expected: list[float]) -> None:
    assert _values("land_surface_m2", text) == expected


def test_a_lot_named_on_another_page_withholds_the_land() -> None:
    assert _values("land_surface_m2", "Vente en deux lots. Lot n° 2 : une grange.", f"{TABLE}B 1207 LE PRE 7 a 32 ca") == []


def test_the_ai_land_is_the_whole_plot_or_is_reviewed() -> None:
    single = "Maison cadastrée section B n° 1207 pour une contenance de 00 ha 07 a 32 ca."
    assert _ai("land_surface_m2", 732, single) == [732.0]
    two = f"{TABLE}B 1207 LES ESSARTS 00 ha 07 a 32 ca B 1208 LE PRE 00 ha 02 a 10 ca"
    assert _ai_reasons("land_surface_m2", 732, two) == [(732.0, ("land_plot_unverified",))]
    assert _ai("land_surface_m2", 942, f"{two} Total 00 ha 09 a 42 ca") == [942.0]
    shared = "Terrain cadastré ZZ 9 pour une contenance de 20 a 10 ca, et les 50/1000èmes des parties communes."
    [(value, reasons)] = _ai_reasons("land_surface_m2", 2010, shared)
    assert value == 2010.0 and "land_plot_unverified" in reasons


ORIENTATION = (
    "Audience d'orientation de Madame le juge de l'exécution, statuant en matière de vente immobilière, du mardi "
    "6 octobre 2026 à 9 h 00."
)


def test_an_orientation_hearing_is_never_the_sale_date() -> None:
    assert _ai("sale_date", "2026-10-06", ORIENTATION) == []
    assert _values("sale_date", "Date de la vente : audience d'orientation du 06/10/2026.") == []
    fixed = (
        "L'audience d'adjudication, fixée par jugement d'orientation du 6 octobre 2026 au 14 janvier 2027, se tiendra "
        "au tribunal."
    )
    # Une vente est nommée avant le jugement : sa date reste, à relire (écartée ensuite si elle précède la réception).
    assert _ai_reasons("sale_date", "2026-10-06", fixed) == [("2026-10-06", ("orientation_hearing_nearby",))]
    assert _ai("sale_date", "2027-01-14", fixed) == ["2027-01-14"]


_ORIENTATION_CASES = json.loads(
    (Path(__file__).parent / "fixtures" / "orientation_hearing_dates.json").read_text(encoding="utf-8")
)["cas"]


@pytest.mark.parametrize("case", _ORIENTATION_CASES, ids=lambda case: case["texte"][:60])
def test_the_orientation_verdict_agrees_with_the_typescript_reader(case: dict[str, str | None]) -> None:
    # Même fichier lu par src/lib/information-agent-inbound/reading.test.ts.
    text, written = str(case["texte"]), str(case["date"])
    start = text.index(written)
    assert orientation_verdict(text, start, start + len(written)) == case["verdict"]


@pytest.mark.parametrize(
    "text",
    [case["texte"] for case in _ORIENTATION_CASES if case["verdict"] == "doubt" and "2027" in case["date"] and "Date d'audience" not in case["texte"]],
)
def test_a_true_sale_date_near_the_word_orientation_is_kept_with_its_reason(text: str) -> None:
    [(value, reasons)] = _ai_reasons("sale_date", "2027-01-14", text)
    assert value == "2027-01-14" and "orientation_hearing_nearby" in reasons


def test_the_rules_keep_a_postponed_or_doubtful_sale_date_with_its_reason() -> None:
    def reasons(text: str) -> list[tuple[object, tuple[str, ...]]]:
        facts = extract_evidence_facts([{"page": 1, "text": text}])
        return [(fact.value, fact.review_reasons) for fact in facts if fact.fact_key == "sale_date"]

    assert reasons("Date de vente (jugement d'orientation) : 14/01/2027") == [
        ("2027-01-14", ("orientation_hearing_nearby",))
    ]
    assert reasons("Date de la vente : 14/01/2027, reportée au 18/03/2027.") == [("2027-01-14", ("postponement",))]


def test_a_sale_date_before_the_reception_is_not_proposed_and_does_not_hide_the_true_one() -> None:
    facts = extract_evidence_facts(
        [{"page": 1, "text": "Date de la vente : 08/09/2025. Date de la vente : 14/01/2027. Date d'adjudication : 14/01/2027."}]
    )
    assert candidate_facts_for_insertion(facts) == []
    kept = candidate_facts_for_insertion(facts_after_reception(facts, date(2026, 12, 20)))
    assert [fact.value for fact in kept] == ["2027-01-14"]
    # Le jour même reste proposé.
    assert len(facts_after_reception(kept, date(2027, 1, 14))) == 1

    posted: list[dict[str, object]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        posted.extend(json.loads(request.content))
        return httpx.Response(201)

    # Reçue à 23 h 30 UTC le 13 : déjà le 14 à Paris.
    job = {"asset_id": "a", "case_id": "c", "message_id": "m", "sale_id": "s", "created_at": "2027-01-13T23:30:00+00:00"}
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        insert_fact_candidates(client, "https://local.example.test", "key", job, facts, {})
    assert [row["display_value"] for row in posted] == ["2027-01-14"]


def test_the_standard_visit_clause_is_not_a_visit() -> None:
    clause = "Le juge déterminera les modalités de visite de l'immeuble à la demande du créancier poursuivant."
    assert _values("visit_information", clause) == []
    assert _ai("visit_information", "Modalités de visite fixées par le juge", clause) == []
    assert len(_values("visit_information", f"{clause} Visite le 12 janvier 2027 de 14 h à 15 h.")) == 1
    dated = "Le juge a fixé les modalités de visite de l'immeuble : le mardi 12 janvier 2027 de 14 h à 15 h."
    assert len(_values("visit_information", dated)) == 1
    assert _ai("visit_information", "mardi 12 janvier 2027 de 14 h à 15 h", dated)


@pytest.mark.parametrize(
    "text",
    [
        "Conditions de visite : visite unique organisée par le commissaire de justice, sur ordonnance du juge, le 12.01.2027.",
        "Conditions de visite : s'adresser au commissaire de justice, Tribunal judiciaire d'Exempleville.",
        "Les modalités de visite fixées par le juge : une visite aura lieu quinze jours avant la vente, sur place.",
        "Le juge fixe les conditions de visite entre quatorze heures et seize heures.",
    ],
)
def test_a_visit_with_practical_details_is_kept(text: str) -> None:
    assert len(_values("visit_information", text)) == 1
    assert len(_ai("visit_information", text[:200], text)) == 1


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Vente d'un immeuble entier de trois étages.", ["building"]),
        ("Immeuble mixte : commerce et deux logements", ["commercial", "building"]),
        ("Immeuble R+3 en centre-ville", ["building"]),
        ("L'immeuble se compose de : 4 appartements loués", ["building"]),
        ("Appartement d'un immeuble de 12 logements", ["apartment"]),
        ("L'appartement dépend d'un immeuble de 12 logements", ["apartment"]),
        ("L'appartement fait partie de l'immeuble de 12 logements", ["apartment"]),
        ("SITUATION DE L'IMMEUBLE zz ii 0 oo", []),
        ("Nous nous sommes transportés à l'immeuble saisi, une maison.", ["house"]),
        ("L'immeuble est édifié sur un terrain clos.", []),
        ("Appartement situé dans un immeuble de douze étages.", ["apartment"]),
        ("Un immeuble de rapport.", ["building"]),
        ("L'immeuble comprenant quatre logements.", ["building"]),
        ("Type de bien : immeuble.", ["building"]),
    ],
)
def test_the_word_immeuble_alone_is_not_a_rental_building(text: str, expected: list[str]) -> None:
    assert _values("property_type", text) == expected
    if expected in ([], ["house"]):
        assert _ai("property_type", "building", text) == []


INLINE = {"content_disposition": "inline", "content_id": "image001@cabinet.example"}


def _photo(description: str | None, *observations: str, status: str = "completed") -> PhotoSemanticAnalysis:
    return PhotoSemanticAnalysis(
        status, description=description, observations=[PhotoObservation(text, 0.9) for text in observations]
    )


@pytest.mark.parametrize(
    ("metadata", "photo", "expected"),
    [
        (INLINE, _photo("Portrait d'une femme souriante en tenue sombre", "Fond gris uni"), True),
        (INLINE, _photo("L'image montre un logo bleu avec une balance"), True),
        (INLINE, _photo("Bandeau horizontal avec un texte blanc"), True),
        # Le portrait, le logo ou le bandeau n'est pas le sujet, ou l'image montre un bien.
        (INLINE, _photo("Photo au format portrait montrant un mur fissuré"), False),
        (INLINE, _photo("Photo en orientation portrait d'une chaudière murale"), False),
        (INLINE, _photo("Image en mode portrait d'un tableau électrique"), False),
        (INLINE, _photo("Plan cadastral avec le logo du géomètre"), False),
        (INLINE, _photo("Page avec logo : plan coté du rez-de-chaussée"), False),
        (INLINE, _photo("Bandeau de tuiles et gouttière endommagée"), False),
        (INLINE, _photo("Diagnostic énergétique avec logo ADEME, classe E"), False),
        (INLINE, _photo("Logo peint sur la façade d'une boutique"), False),
        (INLINE, _photo("Portrait accroché au-dessus d'un meuble", "Une cheminée en marbre"), False),
        (INLINE, _photo(None, "Un logo"), False),
        (INLINE, _photo("Un logo", status="unavailable"), False),
        # Pièce jointe choisie par l'expéditeur : jamais marquée.
        ({**INLINE, "content_disposition": "attachment"}, _photo("Un logo"), False),
        ({"content_disposition": "inline"}, _photo("Un logo"), False),
        (None, _photo("Un logo"), False),
    ],
)
def test_only_a_described_signature_image_is_recognised(
    metadata: object, photo: PhotoSemanticAnalysis, expected: bool
) -> None:
    assert is_signature_image(metadata, photo) is expected


@pytest.mark.parametrize(("description", "flagged"), [("Un logo bleu", True), ("Façade d'une maison", False)])
def test_the_worker_flags_a_signature_image_and_keeps_it_in_review(
    monkeypatch: pytest.MonkeyPatch, description: str, flagged: bool
) -> None:
    from src import information_agent_evidence as evidence

    content = pymupdf.Pixmap(pymupdf.csRGB, (0, 0, 40, 30), False).tobytes("png")
    asset = {"id": "asset-1", "case_id": "c", "message_id": "m", "sale_id": "s", "original_filename": "image001.png",
             "mime_type": "image/png", "metadata": INLINE}  # fmt: skip
    settings = {"information_agent_evidence_vision_enabled": True, "information_agent_evidence_ocr_enabled": False}
    monkeypatch.setattr(evidence, "load_settings", lambda: settings)
    monkeypatch.setattr(evidence, "fetch_asset", lambda *args: asset)
    monkeypatch.setattr(evidence, "attachment_reading_excluded", lambda *args: False)
    monkeypatch.setattr(evidence, "download_asset", lambda *args: content)
    monkeypatch.setattr(evidence, "fetch_footer_ai_provider", lambda *args: None)
    monkeypatch.setattr(evidence, "run_configured_photo_analysis", lambda *args, **kwargs: _photo(description))
    patches: dict[str, tuple[httpx.QueryParams, dict[str, object]]] = {}

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json=[{"id": "photo-1", "metadata": {"review_reasons": ["lot_unidentified"]}}])
        patches[request.url.path.rsplit("/", 1)[-1]] = (request.url.params, json.loads(request.content))
        return httpx.Response(204)

    job = {"id": "e", "asset_id": "asset-1", "case_id": "c", "message_id": "m", "sale_id": "s", "attempts": 1}
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        evidence._process_job(client, "https://local.example.test", "key", job)

    _params, extraction = patches["information_agent_evidence_extractions"]
    assert extraction["status"] == "completed"
    assert ("image de signature" in str(extraction["summary"])) is flagged
    assert ("information_agent_fact_candidates" in patches) is flagged
    if flagged:
        params, photo = patches["information_agent_fact_candidates"]
        assert (params["fact_key"], params["status"]) == ("eq.photo", "eq.pending")
        # Jamais de statut : la photo reste à relire, avec ses motifs.
        assert photo == {"metadata": {"review_reasons": ["lot_unidentified", "probable_signature_image"]}}


PLOT = "Une maison d'habitation cadastrée section AB n° 12 pour une contenance de 00 ha 04 a 20 ca."
TWO_PLOTS = "AB 12 LE BOURG 00 ha 04 a 20 ca AB 13 LE PRE 00 ha 03 a 00 ca"
SHARED_PLOT = "Copropriété : terrain cadastré AB 12 pour 00 ha 31 a 00 ca, 50/1000èmes des parties communes"


def _arbiter_blocks(facts: list[EvidenceFact], metadata: dict[str, object] | None = None) -> set[str]:
    fact = {"id": "f", "sale_id": "s", "message_id": "m", "fact_key": LAND_SURFACE, "evidence_asset_id": "a",
            "source_page": 1, "extraction_method": "semantic_x", "evidence_excerpt": PLOT, "metadata": metadata or {}}  # fmt: skip
    extraction = {
        "status": "completed", "document_kind": "cahier_conditions_vente", "rule_signals": [],
        "extracted_facts": [item.as_json() for item in facts],
        "reading": {"complete": True, "model_pages": [1, 2], "prompt_injection_seen": False, "first_annex_page": None,
                    "pv_or_lease_pages": [], "named_occupant_pages": []},
    }  # fmt: skip

    def respond(request: httpx.Request) -> httpx.Response:
        table = request.url.path.rsplit("/", 1)[-1]
        if table.endswith("assets"):
            return httpx.Response(200, json=[{"id": "a", "message_id": "m", "metadata": {}}])
        return httpx.Response(200, json=[extraction] if table.endswith("extractions") else [])

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        return arbiter._source_blocks(client, "https://local.example.test", "key", fact, 420.0)


@pytest.mark.parametrize("two_passes", [False, True])
@pytest.mark.parametrize(
    ("page_2", "read_on_page_2"),
    [
        (TWO_PLOTS, [(420, "AB 12 LE BOURG 00 ha 04 a 20 ca"), (300, "AB 13 LE PRE 00 ha 03 a 00 ca")]),
        (SHARED_PLOT, [(3100, "terrain cadastré AB 12 pour 00 ha 31 a 00 ca")]),
    ],
)
def test_a_contrary_plot_on_another_page_still_blocks_publication(
    page_2: str, read_on_page_2: list[tuple[int, str]], two_passes: bool
) -> None:
    def raw(value: int, citation: str, page: int) -> dict[str, object]:
        return {"fact_key": LAND_SURFACE, "proposed_value": {"value": value}, "evidence_excerpt": citation,
                "source_page": page, "confidence": 0.95}  # fmt: skip

    pages = [{"page": 1, "text": PLOT}, {"page": 2, "text": page_2}]
    read = [raw(420, PLOT, 1), *(raw(value, citation, 2) for value, citation in read_on_page_2)]
    if two_passes:
        windows = [validate_semantic_facts(read[:1], pages[:1]), validate_semantic_facts(read[1:], pages[1:])]
    else:
        windows = [validate_semantic_facts(read, pages)]
    analysis = EvidenceAnalysis("completed", None, None, 2, False, None, None, [], [])
    for facts in windows:
        # Entre deux passages, les faits sont relus de la ligne d'extraction.
        stored = [EvidenceFact.from_json(fact.as_json()) for fact in analysis.facts]
        analysis = merge_semantic_facts(replace(analysis, facts=stored), facts)

    assert candidate_facts_for_insertion(analysis.facts) == []
    assert "other_value_in_reply" in _arbiter_blocks(analysis.facts)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "Une maison d'habitation sise à Exempleville, d'une contenance de 4 a 20 ca. Figurant au cadastre : Section "
            "AB n° 12, lieudit Le Bourg, surface 00 ha 04 a 20 ca.",
            [420.0],
        ),
        ("TERRAIN CADASTRÉ AB 12 POUR 4 A 20 CA", [420.0]),
        ("Parcelles cadastrées AB 12 contenance 4 a 20 ca, AB 13 contenance 3 a 00 ca. Total 9 a 00 ca", []),
        ("Terrain cadastré AB 12 5 a 00 ca AB 13 3 a 00 ca Sous-total 8 a 00 ca AC 4 10 a 00 ca", []),
        ("Cadastré : AB 12 5 a 00 ca Total section AB 5 a 00 ca AC 4 10 a 00 ca Total section AC 10 a 00 ca", []),
        ("Terrain cadastré AB 12 contenance 12 a 00 ca, soit 4 a 20 ca de jardin", []),
        ("Maison cadastrée AB 12. La parcelle du voisin AB 13 a une contenance de 4 a 20 ca", []),
        ("Le terrain est bordé par la parcelle limitrophe d'une contenance de 4 a 20 ca", []),
        ("Servitude de passage au profit de la parcelle AB 99 d'une contenance de 4 a 20 ca", []),
        ("Le propriétaire a vendu la parcelle AB 99 d'une contenance de 4 a 20 ca", []),
        ("Un appartement, dans un immeuble cadastré AB 12 pour une contenance de 4 a 20 ca", []),
        ("Règlement de copropriété. Immeuble cadastré AB 12 contenance de 4 a 20 ca", []),
        ("Volume 3 : immeuble cadastré AB 12 contenance de 4 a 20 ca", []),
        ("Usage exclusif du jardin, parcelle AB 12 contenance de 4 a 20 ca", []),
        ("La moitié indivise d'un terrain cadastré AB 12 d'une contenance de 4 a 20 ca", []),
        ("Terrain cadastré 123 AB 12 et 123 AB 13 pour 4 a 20 ca", []),
        ("Terrain cadastré AB 12 - 13 - 14 pour 4 a 20 ca", []),
        ("Terrain cadastré section AB numéros 12 et 13 pour 4 a 20 ca", []),
        ("Terrain cadastré section ab n°12 et ab n°13, 4 a 20 ca", []),
        ("Maison cadastrée AB 12 pour une contenance de 4 a 20 ca. Jardin cadastré AB 13.", []),
    ],
)
def test_the_rules_only_propose_a_plot_that_adds_up(text: str, expected: list[float]) -> None:
    assert _values("land_surface_m2", text) == expected


def test_the_rules_read_the_pages_of_the_document_together() -> None:
    assert _values("land_surface_m2", PLOT, "Texte sans parcelle.") == [420.0]
    assert _values("land_surface_m2", PLOT, TWO_PLOTS) == []
    assert _values("land_surface_m2", PLOT, "Ainsi qu'un terrain cadastré section AB n° 13.") == []


def test_a_word_elsewhere_on_the_page_does_not_send_a_clear_ai_plot_to_review() -> None:
    text = f"{PLOT} Servitudes : le fonds servant est la rue."
    assert _ai_reasons("land_surface_m2", 420, text, PLOT) == [(420.0, ())]
    capitals = "TERRAIN CADASTRÉ AB 12 POUR 4 A 20 CA"
    assert _ai_reasons("land_surface_m2", 420, capitals) == [(420.0, ())]


@pytest.mark.parametrize("passes", [1, 2])
@pytest.mark.parametrize(
    ("contenance", "value"),
    [
        ("Terrain cadastré AB 12 d'une contenance de 5 ares.", 500.0),
        ("Terrain cadastré AB 12 d'une contenance de 1 ha 25 a.", 12500.0),
        ("Terrain cadastré AB 12 d'une contenance de 4 ares 20 centiares.", 420.0),
        ("Parcelles cadastrées section B n° 7 pour une contenance de 3 a 10 ca et n° 8 pour une contenance de 2 a 5 ca.", 515.0),
    ],
)
def test_the_land_is_the_same_in_one_or_two_passes(contenance: str, value: float, passes: int) -> None:
    def land(*groups: list[str]) -> list[object]:
        facts = _read_in_passes(*groups, passes=passes).facts
        return [fact.value for fact in facts if fact.fact_key == LAND_SURFACE]

    lots, neighbour = "Vente en deux lots. Lot n° 2 : une grange.", "Ainsi qu'un terrain attenant cadastré section AB n° 13."
    assert land([contenance], ["Texte sans parcelle."]) == [value]
    assert land([contenance], [lots]) == land([lots], [contenance]) == []
    assert land([contenance], [neighbour]) == land([neighbour], [contenance]) == []


@pytest.mark.parametrize("passes", [1, 2])
def test_an_attached_parcel_without_area_sends_the_clear_ai_plot_to_review(passes: int) -> None:
    raw = {"fact_key": LAND_SURFACE, "proposed_value": {"value": 420}, "evidence_excerpt": PLOT, "source_page": 1,
           "confidence": 0.95}  # fmt: skip
    [read] = validate_semantic_facts([raw], [{"page": 1, "text": PLOT}])
    assert read.review_reasons == ()

    def candidate(second_page: str) -> dict[str, object]:
        analysis = merge_semantic_facts(_read_in_passes([PLOT], [second_page], passes=passes), [read])
        posted: list[dict[str, object]] = []

        def respond(request: httpx.Request) -> httpx.Response:
            posted.extend(json.loads(request.content))
            return httpx.Response(201)

        job = {"asset_id": "a", "case_id": "c", "message_id": "m", "sale_id": "s"}
        with httpx.Client(transport=httpx.MockTransport(respond)) as client:
            insert_fact_candidates(client, "https://local.example.test", "key", job, analysis.facts, {})
        [row] = [row for row in posted if row["fact_key"] == "land_surface_m2"]
        return {**row, "facts": analysis.facts}

    doubtful = candidate("Ainsi qu'un terrain attenant cadastré section AB n° 13.")
    assert doubtful["metadata"]["review_reasons"] == ["land_plot_unverified"]
    assert "statement_review_reason" in _arbiter_blocks(doubtful["facts"], doubtful["metadata"])
    clear = candidate("Texte sans parcelle.")
    assert "review_reasons" not in clear["metadata"]
    assert _arbiter_blocks(clear["facts"], clear["metadata"]) == set()


@pytest.mark.parametrize("title", ["RELEVÉ DE PROPRIÉTÉ", "R E L E V E DE P R 0 P R I E T E"])
def test_a_property_record_of_other_parcels_does_not_oppose_the_plot(title: str) -> None:
    assert _values("land_surface_m2", PLOT, f"{title} : parcelle B 88, contenance de 21 a 07 ca, terre.") == [420.0]


def test_a_share_of_the_ground_is_not_a_clear_plot() -> None:
    text = "Maison cadastrée AB n° 12 pour une contenance de 00 ha 04 a 20 ca, avec les 50/10.000èmes du sol."
    [(value, reasons)] = _ai_reasons("land_surface_m2", 420, text)
    assert value == 420.0 and "land_plot_unverified" in reasons
    assert _values("land_surface_m2", text) == []


@pytest.mark.parametrize(
    "text",
    [
        "Terrain cadastré section AB 12 et section AB 13A pour une contenance de 4 a 20 ca",
        "Terrain cadastré section DE 12 et DE 13 pour une contenance de 4 a 20 ca",
        "Terrain cadastré section C n° 1012 à 1013 pour une contenance de 4 a 20 ca",
    ],
)
def test_a_second_parcel_written_otherwise_is_counted(text: str) -> None:
    assert _values("land_surface_m2", text) == []
    [(_value, reasons)] = _ai_reasons("land_surface_m2", 420, text)
    assert "land_plot_unverified" in reasons
