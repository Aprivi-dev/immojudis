"""Vente exclue de la lecture automatique des pièces (``public.document_reading_exclusions``) : aucune pièce jointe reçue
par l'agent n'est lue, envoyée au modèle ni transformée en information. Le corps du message n'est pas une pièce."""

from __future__ import annotations

import httpx
import pytest

import src.information_agent_evidence as evidence
import src.information_agent_evidence_page_filter_preview as preview
from src.enrichment import llm_client
from src.information_agent_evidence_rows import attachment_reading_excluded, case_recipient_opposed
from src.information_agent_semantic import PhotoSemanticAnalysis, semantic_lot_context
from tests.test_information_agent_evidence import (
    SEMANTIC_SETTINGS,
    _ExtractionQueue,
    _long_pdf,
    _pdf_bytes,
    _pixmap_png,
    _WindowClient,
)

SURFACE = "Surface habitable : 87 m2 - 4 pieces"


class _Queue(_ExtractionQueue):
    """La file du worker, avec la liste des ventes exclues : ``excluded_from`` est le rang (dès 1) de la première
    lecture de la liste qui trouve la vente exclue ; ``status`` autre que 200 : liste illisible
    (``precheck_status`` : dès la lecture faite avant de prendre une pièce)."""

    def __init__(
        self,
        contents: list[bytes],
        *,
        excluded_from: int | None = None,
        status: int = 200,
        precheck_status: int = 200,
    ) -> None:
        super().__init__(contents)
        self.excluded_from = excluded_from
        self.status = status
        self.precheck_status = precheck_status
        self.list_reads = 0
        self.downloads = 0

    def respond(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/rpc/sales_excluded_from_document_reading"):
            assert request.method == "GET"
            if request.url.params["p_sale_ids"] == "{}":
                return httpx.Response(self.precheck_status, json=[])
            assert request.url.params["p_sale_ids"] == "{sale-a}"
            self.list_reads += 1
            excluded = self.excluded_from is not None and self.list_reads >= self.excluded_from
            return httpx.Response(self.status, json=["sale-a"] if excluded else [])
        if request.url.path.startswith("/storage/"):
            self.downloads += 1
        return super().respond(request)


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> _WindowClient:
    client = _WindowClient()
    monkeypatch.setattr(llm_client, "create_llm_client", lambda: client)
    monkeypatch.setattr(evidence, "fetch_sale_lot_context", lambda *_args: semantic_lot_context([], None))
    return client


def _assert_closed_without_reading(queue: _Queue) -> None:
    row = queue.row()
    assert (row["status"], row["error_code"]) == ("unsupported", "READING_EXCLUDED")
    assert row["error_message"] == evidence.READING_EXCLUDED_MESSAGE
    assert not row["extracted_text"] and row["pages"] == [] and row["extracted_facts"] == []
    assert queue.candidate_posts == []
    # Le dossier passe en relecture : un administrateur ouvre la pièce lui-même.
    assert queue.case_reviews == 1


def test_an_attachment_of_an_excluded_sale_is_neither_downloaded_nor_read(monkeypatch, model) -> None:
    queue = _Queue([_pdf_bytes(SURFACE)], excluded_from=1)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    _assert_closed_without_reading(queue)
    assert (queue.downloads, len(model.prompts)) == (0, 0)


def test_an_exclusion_arrived_during_the_reading_stops_it_before_the_model(monkeypatch, model) -> None:
    queue = _Queue([_pdf_bytes(SURFACE)], excluded_from=2)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    _assert_closed_without_reading(queue)
    assert (queue.downloads, len(model.prompts)) == (1, 0)


def test_an_exclusion_arrived_during_the_reading_by_the_model_leaves_no_fact(monkeypatch, model) -> None:
    queue = _Queue([_pdf_bytes(SURFACE)], excluded_from=3)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    _assert_closed_without_reading(queue)
    assert len(model.prompts) == 1


def test_a_reading_in_several_passes_is_closed_and_emptied_by_an_exclusion(monkeypatch, model) -> None:
    queue = _Queue([_long_pdf(3)], excluded_from=1)
    queue.row().update(
        extracted_text="--- page 1 ---\ntexte",
        pages=[{"page": 1, "chars": 5, "method": "pymupdf_text"}],
        extracted_facts=[{"fact_key": "surface_m2"}],
    )
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    _assert_closed_without_reading(queue)


def test_a_photo_is_not_sent_once_the_sale_is_excluded(monkeypatch) -> None:
    calls: list[object] = []
    monkeypatch.setattr(
        evidence,
        "run_configured_photo_analysis",
        lambda *args, **_kwargs: calls.append(args) or PhotoSemanticAnalysis("completed"),
    )
    settings = {
        "information_agent_evidence_ocr_enabled": False,
        "information_agent_evidence_vision_enabled": True,
    }
    for excluded_from, sent in ((None, 1), (2, 1)):
        queue = _Queue([_pixmap_png()], excluded_from=excluded_from)
        queue.assets["asset-0"][0].update(mime_type="image/png", original_filename="photo.png")
        queue.run_pass(monkeypatch, settings=settings)
        assert len(calls) == sent
    _assert_closed_without_reading(queue)


def test_an_exclusion_arrived_between_two_windows_stops_the_reading_after_the_first(monkeypatch, model) -> None:
    # 30 pages de texte : plusieurs fenêtres dans le même passage. La liste est relue avant chacune.
    allowed = _Queue([_long_pdf(30)])
    allowed.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    assert len(model.prompts) >= 2
    model.prompts.clear()
    queue = _Queue([_long_pdf(30)], excluded_from=3)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    _assert_closed_without_reading(queue)
    assert len(model.prompts) == 1


@pytest.mark.parametrize("list_reads_before", [0, 1])
def test_a_list_unreadable_during_the_reading_gives_the_attempt_back(monkeypatch, model, list_reads_before) -> None:
    queue = _Queue([_pdf_bytes(SURFACE)])
    respond = queue.respond

    def failing(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/rpc/sales_excluded_from_document_reading"):
            queue.status = 200 if queue.list_reads < list_reads_before else 503
        return respond(request)

    monkeypatch.setattr(queue, "respond", failing)
    with pytest.raises(evidence.ExclusionsUnreadable):
        queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    row = queue.row()
    assert (row["status"], row["attempts"], row["locked_at"]) == ("queued", 0, None)
    assert (queue.downloads, len(model.prompts), queue.candidate_posts) == (list_reads_before, 0, [])


@pytest.mark.parametrize("status", [404, 503])
def test_a_batch_takes_no_piece_while_the_list_is_unreadable(monkeypatch, model, status) -> None:
    # 404 : fonction pas encore créée en base ; 503 : base indisponible.
    queue = _Queue([_pdf_bytes(SURFACE)], precheck_status=status)
    settings = {
        **SEMANTIC_SETTINGS,
        "supabase_url": "https://local.example.test",
        "supabase_service_role_key": "fixture-key",
    }
    monkeypatch.setattr(evidence, "load_settings", lambda: settings)
    monkeypatch.setattr(evidence, "run_arbitration_pass", lambda *_args: pytest.fail("arbitration"))
    real_client = httpx.Client
    monkeypatch.setattr(
        evidence.httpx, "Client", lambda **_kwargs: real_client(transport=httpx.MockTransport(queue.respond))
    )
    with pytest.raises(httpx.HTTPStatusError):
        evidence.run_information_agent_evidence_batch(limit=5)
    assert queue.claim_limits == []
    assert (queue.row()["attempts"], queue.downloads, len(model.prompts)) == (0, 0, 0)


def test_the_body_of_the_message_is_not_an_attachment(monkeypatch, model) -> None:
    queue = _Queue([b"La surface habitable est de 87 m2."], excluded_from=1)
    queue.assets["asset-0"][0].update(
        mime_type="text/plain", original_filename="message.txt", metadata={"evidence_kind": "email_body"}
    )
    monkeypatch.setattr(evidence, "fetch_existing_message_fact_values", lambda *_args: {})
    queue.run_pass(monkeypatch, settings={"information_agent_evidence_ocr_enabled": False})
    assert (queue.row()["status"], queue.list_reads) == ("completed", 0)


def test_the_preview_of_the_page_filter_refuses_a_piece_of_an_excluded_sale() -> None:
    queue = _Queue([_pdf_bytes(SURFACE)], excluded_from=1)
    with httpx.Client(transport=httpx.MockTransport(queue.respond)) as client:
        lines = preview.run_preview(
            "asset-0", client=client, base_url="https://local.example.test", key="fixture-key", ocr_enabled=False
        )
    assert lines == ["## page_filter_preview", "- status: reading_excluded"]
    assert queue.downloads == 0


@pytest.mark.parametrize("read", [attachment_reading_excluded, case_recipient_opposed])
@pytest.mark.parametrize("payload", ["", {}, True, ["another-id"], [None]])
def test_an_answer_of_another_shape_is_never_taken_for_an_authorization(read, payload) -> None:
    transport = httpx.MockTransport(lambda _request: httpx.Response(200, json=payload))
    with httpx.Client(transport=transport) as client, pytest.raises(RuntimeError):
        read(client, "https://local.example.test", "fixture-key", "id-a")
