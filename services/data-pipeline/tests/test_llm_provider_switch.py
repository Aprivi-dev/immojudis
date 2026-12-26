"""Passage des appels de texte de Replicate à Claude (22/11/2026) : ce qui ne doit pas bouger.

- Aucune empreinte ne suit le fournisseur : une lecture déjà faite par Qwen reste à jour avec Claude, sans appel.
  Seules les ventes nouvelles, ou dont le texte change, passent par le nouveau fournisseur.
- Le filtrage des noms est le même pour Claude que pour Replicate : il est fait par les appelants.
- La clé de l'API Anthropic n'est donnée qu'aux étapes des workflows qui appellent l'IA.

Faux client du SDK, aucun appel réseau ni payant.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from src import document_reading
from src.config import load_settings
from src.enrichment import anthropic_reader as reader_module
from src.enrichment import extract_structured as extraction
from src.enrichment.anthropic_reader import HAIKU, AnthropicTextClient
from src.information_agent_semantic import run_configured_semantic_analysis
from src.storage.pdf_persistence_rows import _enrichment_revision_for_sale
from tests.test_fact_fingerprint_chunk_size import _long_document_sale
from tests.test_information_agent_semantic import PERSONAL_PAGE
from tests.test_llm_grounding import CONTEXT_WITH_NAME, NAME

WORKFLOWS = Path(__file__).resolve().parents[3] / ".github" / "workflows"
KEY = "ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}"


class FakeMessages:
    def __init__(self, text: str = "{}") -> None:
        self.text = text
        self.created: list[dict[str, Any]] = []

    def count_tokens(self, **_kwargs: Any) -> Any:
        raise AssertionError("short requests are never counted")

    def create(self, **kwargs: Any) -> Any:
        self.created.append(kwargs)
        return SimpleNamespace(
            id=f"msg_{len(self.created)}",
            stop_reason="end_turn",
            content=[SimpleNamespace(type="text", text=self.text)],
            usage=SimpleNamespace(input_tokens=500, output_tokens=300),
        )

    def sent_text(self) -> str:
        return json.dumps(self.created, ensure_ascii=False)


@pytest.fixture
def no_ledger(monkeypatch: pytest.MonkeyPatch) -> None:
    """Budget sans stockage : réservation et télémétrie ne font rien, le contrôle du prix et du palier tourne."""
    for name in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(reader_module, "reserve_llm_request", lambda **_kwargs: "res-1")
    monkeypatch.setattr(reader_module, "record_llm_request_ceiling", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(reader_module, "record_llm_request", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(reader_module, "record_prediction", lambda *_args, **_kwargs: None)


def _claude(messages: FakeMessages) -> AnthropicTextClient:
    return AnthropicTextClient(model=HAIKU, client=SimpleNamespace(messages=messages))


class ReplicateLikeClient:
    """Le client Replicate tel que le voit la passe des faits : son modèle est REPLICATE_MODEL."""

    model = "test-model"

    def __init__(self) -> None:
        self.calls = 0

    def is_available(self) -> bool:
        return True

    def generate_json(self, _system: str, _user: str) -> dict[str, object]:
        self.calls += 1
        return {}


# --- Empreintes des faits (extract_structured, manifeste, cache llm_cache, révision des tâches) -----------------------


def test_facts_read_by_replicate_stay_current_with_claude_and_are_never_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    sale = _long_document_sale(tmp_path, monkeypatch)  # REPLICATE_MODEL=test-model
    monkeypatch.setenv("LLM_FACT_CHUNK_CHARS", "10000")
    monkeypatch.setenv("LLM_PROVIDER", "replicate")
    replicate = ReplicateLikeClient()
    extraction.enrich_sale_with_llm(sale, client=replicate, output_dir=tmp_path / "out")
    assert replicate.calls > 0 and sale.raw_payload["llm_fact_coverage"]["complete"] is True
    input_key = sale.raw_payload["llm_fact_input_key"]
    manifest = sale.raw_payload["llm_fact_context_manifest"]
    revision = _enrichment_revision_for_sale(sale, load_settings(), documents_current=True)

    monkeypatch.setenv("LLM_PROVIDER", "anthropic")

    # The stored fingerprint and manifest are current: no fact pass is planned.
    assert extraction.has_current_fact_analysis(sale) is True
    assert extraction.needs_fact_extraction(sale) is False
    without_manifest = sale.model_copy(deep=True)
    without_manifest.raw_payload.pop("llm_fact_context_manifest")
    assert extraction.has_current_fact_analysis(without_manifest) is True
    # The revision of the enrichment jobs does not move either: nothing is queued again.
    assert _enrichment_revision_for_sale(sale, load_settings(), documents_current=True) == revision
    # A pass run anyway finds every chunk in the cache: Claude is never called.
    messages = FakeMessages()
    again = sale.model_copy(deep=True)
    extraction.enrich_sale_with_llm(again, client=_claude(messages), output_dir=tmp_path / "out")
    assert messages.created == []
    assert again.raw_payload["llm_fact_input_key"] == input_key
    assert again.raw_payload["llm_fact_context_manifest"]["model"] == manifest["model"] == "test-model"


def test_a_sale_read_again_by_claude_keeps_the_fingerprint_of_its_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    sale = _long_document_sale(tmp_path, monkeypatch)
    monkeypatch.setenv("LLM_FACT_CHUNK_CHARS", "10000")
    monkeypatch.setenv("LLM_PROVIDER", "replicate")
    extraction.enrich_sale_with_llm(sale, client=ReplicateLikeClient(), output_dir=tmp_path / "replicate")
    replicate_key = sale.raw_payload["llm_fact_input_key"]
    saved: list[tuple[str, str, str]] = []
    monkeypatch.setattr(
        extraction, "save_cached_result", lambda key, _payload, *, stage, model: saved.append((key, stage, model))
    )

    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    messages = FakeMessages()
    fresh = sale.model_copy(deep=True)
    # Empty local and durable caches (a new sale, or a text that changed): Claude reads it.
    extraction.enrich_sale_with_llm(fresh, client=_claude(messages), output_dir=tmp_path / "claude")

    assert len(messages.created) > 0
    assert fresh.raw_payload["llm_fact_input_key"] == replicate_key
    # The keys of llm_cache are those of the chunks, computed with the fingerprint model; the row names the reader.
    version = str(load_settings()["llm_fact_prompt_version"])
    chunks = extraction.load_llm_fact_context_chunks_for_sale(fresh, chunk_chars=10_000)
    expected = {extraction._fact_chunk_cache_key(chunk, "test-model", version) for chunk in chunks if chunk}
    assert {key for key, stage, _model in saved if stage == "facts"} == expected
    assert {model for _key, stage, model in saved if stage == "facts"} == {"claude-haiku-5-5"}


def test_the_fact_row_names_the_real_reader_without_moving_its_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    from src.storage import supabase_client

    sale = _long_document_sale(tmp_path, monkeypatch)
    monkeypatch.setenv("LLM_FACT_CHUNK_CHARS", "10000")
    output = tmp_path / "claude"
    monkeypatch.setattr(supabase_client, "LLM_EXTRACTIONS_DIR", output)
    extraction.enrich_sale_with_llm(sale, client=_claude(FakeMessages()), output_dir=output)
    row = next(row for row in supabase_client._extraction_rows_for_sale(sale) if row["provider"] == "replicate")

    assert row["model"] == "claude-haiku-5-5"
    assert row["result"]["_reader"] == {"provider": "anthropic", "model": "claude-haiku-5-5"}
    # The row key (source_url, provider, input_hash) is the one of the Replicate era: no second row per sale.
    assert row["input_hash"] == json.loads((output / next(output.glob("*.json")).name).read_text())["_cache"]["key"]

    # A later pass with every chunk in the cache keeps the reader that really read.
    extraction.enrich_sale_with_llm(sale.model_copy(deep=True), client=ReplicateLikeClient(), output_dir=output)
    again = next(row for row in supabase_client._extraction_rows_for_sale(sale) if row["provider"] == "replicate")
    assert again["result"]["_reader"] == {"provider": "anthropic", "model": "claude-haiku-5-5"}


def test_fact_keys_are_pinned() -> None:
    """Valeurs d'origine/main (22/11/2026) : une clé qui bougerait relancerait toutes les extractions."""
    context = "Appartement de 52,3 m2 à Lyon."
    assert (
        extraction._fact_input_cache_key(context, "qwen/qwen3-7-plus", "auction_facts_v1")
        == "3d3926aff9c4bf8770d59f6e6287a3552eff81d2795e696853a7d510adf86702"
    )
    assert (
        extraction._fact_chunk_cache_key(context, "qwen/qwen3-7-plus", "auction_facts_v1")
        == "0ed1a9c1f265236c400e67cfbd58316a935478b64a8bccb20680e80403b15979"
    )


@pytest.mark.parametrize("provider", ["anthropic", "replicate"])
def test_the_fingerprint_model_is_replicate_model_whatever_the_provider(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    from src.config import fact_fingerprint_model

    monkeypatch.setenv("LLM_PROVIDER", provider)
    monkeypatch.delenv("REPLICATE_MODEL", raising=False)
    assert fact_fingerprint_model(load_settings()) == "qwen/qwen3-7-plus"


# --- Empreinte de la lecture des pièces (offre Analyse) -----------------------------------------------------------------


@pytest.mark.parametrize("provider", ["anthropic", "replicate"])
def test_document_reading_fingerprint_does_not_name_the_provider(monkeypatch: pytest.MonkeyPatch, provider: str) -> None:
    monkeypatch.setenv("LLM_PROVIDER", provider)
    manifest = [
        {
            "url": "https://example.test/pv.pdf",
            "label": "PV descriptif",
            "document_type": "pv_huissier",
            "pages": [{"page": 1, "text": "Le bien est occupé par le locataire suivant bail du 1er mars 2020."}],
        }
    ]
    # Valeur d'origin/main (22/11/2026) : la lecture faite par Qwen reste « same_input » avec Claude.
    assert document_reading.input_fingerprint(manifest) == "9cf15659d629dbacd45523bf0d0baa705c0c0c0038a3086e931bdea93992ee96"


# --- Filtrage des noms : le même texte part chez Claude ---------------------------------------------------------------


def test_fact_pass_sends_claude_the_filtered_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_ledger: None) -> None:
    monkeypatch.setenv("LLM_ENABLED", "true")
    monkeypatch.setenv("LLM_FACT_MAX_CHUNKS", "0")

    def load_contexts(sale: Any, **_: object) -> list[str]:
        sale.raw_payload["llm_fact_context_coverage"] = {"total_chunks": 1, "selected_chunks": 1, "complete": True}
        return [CONTEXT_WITH_NAME]

    monkeypatch.setattr(extraction, "load_llm_fact_context_chunks_for_sale", load_contexts)
    monkeypatch.setattr(extraction, "load_cached_result", lambda *_a, **_kw: None)
    monkeypatch.setattr(extraction, "save_cached_result", lambda *_a, **_kw: None)
    messages = FakeMessages()
    sale = extraction.AuctionSale(source_name="test", source_url="https://example.test/sale", raw_text="Maison.")

    extraction.enrich_sale_with_llm(sale, client=_claude(messages), output_dir=tmp_path)

    assert len(messages.created) == 1
    assert NAME not in messages.sent_text() and "un occupant" in messages.sent_text()


def test_document_reading_sends_claude_the_filtered_pages(no_ledger: None) -> None:
    messages = FakeMessages('{"points": []}')
    documents = [
        document_reading.ReadingDocument(
            index=1,
            label="PV de Monsieur Jean DUPONT",
            url="https://example.test/pv.pdf",
            document_type="pv_huissier",
            pages={1: CONTEXT_WITH_NAME},
        )
    ]

    result = document_reading.read_sale_documents(documents, generate_json=_claude(messages).generate_json_once)

    assert result.status == "completed" and len(messages.created) == 1
    assert NAME not in messages.sent_text()


def test_agent_evidence_sends_claude_the_filtered_reply(monkeypatch: pytest.MonkeyPatch, no_ledger: None) -> None:
    messages = FakeMessages('{"facts": []}')
    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-never-shown")
    monkeypatch.setattr(reader_module.anthropic, "Anthropic", lambda **_kwargs: SimpleNamespace(messages=messages))

    result = run_configured_semantic_analysis(
        [{"page": 1, "text": PERSONAL_PAGE}], {"information_agent_evidence_semantic_enabled": True}
    )

    assert result.status == "completed" and result.model == "claude-haiku-5-5"
    assert len(messages.created) == 1
    sent = messages.sent_text()
    for personal in ("Pierre Martin", "Jean Dupont", "DUPONT", "06 12 34 56 78", "jean.dupont@cabinet-dupont.fr"):
        assert personal not in sent, personal
    # Every call of the agent: effort « xhigh », adaptive thinking, 32 000 tokens thinking included (not Replicate's 1 024).
    assert messages.created[0]["max_tokens"] == 32_000
    assert messages.created[0]["output_config"] == {"effort": "xhigh"}
    assert messages.created[0]["thinking"] == {"type": "adaptive"}
    assert "temperature" not in messages.created[0] and "effort" not in messages.created[0]


ANTHROPIC_FOOTER = [{"metadata": {"ai_provider_id": "anthropic"}}]


def _evidence_worker_requests(
    monkeypatch: pytest.MonkeyPatch,
    content: bytes,
    filename: str,
    mime_type: str,
    *,
    outbound: list[dict[str, Any]] = ANTHROPIC_FOOTER,
) -> dict[str, Any]:
    """Le vrai worker des pièces reçues, stockage simulé, lecture sémantique et vision allumées.

    ``outbound`` : le dernier message sortant du dossier, tel que le rend la base. Rend la fin d'analyse écrite.
    """
    import hashlib

    import httpx

    from src import information_agent_evidence as evidence

    job = {"id": "extraction-a", "asset_id": "asset-a", "case_id": "case-a", "message_id": "message-a",
           "sale_id": "sale-a", "attempts": 1}
    asset = {"id": "asset-a", "case_id": "case-a", "message_id": "message-a", "sale_id": "sale-a",
             "storage_bucket": "information-agent-evidence", "storage_path": f"case-a/message-a/{filename}",
             "original_filename": filename, "mime_type": mime_type, "size_bytes": len(content),
             "sha256": hashlib.sha256(content).hexdigest()}

    finished: dict[str, Any] = {}

    def respond(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/rpc/sales_excluded_from_document_reading"):
            return httpx.Response(200, json=[])
        if path.endswith("/information_agent_evidence_assets"):
            return httpx.Response(200, json=[asset])
        if path.endswith(f"/information-agent-evidence/case-a/message-a/{filename}"):
            return httpx.Response(200, content=content)
        if path.endswith("/information_agent_cases") and request.method == "GET":
            return httpx.Response(200, json=[{"status": "replied"}])
        if path.endswith("/auction_sales"):
            return httpx.Response(200, json=[{}])
        if path.endswith("/information_agent_fact_candidates"):
            return httpx.Response(201, json=[])
        if path.endswith("/information_agent_evidence_extractions") and request.method == "PATCH":
            finished.update(json.loads(request.content))
            return httpx.Response(204)
        if path.endswith("/information_agent_evidence_extractions") or path.endswith("/information_agent_cases"):
            return httpx.Response(204)
        if path.endswith("/information_agent_messages") and request.method == "GET":
            assert request.url.params["direction"] == "eq.outbound" and request.url.params["case_id"] == "eq.case-a"
            return httpx.Response(200, json=outbound)
        raise AssertionError(f"Unexpected request: {request.method} {request.url}")

    monkeypatch.setattr(
        evidence,
        "load_settings",
        lambda: {
            "information_agent_evidence_ocr_enabled": False,
            "information_agent_evidence_semantic_enabled": True,
            "information_agent_evidence_vision_enabled": True,
        },
    )
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        evidence._process_job(client, "https://local.example.test", "fixture-key", job)
    return finished


def _claude_sdk(monkeypatch: pytest.MonkeyPatch, messages: FakeMessages) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-never-shown")
    monkeypatch.setattr(reader_module.anthropic, "Anthropic", lambda **_kwargs: SimpleNamespace(messages=messages))


def test_a_pdf_from_a_professional_reaches_claude_as_filtered_text_never_as_a_document(
    monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    import base64

    from tests.test_information_agent_evidence import _pdf_bytes

    pdf = _pdf_bytes("Le bien est occupe par Monsieur Pierre Martin. Surface habitable : 87 m2")
    messages = FakeMessages('{"facts": []}')
    _claude_sdk(monkeypatch, messages)

    _evidence_worker_requests(monkeypatch, pdf, "piece.pdf", "application/pdf")

    assert len(messages.created) == 1  # the text reading; no vision call for a PDF
    blocks = messages.created[0]["messages"][0]["content"]
    assert [block["type"] for block in blocks] == ["text"]
    sent = messages.sent_text()
    assert "87 m2" in sent and "Pierre Martin" not in sent
    assert base64.b64encode(pdf).decode()[:64] not in sent and "%PDF" not in sent


def test_only_a_photo_reaches_claude_as_it_is(monkeypatch: pytest.MonkeyPatch, no_ledger: None) -> None:
    from tests.test_information_agent_evidence import _pixmap_png

    messages = FakeMessages('{"description": "Une façade claire.", "observations": []}')
    _claude_sdk(monkeypatch, messages)

    _evidence_worker_requests(monkeypatch, _pixmap_png(), "photo.png", "image/png")

    images = [
        block for request in messages.created for block in request["messages"][0]["content"] if block["type"] == "image"
    ]
    # The photo goes inside the request (base64, re-encoded without EXIF), never as an uploaded file.
    assert len(images) == 1 and images[0]["source"]["type"] == "base64"
    assert images[0]["source"]["media_type"] == "image/jpeg"
    # Both passes of the agent (text, photo): effort « xhigh », adaptive thinking, 32 000 tokens.
    assert [
        (request["max_tokens"], request["output_config"], request["thinking"]) for request in messages.created
    ] == [(32_000, {"effort": "xhigh"}, {"type": "adaptive"})] * len(messages.created)


# --- Prestataire nommé dans le pied = prestataire qui lit la réponse --------------------------------------------------


@pytest.mark.parametrize("outbound", [[{"metadata": {"ai_provider_id": "replicate"}}]])
@pytest.mark.parametrize(("filename", "mime_type"), [("piece.pdf", "application/pdf"), ("photo.png", "image/png")])
def test_a_reply_to_a_message_that_named_another_provider_is_never_read_by_claude(
    monkeypatch: pytest.MonkeyPatch, outbound: list[dict[str, Any]], filename: str, mime_type: str
) -> None:
    from src.enrichment import llm_client
    from tests.test_information_agent_evidence import _pdf_bytes, _pixmap_png

    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    monkeypatch.setattr(llm_client, "create_llm_client", lambda: pytest.fail("no AI call: the footer named another provider"))
    content = _pdf_bytes("Surface habitable : 87 m2") if mime_type == "application/pdf" else _pixmap_png()

    finished = _evidence_worker_requests(monkeypatch, content, filename, mime_type, outbound=outbound)

    assert finished["metadata"]["semantic"]["error_code"] == "AI_PROVIDER_MISMATCH"
    assert "vérification manuelle nécessaire" in finished["summary"]
    if mime_type == "image/png":
        assert finished["metadata"]["photo_semantic"]["error_code"] == "AI_PROVIDER_MISMATCH"


@pytest.mark.parametrize(
    "outbound",
    [
        [],  # no outbound message recorded
        [{"metadata": {}}],  # the messages sent before 22/11/2026: no provider recorded in their metadata
        [{"metadata": {"ai_provider_id": "  "}}],
        [{"metadata": {"ai_provider_id": "\t\n"}}],
    ],
)
@pytest.mark.parametrize(("filename", "mime_type"), [("piece.pdf", "application/pdf"), ("photo.png", "image/png")])
def test_a_reply_to_a_message_that_recorded_no_provider_is_read_by_the_current_provider(
    monkeypatch: pytest.MonkeyPatch, no_ledger: None, outbound: list[dict[str, Any]], filename: str, mime_type: str
) -> None:
    # Décision du propriétaire du 01/12/2026 : sans prestataire enregistré, la réponse est lue par le prestataire actuel.
    from tests.test_information_agent_evidence import _pdf_bytes, _pixmap_png

    messages = FakeMessages('{"facts": [], "description": "Une façade claire.", "observations": []}')
    _claude_sdk(monkeypatch, messages)
    content = _pdf_bytes("Surface habitable : 87 m2") if mime_type == "application/pdf" else _pixmap_png()

    finished = _evidence_worker_requests(monkeypatch, content, filename, mime_type, outbound=outbound)

    assert messages.created  # Claude read the reply
    assert finished["metadata"]["semantic"].get("error_code") != "AI_PROVIDER_MISMATCH"
    if mime_type == "image/png":
        assert finished["metadata"]["photo_semantic"].get("error_code") != "AI_PROVIDER_MISMATCH"
    else:
        assert finished["metadata"]["semantic"]["status"] == "completed"


@pytest.mark.parametrize(
    ("outbound", "expected"),
    [
        ([], None),  # no outbound message
        ([{"metadata": {}}], None),
        ([{"metadata": {"ai_provider_id": ""}}], None),
        ([{"metadata": {"ai_provider_id": "  "}}], None),
        ([{"metadata": {"ai_provider_id": "\t\n"}}], None),
        ([{"metadata": {"ai_provider_id": 42}}], None),  # not a text
        ([{"metadata": {"ai_provider_id": " Replicate "}}], "replicate"),
    ],
)
def test_the_footer_provider_is_read_like_the_database_reads_it(
    outbound: list[dict[str, Any]], expected: str | None
) -> None:
    # Mêmes cas que le pgTAP 931 (app_private.information_agent_footer_ai_provider) : une seule lecture du pied.
    import httpx

    from src.information_agent_evidence_rows import fetch_footer_ai_provider

    def respond(request: httpx.Request) -> httpx.Response:
        # The last outbound message only (the database query picks it).
        assert request.url.params["order"] == "created_at.desc" and request.url.params["limit"] == "1"
        return httpx.Response(200, json=outbound)

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        assert fetch_footer_ai_provider(client, "https://local.example.test", "fixture-key", "case-a") == expected


@pytest.mark.parametrize(
    "outbound",
    [
        [{"metadata": {}}],  # sent before 22/11/2026: no provider recorded, read by the current provider
        [{"metadata": {"ai_provider_id": "replicate"}}],  # Replicate named in the footer
    ],
)
def test_with_the_replicate_rollback_an_old_reply_is_read_again(
    monkeypatch: pytest.MonkeyPatch, outbound: list[dict[str, Any]]
) -> None:
    from src.enrichment import llm_client
    from tests.test_information_agent_evidence import _pdf_bytes

    calls: list[str] = []

    class Replicate:
        model = "qwen/qwen3-7-plus"
        fact_max_tokens = 1_024
        max_retries = 0

        def generate_json(self, _system: str, _user: str) -> dict[str, object]:
            raise AssertionError("one attempt only")

        def generate_json_once(self, _system: str, _user: str) -> dict[str, object]:
            calls.append("text")
            return {"facts": []}

    monkeypatch.setenv("LLM_PROVIDER", "replicate")
    monkeypatch.setattr(llm_client, "create_llm_client", Replicate)

    finished = _evidence_worker_requests(
        monkeypatch, _pdf_bytes("Surface habitable : 87 m2"), "piece.pdf", "application/pdf", outbound=outbound
    )

    assert calls == ["text"] and finished["metadata"]["semantic"]["status"] == "completed"


# --- Workflows : la clé aux seules étapes qui appellent l'IA ---------------------------------------------------------


def _steps(workflow: str) -> tuple[str, list[str]]:
    header, *steps = (WORKFLOWS / workflow).read_text(encoding="utf-8").split("\n      - name: ")
    return header, steps


@pytest.mark.parametrize(
    ("workflow", "ai_steps"),
    [
        ("data-pipeline.yml", ["Run manually requested pipeline"]),
        ("information-agent-evidence.yml", ["Analyze queued attachments"]),
        ("fact-chunk-trial.yml", ["Run the read-only chunk trial"]),
        ("document-reading-trial.yml", ["Run the read-only reading trial"]),
        ("information-agent-arbiter-dry-run.yml", ["Run the arbiter dry run"]),
    ],
)
def test_the_anthropic_key_goes_to_the_ai_steps_only(workflow: str, ai_steps: list[str]) -> None:
    header, steps = _steps(workflow)
    assert "ANTHROPIC_API_KEY" not in header  # never in the job environment
    receiving = [step.splitlines()[0] for step in steps if "ANTHROPIC_API_KEY:" in step]
    assert receiving == ai_steps
    # Plain in the pipeline (reading of the pieces), only when Claude reads elsewhere (test_workflow_security.py).
    assert all("secrets.ANTHROPIC_API_KEY" in step for step in steps if step.splitlines()[0] in ai_steps)
    # The single rollback setting, the same default as the pipeline and the footer of the agent's messages.
    assert "LLM_PROVIDER: ${{ vars.LLM_PROVIDER || 'anthropic' }}" in header
    # The Replicate token stays with the same steps, for the rollback (and with the Replicate model benchmark).
    assert set(ai_steps) <= {step.splitlines()[0] for step in steps if "REPLICATE_API_TOKEN:" in step}


def test_every_workflow_and_the_site_fall_on_the_same_provider_without_any_setting() -> None:
    """Le pied des messages (Vercel) et le traitement réel (workflows) lisent LLM_PROVIDER chacun de leur côté."""
    import re

    from src.config import DEFAULT_LLM_PROVIDER

    site = (WORKFLOWS.parents[1] / "src/lib/information-agent-ai-provider.ts").read_text(encoding="utf-8")
    site_default = re.search(r'DEFAULT_INFORMATION_AGENT_AI_PROVIDER_ID = "([a-z]+)"', site)
    assert site_default is not None and site_default.group(1) == DEFAULT_LLM_PROVIDER == "anthropic"
    values = {
        path.name: re.findall(r"^\s+LLM_PROVIDER:\s*(.+?)\s*$", path.read_text(encoding="utf-8"), re.MULTILINE)
        for path in sorted(WORKFLOWS.glob("*.yml"))
    }
    values = {name: found for name, found in values.items() if found}
    assert set(values) == {
        "data-pipeline.yml",
        "document-reading-trial.yml",
        "fact-chunk-trial.yml",
        "information-agent-arbiter-dry-run.yml",
        "information-agent-evaluation-trial.yml",
        "information-agent-evidence.yml",
    }
    for name, found in values.items():
        assert found == [f"${{{{ vars.LLM_PROVIDER || '{DEFAULT_LLM_PROVIDER}' }}}}"], name


def test_manual_publication_check_runs_without_the_key() -> None:
    _header, steps = _steps("data-pipeline.yml")
    step = next(step for step in steps if step.startswith("Run manually requested pipeline"))
    check = step[step.index('if [ "$REQUESTED_PUBLICATION_CHECK" = "true" ]; then') :]
    assert check.index("unset ANTHROPIC_API_KEY") < check.index("python -m src.verify_publication")


# --- Effort « xhigh » de tous les appels de l'agent d'information (demande du propriétaire du 29/11/2026) ----------


class _CutMessages(FakeMessages):
    """Réponse coupée par ``max_tokens`` (la réflexion a tout pris)."""

    def create(self, **kwargs: Any) -> Any:
        super().create(**kwargs)
        return SimpleNamespace(
            id="msg_cut",
            stop_reason="max_tokens",
            content=[SimpleNamespace(type="text", text='{"facts": [')],
            usage=SimpleNamespace(input_tokens=500, output_tokens=32_000),
        )


def test_every_call_of_the_information_agent_sends_xhigh_adaptive_thinking_and_32000_tokens(
    monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    from src.enrichment.anthropic_reader import HAIKU_EFFORT
    from src.information_agent_auto_publication_arbiter import configured_generate_json
    from src.information_agent_semantic import CLAUDE_AGENT_MAX_TOKENS

    assert (HAIKU_EFFORT, CLAUDE_AGENT_MAX_TOKENS) == ("xhigh", 32_000)
    messages = FakeMessages('{"facts": []}')
    _claude_sdk(monkeypatch, messages)
    run_configured_semantic_analysis(
        [{"page": 1, "text": "Surface habitable : 54 m2."}], {"information_agent_evidence_semantic_enabled": True}
    )
    messages.text = '{"publish": false, "reason_code": "unclear_or_ambiguous"}'
    generate_json, model = configured_generate_json()
    assert generate_json is not None and model == "claude-haiku-5-5"
    generate_json("système", "réponse")
    assert len(messages.created) == 2  # lecture d'une fenêtre, verdict de l'arbitre
    for request in messages.created:
        assert request["output_config"]["effort"] == "xhigh"
        assert request["thinking"] == {"type": "adaptive"}
        assert request["max_tokens"] == 32_000
        assert "temperature" not in request and "effort" not in request


def test_each_reading_path_sends_its_own_effort(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    """Décision du propriétaire du 30/11/2026 : faits du catalogue en « high », comme la lecture générale des pièces depuis
    le 11/12/2026 ; agent d'information et lecture des PDF en « xhigh » ; Sonnet en « medium ». Chaque chemin crée son client comme en production (``create_llm_client``)."""
    from src.enrichment.anthropic_reader import SONNET, AnthropicDocumentReader
    from src.enrichment.llm_client import create_llm_client
    from src.information_agent_auto_publication_arbiter import configured_generate_json
    from tests.test_anthropic_reader import PDF, SCHEMA

    def efforts(messages: FakeMessages) -> list[tuple[str, int, dict[str, str]]]:
        sent = [
            (request["output_config"]["effort"], request["max_tokens"], request["thinking"])
            for request in messages.created
        ]
        assert all("temperature" not in request and "effort" not in request for request in messages.created)
        messages.created.clear()
        return sent

    messages = FakeMessages()
    _claude_sdk(monkeypatch, messages)
    monkeypatch.setenv("LLM_ENABLED", "true")
    monkeypatch.setenv("LLM_FACT_MAX_CHUNKS", "0")

    def load_contexts(sale: Any, **_: object) -> list[str]:
        sale.raw_payload["llm_fact_context_coverage"] = {"total_chunks": 1, "selected_chunks": 1, "complete": True}
        return ["Appartement de 52,3 m2 à Lyon."]

    monkeypatch.setattr(extraction, "load_llm_fact_context_chunks_for_sale", load_contexts)
    monkeypatch.setattr(extraction, "load_cached_result", lambda *_a, **_kw: None)
    monkeypatch.setattr(extraction, "save_cached_result", lambda *_a, **_kw: None)

    def catalogue_sale(name: str) -> Any:
        return extraction.AuctionSale(source_name="test", source_url=f"https://example.test/{name}", raw_text="Maison.")

    adaptive = {"type": "adaptive"}
    # Faits du catalogue : client passé par main et queued_runner, ou créé par la passe elle-même.
    extraction.enrich_sale_with_llm(catalogue_sale("a"), client=create_llm_client(), output_dir=tmp_path / "a")
    extraction.enrich_sale_with_llm(catalogue_sale("b"), output_dir=tmp_path / "b")
    assert efforts(messages) == [("high", 32_000, adaptive)] * 2

    # Agent d'information, après la passe des faits du même processus : fenêtre d'une pièce, puis arbitre.
    run_configured_semantic_analysis(
        [{"page": 1, "text": "Surface habitable : 54 m2."}], {"information_agent_evidence_semantic_enabled": True}
    )
    messages.text = '{"publish": false, "reason_code": "unclear_or_ambiguous"}'
    generate_json, _model = configured_generate_json()
    assert generate_json is not None
    generate_json("système", "réponse")
    assert efforts(messages) == [("xhigh", 32_000, adaptive)] * 2

    # Lecture générale des pièces (document_reading) : le client de texte, en « high » (11/12/2026).
    messages.text = '{"points": []}'
    read, _model = document_reading._llm_generator()
    assert read is not None
    read("système", "pages")
    assert efforts(messages) == [("high", 32_000, adaptive)]

    # document_vision_pass : Haiku en lecteur principal, Sonnet en second lecteur.
    messages.text = "{}"
    for model in (HAIKU, SONNET):
        AnthropicDocumentReader(model=model, client=SimpleNamespace(messages=messages)).generate_json_with_pdf(
            "système", "question", PDF, SCHEMA
        )
    assert efforts(messages) == [("xhigh", 32_000, adaptive), ("medium", 16_000, adaptive)]


def test_a_window_cut_by_max_tokens_is_a_partial_reading_never_a_valid_one(
    monkeypatch: pytest.MonkeyPatch, no_ledger: None
) -> None:
    _claude_sdk(monkeypatch, _CutMessages())
    result = run_configured_semantic_analysis(
        [{"page": 1, "text": "Surface habitable : 54 m2."}], {"information_agent_evidence_semantic_enabled": True}
    )
    assert result.status != "completed" and result.facts == [] and result.input_pages == ()


def test_the_installed_sdk_accepts_32000_tokens_without_streaming_when_the_timeout_is_given() -> None:
    # Le SDK refuse un appel sans flux de plus de 10 minutes estimées seulement quand aucun délai n'est donné ; le
    # client de l'agent donne toujours le sien (120 s au plus).
    import anthropic
    import httpx2

    seen: list[dict[str, Any]] = []

    def respond(request: httpx2.Request) -> httpx2.Response:
        seen.append(json.loads(request.content))
        return httpx2.Response(
            200,
            json={
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "model": "claude-haiku-5-5",
                "content": [{"type": "text", "text": "{}"}],
                "stop_reason": "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 5},
            },
        )

    client = anthropic.Anthropic(
        api_key="test-key-never-shown",
        max_retries=0,
        timeout=120.0,
        http_client=httpx2.Client(transport=httpx2.MockTransport(respond)),
    )
    client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=32_000,
        messages=[{"role": "user", "content": "x"}],
        thinking={"type": "adaptive"},
        output_config={"effort": "xhigh"},
        timeout=120.0,
    )
    assert seen[0]["max_tokens"] == 32_000 and seen[0]["output_config"] == {"effort": "xhigh"}


# --- Replicate refusé sans accord de sous-traitance signé (audit du 07/12/2026, J-4) ---------------------------


@pytest.mark.parametrize("flag", [None, "", "false", "non"])
def test_the_replicate_rollback_is_refused_without_a_signed_processing_agreement(
    monkeypatch: pytest.MonkeyPatch, flag: str | None
) -> None:
    from src.enrichment.llm_client import LLMClientUnavailable, create_llm_client

    monkeypatch.setenv("LLM_PROVIDER", "replicate")
    monkeypatch.setenv("REPLICATE_API_TOKEN", "token")
    if flag is None:
        monkeypatch.delenv("REPLICATE_DPA_SIGNED", raising=False)
    else:
        monkeypatch.setenv("REPLICATE_DPA_SIGNED", flag)

    with pytest.raises(LLMClientUnavailable, match="accord de sous-traitance.*REPLICATE_DPA_SIGNED"):
        create_llm_client()


def test_a_replicate_client_built_directly_sends_nothing_without_the_agreement(monkeypatch: pytest.MonkeyPatch) -> None:
    # Bancs et canaris construisent le client eux-mêmes : le refus est au seul point d'envoi.
    import httpx

    from src.enrichment.llm_client import LLMClientUnavailable, ReplicateClient

    monkeypatch.delenv("REPLICATE_DPA_SIGNED", raising=False)

    def no_request(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("aucune requête vers Replicate sans accord signé")

    monkeypatch.setattr(httpx, "post", no_request)
    monkeypatch.setattr(httpx.Client, "post", no_request)
    client = ReplicateClient(api_token="token", model="qwen/qwen3-7-plus", max_retries=0, min_interval_seconds=0)

    with pytest.raises(LLMClientUnavailable, match="REPLICATE_DPA_SIGNED"):
        client.generate_json("system", "user")
    with pytest.raises(LLMClientUnavailable, match="REPLICATE_DPA_SIGNED"):
        client.generate_json_with_images("system", "user", ["data:image/png;base64,AAAA"])


FLAG_ENV = "REPLICATE_DPA_SIGNED: ${{ vars.REPLICATE_DPA_SIGNED || 'false' }}"
PROVIDER_ENV = "LLM_PROVIDER: ${{ vars.LLM_PROVIDER || 'anthropic' }}"
WORKFLOWS_WITH_PROVIDER = sorted(path.name for path in WORKFLOWS.glob("*.yml") if PROVIDER_ENV in path.read_text("utf-8"))


def _env_block(lines: list[str], index: int) -> set[str]:
    """Clés (texte) du bloc ``env`` YAML qui contient la ligne ``index`` : même indentation, commentaires sautés."""
    indent = len(lines[index]) - len(lines[index].lstrip())

    def inside(line: str) -> bool:
        stripped = line.lstrip()
        return not stripped or stripped.startswith("#") or len(line) - len(stripped) >= indent

    start = index
    while start > 0 and inside(lines[start - 1]):
        start -= 1
    end = index
    while end + 1 < len(lines) and inside(lines[end + 1]):
        end += 1
    return {line.strip() for line in lines[start : end + 1] if len(line) - len(line.lstrip()) == indent}


def test_the_provider_workflows_are_found() -> None:
    assert len(WORKFLOWS_WITH_PROVIDER) >= 6 and "data-pipeline.yml" in WORKFLOWS_WITH_PROVIDER


@pytest.mark.parametrize("workflow", WORKFLOWS_WITH_PROVIDER)
def test_every_workflow_that_sets_the_provider_passes_the_agreement_flag(workflow: str) -> None:
    # Le retour arrière reste un changement de variable de dépôt : chaque bloc ``env`` qui reçoit LLM_PROVIDER reçoit
    # aussi REPLICATE_DPA_SIGNED, faux par défaut.
    lines = (WORKFLOWS / workflow).read_text(encoding="utf-8").splitlines()
    blocks = [_env_block(lines, index) for index, line in enumerate(lines) if line.strip() == PROVIDER_ENV]

    assert blocks
    for block in blocks:
        assert FLAG_ENV in block


def test_the_replicate_benchmark_job_passes_the_agreement_flag() -> None:
    lines = (WORKFLOWS / "data-pipeline.yml").read_text(encoding="utf-8").splitlines()
    job = lines.index("  model-benchmark:")
    env = next(index for index in range(job, len(lines)) if lines[index] == "    env:")

    assert FLAG_ENV in _env_block(lines, env + 1)


def test_the_replicate_client_is_unavailable_without_the_agreement(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.enrichment.llm_client import ReplicateClient

    monkeypatch.delenv("REPLICATE_DPA_SIGNED", raising=False)
    client = ReplicateClient(api_token="token", model="owner/model")
    assert not client.is_available()

    monkeypatch.setenv("REPLICATE_DPA_SIGNED", "true")
    assert client.is_available()
