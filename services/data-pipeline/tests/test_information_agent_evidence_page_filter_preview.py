"""Aperçu du filtre des pages sur une pièce réelle (``information_agent_evidence_page_filter_preview``) : lectures
seules, aucun appel à l'IA, un résumé fait seulement de nombres et de codes."""

from __future__ import annotations

import hashlib
import re
from datetime import date

import httpx
import pytest

import src.information_agent_evidence_page_filter as page_filter
from src import information_agent_evidence_page_filter_preview as preview
from src.enrichment import llm_client
from src.information_agent_evidence_annexes import (
    PAGE_INDICATOR_KEYS,
    occupancy_context_codes,
    page_indicator_codes,
    page_indicators,
    weak_formula_context_codes,
)
from src.information_agent_evidence_progress import EvidenceAnalysis
from tests.test_information_agent_evidence import FILLER, _long_pdf

pytestmark = pytest.mark.usefixtures("sale_open_to_attachment_reading")
ASSET_ID = "0f8fad5b-d9cb-469f-a165-70867728950e"
LINE_RE = re.compile(r"^(?:## [a-z_]+|- [a-z_]+: (?:[a-z0-9_]+|\[(?:\d+(?:, \d+)*)?\]))$")
# Une page du résumé des indicateurs : rôles (codes), cohérence (booléen), marqueurs (code, entier, booléen).
_MARKER = r"[a-z0-9_]+(?::[a-z0-9_]+)? line=(?:\d+|null) head=(?:true|false)"
INDICATOR_LINE_RE = re.compile(
    r"^(?:## page_filter_indicators|- reread: not_pdf|- page_\d+: roles=[a-z_]+(?:,[a-z_]+)*"
    rf" (?:reread=missing|consistent=(?:true|false) markers=(?:none|{_MARKER}(?:; {_MARKER})*)))$"
)


def _cahier() -> bytes:
    return _long_pdf(
        30,
        texts={
            1: "CAHIER DES CONDITIONS DE VENTE. Saisie contre Monsieur Durand, à Exempleville. " + FILLER,
            4: "DESIGNATION. Un appartement d'une superficie de 64,35 m2, loué à Madame Martin. " + FILLER,
            20: "ANNEXES\n" + FILLER,
            21: "PROCES-VERBAL DE DESCRIPTION\nNous nous sommes transportés chez Monsieur Durand. " + FILLER,
        },
    )


def test_the_preview_reads_only_and_writes_only_numbers_and_codes(monkeypatch) -> None:
    content = _cahier()
    asset = {
        "id": ASSET_ID,
        "sale_id": "sale-a",
        "storage_bucket": "information-agent-evidence",
        "storage_path": "case/message/cahier-durand.pdf",
        "original_filename": "cahier-durand.pdf",
        "mime_type": "application/pdf",
        "size_bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }
    requests: list[tuple[str, str]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append((request.method, request.url.path))
        assert request.method == "GET", "l'aperçu n'écrit jamais"
        if request.url.path.endswith("/rest/v1/information_agent_evidence_assets"):
            return httpx.Response(200, json=[asset])
        if request.url.path.endswith(asset["storage_path"]):
            return httpx.Response(200, content=content)
        raise AssertionError(f"Unexpected request: {request.url}")

    monkeypatch.setattr(llm_client, "create_llm_client", lambda: pytest.fail("aucun appel à l'IA"))
    monkeypatch.setattr(page_filter, "_today", lambda: date(2027, 1, 1))
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        lines = preview.run_preview(
            ASSET_ID, client=client, base_url="https://local.example.test", key="fixture-key", ocr_enabled=False
        )

    assert [method for method, _path in requests] == ["GET", "GET"]
    split = lines.index("## page_filter_indicators")
    summary, indicators = lines[:split], lines[split:]
    assert all(LINE_RE.match(line) for line in summary), summary
    assert all(INDICATOR_LINE_RE.match(line) for line in indicators), indicators
    output = "\n".join(lines)
    for private in ("Durand", "Martin", "Exempleville", "cahier-durand", "appartement", "64"):
        assert private not in output
    values = dict(line[2:].split(": ", 1) for line in summary if line.startswith("- "))
    assert values["status"] == "completed" and values["scope"] == "filtered_v1"
    assert values["first_annex_page"] == "20" and values["annex_bound"] == "20"
    assert values["pv_or_lease_pages"] == "[21]"
    # Page 4 : un occupant nommé l'exclut (le nom n'est jamais écrit).
    assert values["named_occupant_pages"] == "[4]" and values["excluded_named_occupant"] == "[4]"
    assert values["retained_pages"] == "[1, 2, 3]" and values["sample_pages"] == "[]"
    assert values["excluded_annex"] == "[" + ", ".join(str(page) for page in range(20, 31)) + "]"
    assert values["model_windows"] == "1"
    # Indicateurs : pages 1 à 10, première page d'annexes, pages de procès-verbal ou de bail ; codes seulement.
    pages = {line.split(":", 1)[0][2:]: line.split(": ", 1)[1] for line in indicators[1:]}
    assert list(pages) == [f"page_{number}" for number in (*range(1, 11), 20, 21)]
    assert pages["page_1"] == "roles=head_page consistent=true markers=none"
    assert pages["page_4"] == "roles=head_page consistent=true markers=named_occupant line=1 head=true"
    assert pages["page_20"] == "roles=first_annex_page consistent=true markers=annex_heading line=1 head=true"
    assert pages["page_21"] == (
        "roles=first_pv_or_lease_page,pv_or_lease_page consistent=true"
        " markers=pv_title line=1 head=true; pv_body_formula:transporte line=2 head=true"
    )


def test_a_value_that_is_not_a_code_never_reaches_the_summary() -> None:
    assert preview._code("cahier_conditions_vente") == "cahier_conditions_vente"
    assert preview._code("Monsieur Durand") == "invalid"
    assert preview._pages([1, "Durand", True, 3]) == "[1, 3]"
    assert preview._number("Durand") == "null"


@pytest.mark.parametrize("argv", [[], ["Durand"], [ASSET_ID, "extra"], ["0F8FAD5B-D9CB-469F-A165-70867728950E;x"]])
def test_the_preview_refuses_anything_but_one_asset_identifier(argv: list[str], capsys) -> None:
    assert preview.main(argv) == 2
    assert "Durand" not in capsys.readouterr().err


def test_a_failure_writes_only_the_type_of_the_error(monkeypatch, capsys, tmp_path) -> None:
    # Le fichier est introuvable : le message de l'erreur HTTP porte l'URL et le chemin (nom de la personne compris).
    storage_path = "case/message/cahier-durand.pdf"
    asset = {
        "id": ASSET_ID,
        "sale_id": "sale-a",
        "storage_bucket": "information-agent-evidence",
        "storage_path": storage_path,
        "original_filename": "cahier-durand.pdf",
        "mime_type": "application/pdf",
        "size_bytes": 10,
        "sha256": "0" * 64,
    }

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/rest/v1/information_agent_evidence_assets"):
            return httpx.Response(200, json=[asset])
        return httpx.Response(404, json={"message": f"Object not found: {storage_path}"})

    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(
        preview,
        "load_settings",
        lambda: {"supabase_url": "https://secret-project.example.test", "supabase_service_role_key": "key"},
    )
    real_client = httpx.Client
    monkeypatch.setattr(
        preview.httpx, "Client", lambda **_kwargs: real_client(transport=httpx.MockTransport(respond))
    )

    assert preview.main([ASSET_ID]) == 1

    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert output.strip() == "Aperçu en échec : HTTPStatusError"
    for private in ("durand", "secret-project", "storage", "case/message", ASSET_ID):
        assert private not in output.lower()
    assert not summary.exists()


# Explication de l'aperçu (30/11/2026) : ce qui rend vrai chaque indicateur d'une page, en codes, rangs de ligne et
# booléens ; jamais le texte. La détection (``page_indicators``) ne change pas.
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "PROCÈS-VERBAL DE DESCRIPTION\nNous nous sommes transportés chez Monsieur Durand, où étant.",
            [
                ("pv_title", 1, True),
                ("pv_body_formula:ou_etant", 2, True),
                ("pv_body_formula:transporte", 2, True),
            ],
        ),
        # « Requérant » seul : un code d'information, qui ne rend vrai aucun indicateur (30/11/2026).
        (
            "Clauses et conditions de la vente.\nRésumé.\nSuite.\n"
            "Poursuivie à la requête de la banque, ci-après le requérant.",
            [("weak:requerant", 4, False)],
        ),
        (
            "Nous sommes transportés au lieu désigné,\nà la requête du requérant, assisté de deux témoins.",
            [("pv_body_formula:transporte", 1, True), ("weak:assiste_de", 2, True), ("weak:requerant", 2, True)],
        ),
        ("Contrat de bail\nLogement de 45 m².", [("lease_title", 1, True)]),
        ("Annexe au cahier des charges – bail d'habitation\nLogement de 45 m².", [("title_after_colon", 1, True)]),
        (
            "Article 12\n\nConditions\nOccupation\nEntre les soussignés Madame Martin\net le bailleur\n"
            "Loyer mensuel : 650 euros",
            [
                ("lease_body:entre_les_soussignes", 4, False),
                ("lease_body:bailleur", 5, False),
                ("lease_body:loyer_mensuel", 6, False),
            ],
        ),
        # Une formule faible seule ne rend pas vrai le corps d'un bail : aucun code.
        ("Conditions\nLoyer mensuel : 650 euros.", []),
        (
            "Désignation\nLe bien est actuellement loué à Monsieur Durand.",
            [("named_occupant", 2, True)],
        ),
        (
            "Dressé par Maître X, commissaire de justice.\nLes lieux sont occupés par la famille.",
            [("occupancy_formula", 2, True), ("bailiff_mention", 1, True)],
        ),
        (
            "SOMMAIRE\n1. Désignation ........ 4\nANNEXES ........ 19",
            [("annex_heading", 3, True), ("table_of_contents", 1, True)],
        ),
        ("Fin du cahier.\nSuite.\nAutre.\nANNEXES\nPlan", [("annex_heading", 4, False)]),
    ],
)
def test_each_marker_gives_its_code_and_the_rank_of_its_line(text: str, expected: list) -> None:
    codes = [(hit["code"], hit["line"], hit["head"]) for hit in page_indicator_codes(text)]
    assert codes == expected


INDICATOR_CORPUS = (
    "PROCÈS-VERBAL\nDE DESCRIPTION\ndes lieux situés à Paris.",
    "P R O C È S - V E R B A L   D E   D E S C R I P T I O N\ndes lieux.",
    "PR0CES-VERBAL DE DESCRIPTI0N\ndes lieux.",
    "P.V. de description\ndes lieux situés à Paris.",
    "Bail à usage d'habitation\nEntre les soussignés.",
    "BAIL MIXTE\nEntre les soussignés.",
    "Constat descriptif\ndes lieux.",
    "Pièce n° 4 : Bail à usage d'habitation",
    "Pièce n°3 du cahier des conditions de vente : procès-verbal de description\nDes lieux à Paris.",
    "Je me suis transporté sur place, assisté de deux témoins.",
    "Je me suis rendu ce jour à l'adresse indiquée.",
    "Le requérant nous a remis les clés ; les lieux sont occupés par une famille.",
    "La vente est poursuivie à la requête de la banque, ci-après le requérant.",
    "Où étant, en présence du requérant, nous avons procédé à la description.",
    "Le preneur versera chaque mois son loyer.",
    "Conditions particulières. Loyer mensuel : 650 euros. Dépôt de garantie : 650 euros.",
    "Occupation : le bien est loué suivant bail du 1er mars 2020 moyennant un loyer mensuel de 650 euros.",
    "Conformément au Procès-verbal de description annexé, le bien est occupé.",
    "Le bien est loué à M. Durand suivant bail ; Madame Martin, occupante.",
    "TABLE DES MATIÈRES\nDésignation\nOccupation\nANNEXES",
    "Désignation p. 4\nANNEXES p. 19\nOccupation p. 6",
    "ANNEXE 1          12\nPlan cadastral de la parcelle.",
    "Nous, commissaire de justice, constatons que les lieux sont occupés par la partie saisie.",
    "Clause d'occupation : le bien est loué suivant bail.",
    "",
)
PV_OR_LEASE_CODES = ("pv_title", "lease_title", "title_after_colon", "pv_body_formula:", "lease_body:")


@pytest.mark.parametrize("text", INDICATOR_CORPUS)
def test_every_true_indicator_has_a_code_and_a_false_one_has_none(text: str) -> None:
    indicators = page_indicators(text)
    codes = [str(hit["code"]) for hit in page_indicator_codes(text)]
    families = {key: [code for code in codes if code == key] for key in PAGE_INDICATOR_KEYS}
    families["pv_or_lease"] = [code for code in codes if code.startswith(PV_OR_LEASE_CODES)]
    families["pv_weak_formula"] = [code for code in codes if code.startswith("weak:")]
    assert {key: bool(found) for key, found in families.items()} == indicators, text
    for hit in page_indicator_codes(text):
        assert set(hit) == {"code", "line", "head"}
        assert isinstance(hit["line"], int) and not isinstance(hit["line"], bool) and hit["line"] >= 1
        assert hit["head"] is (hit["line"] <= 3)


def test_the_context_of_the_occupancy_formula_is_given_by_codes() -> None:
    formula = "Les lieux sont occupés par la famille."
    pages = [
        {"page": number, "chars": 10, **page_indicators(text)}
        for number, text in (
            (5, "Dressé par Maître X, commissaire de justice."),
            (6, formula),
            (8, "Désignation des biens."),
            (9, formula),
            (11, "PROCÈS-VERBAL DE DESCRIPTION"),
            (12, formula),
        )
    ]
    assert occupancy_context_codes(pages, 6) == ["occupancy_formula_with_bailiff:previous_page"]
    assert occupancy_context_codes(pages, 9) == []
    assert occupancy_context_codes(pages, 12) == ["occupancy_formula_with_report:previous_page"]
    assert occupancy_context_codes(pages, 5) == []
    # Une page sans ses indicateurs : aucun code.
    assert occupancy_context_codes([*pages, {"page": 13, "chars": 10}], 6) == []


def test_the_context_of_a_weak_formula_is_given_by_codes() -> None:
    weak = "Le requérant nous a remis les clés."
    pages = [
        {"page": number, "chars": 10, **page_indicators(text)}
        for number, text in ((3, weak), (6, "PROCÈS-VERBAL DE DESCRIPTION"), (7, weak), (8, weak), (10, weak))
    ]
    assert weak_formula_context_codes(pages, 3) == []
    assert weak_formula_context_codes(pages, 7) == ["weak_formula_with_report:previous_page"]
    assert weak_formula_context_codes(pages, 8) == ["weak_formula_with_report:previous_page"]
    assert weak_formula_context_codes(pages, 10) == []
    assert weak_formula_context_codes(pages, 6) == []
    # Une page sans ses indicateurs : aucun code.
    assert weak_formula_context_codes([*pages, {"page": 11, "chars": 10}], 7) == []


def _cahier_with_a_requerant_on_page_3() -> bytes:
    # Le vrai cahier de 169 pages (30/11/2026), en texte synthétique : « requérant » hors tête de la page 3 (le
    # créancier poursuivant), désignation page 2, mise à prix page 4, titre d'un procès-verbal en tête de la page 6.
    return _long_pdf(
        12,
        texts={
            1: "CAHIER DES CONDITIONS DE VENTE\nSaisie contre Monsieur Durand, à Exempleville.\n" + FILLER,
            2: "DÉSIGNATION DES BIENS\nUn appartement à Exempleville.\n" + FILLER,
            3: "Clauses et conditions\nde la vente.\n" + FILLER + "\n" + FILLER
            + "\nPoursuivie à la requête de la société BANQUE EXEMPLE, ci-après le requérant.\n",
            4: "MISE À PRIX\nLes biens seront adjugés sur la mise à prix de 50 000 euros.\n",
            6: "Document joint\nPROCÈS-VERBAL DE DESCRIPTION\nChez Monsieur Durand.\n",
            7: "Le requérant nous a remis les clés.\n",
        },
    )


def test_a_requerant_alone_on_page_3_no_longer_excludes_the_cahier_and_the_signals_are_codes(monkeypatch) -> None:
    content = _cahier_with_a_requerant_on_page_3()
    asset = {
        "id": ASSET_ID,
        "sale_id": "sale-a",
        "storage_bucket": "information-agent-evidence",
        "storage_path": "case/message/cahier-durand.pdf",
        "original_filename": "cahier-durand.pdf",
        "mime_type": "application/pdf",
        "size_bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET", "l'aperçu n'écrit jamais"
        if request.url.path.endswith("/rest/v1/information_agent_evidence_assets"):
            return httpx.Response(200, json=[asset])
        return httpx.Response(200, content=content)

    monkeypatch.setattr(llm_client, "create_llm_client", lambda: pytest.fail("aucun appel à l'IA"))
    monkeypatch.setattr(page_filter, "_today", lambda: date(2027, 1, 1))
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        lines = preview.run_preview(
            ASSET_ID, client=client, base_url="https://local.example.test", key="fixture-key", ocr_enabled=False
        )

    split = lines.index("## page_filter_indicators")
    summary, indicators = lines[:split], lines[split:]
    assert all(LINE_RE.match(line) for line in summary), summary
    assert all(INDICATOR_LINE_RE.match(line) for line in indicators), indicators
    output = "\n".join(lines)
    for private in ("Durand", "Exempleville", "BANQUE", "appartement", "50", "cahier-durand"):
        assert private not in output
    values = dict(line[2:].split(": ", 1) for line in summary if line.startswith("- "))
    # Le « requérant » de la page 3 n'ouvre plus l'exclusion : le procès-verbal commence page 6, la page 7 le suit.
    assert values["pv_or_lease_pages"] == "[6, 7]" and values["annex_bound"] == "6"
    assert values["retained_pages"] == "[1, 2, 3, 4, 5]"
    # Signaux de champ des pages 1 à 20 : la désignation et la mise à prix avant le procès-verbal.
    signals = summary[summary.index("## page_filter_signals") :]
    assert signals == [
        "## page_filter_signals",
        "- signal_head_pages: 20",
        "- signal_price: [4]",
        "- signal_surface: []",
        "- signal_land: []",
        "- signal_rooms: []",
        "- signal_occupancy: []",
        "- signal_designation: [2]",
        "- signal_standard_clause: []",
    ]
    pages = {line.split(":", 1)[0][2:]: line.split(": ", 1)[1] for line in indicators[1:]}
    assert pages["page_3"] == "roles=head_page consistent=true markers=weak:requerant line=5 head=false"
    assert pages["page_6"] == (
        "roles=head_page,first_pv_or_lease_page,pv_or_lease_page consistent=true markers=pv_title line=2 head=true"
    )
    assert pages["page_7"] == (
        "roles=head_page,pv_or_lease_page consistent=true"
        " markers=weak:requerant line=1 head=true; weak_formula_with_report:previous_page line=1 head=true"
    )


def _cahier_with_a_suspect_page_3() -> bytes:
    # Page 3 du corps du cahier : les faux positifs soupçonnés sur le vrai cahier de 169 pages, avec des noms.
    return _long_pdf(
        12,
        texts={
            1: "CAHIER DES CONDITIONS DE VENTE\nSaisie contre Monsieur Durand, à Exempleville.\n" + FILLER,
            3: "DÉSIGNATION DES BIENS\n"
            "Un appartement de 64 m2 à Exempleville.\n"
            "Le commissaire de justice, Maître Lefebvre, a dressé son acte.\n"
            "Les lieux sont occupés par Monsieur Durand.\n"
            "Le preneur, Madame Martin, verse un loyer mensuel de 650 euros.\n",
        },
    )


def test_the_indicators_of_a_page_that_opens_an_exclusion_are_codes_integers_and_booleans(monkeypatch) -> None:
    content = _cahier_with_a_suspect_page_3()
    asset = {
        "id": ASSET_ID,
        "sale_id": "sale-a",
        "storage_bucket": "information-agent-evidence",
        "storage_path": "case/message/cahier-durand.pdf",
        "original_filename": "cahier-durand.pdf",
        "mime_type": "application/pdf",
        "size_bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET", "l'aperçu n'écrit jamais"
        if request.url.path.endswith("/rest/v1/information_agent_evidence_assets"):
            return httpx.Response(200, json=[asset])
        return httpx.Response(200, content=content)

    monkeypatch.setattr(llm_client, "create_llm_client", lambda: pytest.fail("aucun appel à l'IA"))
    monkeypatch.setattr(page_filter, "_today", lambda: date(2027, 1, 1))
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        lines = preview.run_preview(
            ASSET_ID, client=client, base_url="https://local.example.test", key="fixture-key", ocr_enabled=False
        )

    split = lines.index("## page_filter_indicators")
    values = dict(line[2:].split(": ", 1) for line in lines[:split] if line.startswith("- "))
    assert values["pv_or_lease_pages"] == "[3]" and values["retained_pages"] == "[1, 2]"
    indicators = lines[split:]
    assert all(INDICATOR_LINE_RE.match(line) for line in indicators), indicators
    output = "\n".join(lines)
    for private in ("Durand", "Martin", "Lefebvre", "Exempleville", "appartement", "64", "650", "cahier-durand"):
        assert private not in output
    assert indicators[3] == (
        "- page_3: roles=head_page,first_pv_or_lease_page,pv_or_lease_page consistent=true markers="
        "lease_body:preneur line=5 head=false; lease_body:loyer_mensuel line=5 head=false; "
        "named_occupant line=4 head=false; occupancy_formula line=4 head=false; bailiff_mention line=3 head=true; "
        "occupancy_formula_with_report line=4 head=false; occupancy_formula_with_bailiff line=4 head=false"
    )
    assert [line.split(":", 1)[0] for line in indicators[1:]] == [f"- page_{number}" for number in range(1, 11)]


def test_the_indicator_summary_never_writes_a_value_that_is_not_a_code(monkeypatch) -> None:
    content = _long_pdf(2, texts={1: "PROCÈS-VERBAL DE DESCRIPTION\nChez Monsieur Durand."})
    analysis = preview.filter_model_pages(
        preview.analyze_evidence_bytes(
            content, filename="piece.pdf", declared_mime_type="application/pdf", ocr_enabled=False
        ),
        sample_seed=ASSET_ID,
    )
    assert isinstance(analysis, EvidenceAnalysis)
    assert preview.indicator_lines(analysis, None) == ["## page_filter_indicators", "- reread: not_pdf"]
    missing = preview.indicator_lines(analysis, {})[1]
    assert missing == "- page_1: roles=head_page,first_pv_or_lease_page,pv_or_lease_page reread=missing"
    # Un code qui ne serait pas un code (texte, nom) n'est jamais écrit.
    monkeypatch.setattr(
        preview, "page_indicator_codes", lambda _raw: [{"code": "Monsieur Durand", "line": "Durand", "head": "oui"}]
    )
    line = preview.indicator_lines(analysis, {1: "x", 2: "y"})[1]
    assert "Durand" not in line and line.endswith("markers=invalid line=null head=false")
