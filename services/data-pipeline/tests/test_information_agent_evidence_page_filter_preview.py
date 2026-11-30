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
from tests.test_information_agent_evidence import FILLER, _long_pdf

ASSET_ID = "0f8fad5b-d9cb-469f-a165-70867728950e"
LINE_RE = re.compile(r"^(?:## [a-z_]+|- [a-z_]+: (?:[a-z0-9_]+|\[(?:\d+(?:, \d+)*)?\]))$")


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
    assert all(LINE_RE.match(line) for line in lines), lines
    output = "\n".join(lines)
    for private in ("Durand", "Martin", "Exempleville", "cahier-durand", "appartement", "64"):
        assert private not in output
    values = dict(line[2:].split(": ", 1) for line in lines[1:])
    assert values["status"] == "completed" and values["scope"] == "filtered_v1"
    assert values["first_annex_page"] == "20" and values["annex_bound"] == "20"
    assert values["pv_or_lease_pages"] == "[21]"
    # Page 4 : un occupant nommé l'exclut (le nom n'est jamais écrit).
    assert values["named_occupant_pages"] == "[4]" and values["excluded_named_occupant"] == "[4]"
    assert values["retained_pages"] == "[1, 2, 3]" and values["sample_pages"] == "[]"
    assert values["excluded_annex"] == "[" + ", ".join(str(page) for page in range(20, 31)) + "]"
    assert values["model_windows"] == "1"


def test_a_value_that_is_not_a_code_never_reaches_the_summary() -> None:
    assert preview._code("cahier_conditions_vente") == "cahier_conditions_vente"
    assert preview._code("Monsieur Durand") == "invalid"
    assert preview._pages([1, "Durand", True, 3]) == "[1, 3]"
    assert preview._number("Durand") == "null"


@pytest.mark.parametrize("argv", [[], ["Durand"], [ASSET_ID, "extra"], ["0F8FAD5B-D9CB-469F-A165-70867728950E;x"]])
def test_the_preview_refuses_anything_but_one_asset_identifier(argv: list[str], capsys) -> None:
    assert preview.main(argv) == 2
    assert "Durand" not in capsys.readouterr().err
