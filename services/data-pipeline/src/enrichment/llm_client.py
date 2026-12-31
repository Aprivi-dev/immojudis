from __future__ import annotations

import json
import logging
import math
import re
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, Any

from src.config import load_settings
from src.pipeline_usage import QueueJobDeferred, defer_budget_jobs

if TYPE_CHECKING:
    from src.enrichment.anthropic_reader import AnthropicTextClient

LOGGER = logging.getLogger(__name__)
VISION_IMAGE_TOKEN_CEILING = 16_384


# Genres d'appel notés dans ``llm_usage_events`` (``request_kind``).
TEXT_REQUEST_KIND = "fact_extraction"
VISION_REQUEST_KIND = "vision_analysis"


class LLMClientUnavailable(RuntimeError):
    pass


class LLMProviderOutputRefused(RuntimeError):
    """A provider rejected the generated output under its safety policy.

    This is deliberately separate from transport and model-format failures:
    the queue requires review before automatically submitting the same input
    again. The exception message is fixed so provider response bodies never
    enter queue state or worker telemetry.
    """

    def __init__(self, *, request_kind: str | None = None) -> None:
        super().__init__("Anthropic refused generated output for provider safety review")
        self.request_kind = request_kind


PROVIDER_OUTPUT_REFUSAL_REVIEW_MESSAGE = "review_required: provider output policy refusal"


def cancel_provider_output_refusal_jobs(
    error: BaseException,
    jobs: list[dict[str, object]],
    *,
    finish_job: Callable[..., bool | None],
    mark_terminal: Callable[[list[dict[str, object]]], None],
    defer_jobs: Callable[[list[dict[str, object]]], None] | None = None,
) -> bool:
    """Handle a provider policy refusal without changing the sale payload.

    Only an owned LLM claim may be cancelled.  A non-LLM claim is deferred so
    a PDF or other checkpoint is never declared complete merely because a
    later fact request was refused.  A lost lease or finish error remains
    pending for its owner/finalizer; it is never converted into a retryable
    failure by this handler.
    """
    if not isinstance(error, LLMProviderOutputRefused):
        return False
    deferred_jobs: list[dict[str, object]] = []
    for job in jobs:
        job_type = str(job.get("job_type") or "")
        if job_type != "fact_extraction":
            deferred_jobs.append(job)
            continue
        try:
            confirmed = finish_job(
                job,
                succeeded=False,
                cancelled=True,
                error_message=PROVIDER_OUTPUT_REFUSAL_REVIEW_MESSAGE,
            )
        except Exception:
            confirmed = False
        if confirmed is True:
            mark_terminal([job])
        else:
            LOGGER.warning(
                "Provider refusal cancellation CAS was not confirmed for job %s",
                str(job.get("id") or "<missing>"),
            )
    if deferred_jobs and defer_jobs is not None:
        try:
            defer_jobs(deferred_jobs)
        except Exception:
            LOGGER.warning(
                "Provider refusal dependency deferral failed for jobs %s",
                ",".join(str(job.get("id") or "<missing>") for job in deferred_jobs),
            )
    elif deferred_jobs:
        try:
            defer_budget_jobs(
                deferred_jobs,
                QueueJobDeferred("Provider output refusal requires dependent enrichment review"),
            )
        except Exception:
            LOGGER.warning(
                "Provider refusal dependency deferral failed for jobs %s",
                ",".join(str(job.get("id") or "<missing>") for job in deferred_jobs),
            )
    return True


def create_llm_client() -> AnthropicTextClient:
    """Le client des appels de texte et d'image, au modèle et au plafond horaire configurés (``src.config``)."""
    from src.enrichment.anthropic_reader import AnthropicTextClient

    settings = load_settings()
    return AnthropicTextClient(
        model=str(settings["anthropic_text_model"]),
        max_calls_per_hour=int(settings["anthropic_max_calls_per_hour"]),
    )


# Fin du prompt de l'utilisateur pour une réponse en JSON, et consigne ajoutée à la seule
# nouvelle tentative de ``generate_json`` après une réponse qui n'en était pas.
JSON_FINAL_REMINDER = (
    "\n\nRAPPEL FINAL: réponds uniquement par un objet JSON valide. "
    "Le premier caractère de ta réponse doit être { et le dernier doit être }."
)
JSON_RETRY_INSTRUCTION = (
    "\n\nTa réponse précédente n'était pas du JSON valide. "
    "Réponds uniquement avec un objet JSON valide. Le premier caractère doit être { "
    "et le dernier caractère doit être }. Aucun markdown, aucun commentaire."
)
MAX_VISION_IMAGES = 4
MAX_VISION_IMAGE_INPUT_CHARS = 8_000_000


def validated_image_inputs(image_inputs: Sequence[str]) -> list[str]:
    """Images d'un appel de vision : 1 à 4 adresses HTTPS ou ``data:image/``, 8 Mo encodés au plus chacune."""
    images = list(image_inputs)
    if not 1 <= len(images) <= MAX_VISION_IMAGES:
        raise ValueError("Vision requests must contain between 1 and 4 images")
    for image in images:
        if not isinstance(image, str) or not image:
            raise ValueError("Vision image inputs must be non-empty strings")
        if len(image) > MAX_VISION_IMAGE_INPUT_CHARS:
            raise ValueError("Vision image input exceeds the 8 MB encoded limit")
        if not (image.startswith("https://") or image.startswith("data:image/")):
            raise ValueError("Vision image inputs must be HTTPS or data image URLs")
    return images


def parse_json_response(raw_response: str) -> dict[str, Any]:
    text = raw_response.strip().lstrip("\ufeff")
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?", "", text, flags=re.I).strip()
        text = re.sub(r"```$", "", text).strip()
    try:
        value = _json_loads_with_safe_repairs(text)
    except json.JSONDecodeError as exc:
        escaped_value = _parse_escaped_json_response(text)
        if escaped_value is not None:
            value = escaped_value
        else:
            value = _parse_json_object_from_response_text(text, exc)
    if not isinstance(value, dict):
        raise ValueError("LLM response must be a JSON object")
    return repair_json_payload(value)


_JSON_NUMERIC_KEYS = {
    "surface_m2",
    "value_m2",
    "page_number",
}
_JSON_COUNT_KEYS = {"rooms_count", "bedrooms_count"}
_JSON_MISSING_NUMBER_VALUES = {
    "",
    "-",
    "?",
    "na",
    "n/a",
    "none",
    "null",
    "unknown",
    "inconnu",
    "non renseigne",
    "non renseigné",
}
_JSON_MEASUREMENT_SUFFIX_RE = re.compile(r"\s*(?:m(?:2|²)|mètres?\s+carrés?)\s*$", re.I)
_JSON_NUMBER_RE = re.compile(r"^[+-]?(?:\d[\d\s\u00a0.,]*|[.,]\d+)$")


def repair_json_payload(value: Any) -> Any:
    """Apply only lossless, schema-agnostic repairs to a parsed LLM payload.

    Model responses commonly contain ``null`` placeholders in arrays or use a
    human-friendly representation for optional measurements.  These values are
    not useful facts and can make the later Pydantic validation reject an
    otherwise valuable response.  We remove only null array members and
    normalize fields whose names unambiguously identify numeric values.  The
    schema-specific salvage (for example, dropping one invalid room while
    retaining the other rooms) lives in ``extract_structured``.
    """

    if isinstance(value, list):
        return [repair_json_payload(item) for item in value if item is not None]
    if not isinstance(value, dict):
        return value

    repaired: dict[str, Any] = {}
    for key, item in value.items():
        field_name = str(key)
        if field_name in _JSON_NUMERIC_KEYS:
            repaired[field_name] = _repair_json_number(field_name, item)
        elif field_name in _JSON_COUNT_KEYS:
            # ``LLMExtraction`` already understands values such as ``T3`` or
            # ``2 chambres``.  Only normalize pure numeric strings here and
            # leave richer count labels for the schema validator.
            repaired[field_name] = _repair_json_count(item)
        elif field_name == "confidence":
            # Top-level extraction confidence is a mapping, while nested
            # measurements/candidates carry a scalar confidence. Preserve
            # both shapes so a safe repair never lowers a valid fact's score.
            repaired[field_name] = (
                _repair_json_confidence(item)
                if isinstance(item, dict)
                else _repair_json_confidence_score(item)
            )
        else:
            repaired[field_name] = repair_json_payload(item)
    return repaired


def _json_loads_with_safe_repairs(text: str) -> Any:
    try:
        return json.loads(text)
    except json.JSONDecodeError as original_exc:
        # A trailing comma is unambiguous and can be repaired without
        # inventing any model content.  Keep all other syntax errors on the
        # existing retry path.
        repaired = _remove_trailing_json_commas(text)
        if repaired == text:
            raise
        try:
            return json.loads(repaired)
        except json.JSONDecodeError:
            raise original_exc from None


def _remove_trailing_json_commas(text: str) -> str:
    """Remove commas before ``}``/``]`` only when outside JSON strings."""

    repaired: list[str] = []
    in_string = False
    escaped = False
    index = 0
    while index < len(text):
        character = text[index]
        if in_string:
            repaired.append(character)
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
            index += 1
            continue
        if character == '"':
            in_string = True
            repaired.append(character)
            index += 1
            continue
        if character == ",":
            lookahead = index + 1
            while lookahead < len(text) and text[lookahead].isspace():
                lookahead += 1
            if lookahead < len(text) and text[lookahead] in "}]":
                index += 1
                continue
        repaired.append(character)
        index += 1
    return "".join(repaired)


def _repair_json_number(field_name: str, value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            return None
        return value if float(value) > 0 else None
    if not isinstance(value, str):
        return None

    text = value.strip().lower()
    if text in _JSON_MISSING_NUMBER_VALUES:
        return None
    if field_name in {"surface_m2", "value_m2"}:
        text = _JSON_MEASUREMENT_SUFFIX_RE.sub("", text).strip()
    if not _JSON_NUMBER_RE.fullmatch(text):
        return None
    compact = text.replace("\u00a0", " ").replace(" ", "")
    if "," in compact and "." in compact:
        # The last separator is the decimal separator; the other one is a
        # thousands separator.  This handles both French and English forms.
        decimal_separator = "," if compact.rfind(",") > compact.rfind(".") else "."
        thousands_separator = "." if decimal_separator == "," else ","
        compact = compact.replace(thousands_separator, "").replace(decimal_separator, ".")
    elif "," in compact:
        compact = compact.replace(",", ".")
    try:
        parsed = float(compact)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(parsed) or parsed <= 0:
        return None
    return parsed


def _repair_json_count(value: Any) -> Any:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value if math.isfinite(float(value)) else None
    if not isinstance(value, str):
        return value
    text = value.strip().lower()
    if text in _JSON_MISSING_NUMBER_VALUES:
        return None
    if not re.fullmatch(r"[+-]?\d+(?:\.0+)?", text):
        return value
    try:
        return int(float(text))
    except ValueError:
        return value


def _repair_json_confidence(value: Any) -> dict[str, float]:
    if not isinstance(value, dict):
        return {}
    repaired: dict[str, float] = {}
    for key, score in value.items():
        if score is None or isinstance(score, bool):
            continue
        try:
            parsed = float(score)
        except (TypeError, ValueError):
            continue
        if math.isfinite(parsed):
            repaired[str(key)] = parsed
    return repaired


def _repair_json_confidence_score(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _parse_json_object_from_response_text(text: str, original_exc: json.JSONDecodeError) -> dict[str, Any]:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError(
            f"No JSON object found in LLM response; response_excerpt={_response_excerpt(text)!r}"
        ) from original_exc
    try:
        value = _json_loads_with_safe_repairs(match.group(0))
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"Invalid JSON from LLM: {exc}; response_excerpt={_response_excerpt(text)!r}"
        ) from exc
    if not isinstance(value, dict):
        raise ValueError("LLM response must be a JSON object")
    return value


def _parse_escaped_json_response(text: str) -> dict[str, Any] | None:
    candidates: list[str] = []
    if text.startswith('"') and text.endswith('"'):
        try:
            decoded = json.loads(text)
        except json.JSONDecodeError:
            decoded = None
        if isinstance(decoded, str):
            candidates.append(decoded)
    if '\\"' in text:
        candidates.append(text.replace('\\"', '"'))

    for candidate in candidates:
        try:
            value = _json_loads_with_safe_repairs(candidate)
        except json.JSONDecodeError:
            match = re.search(r"\{.*\}", candidate, re.S)
            if not match:
                continue
            try:
                value = _json_loads_with_safe_repairs(match.group(0))
            except json.JSONDecodeError:
                continue
        if isinstance(value, dict):
            return repair_json_payload(value)
    return None


def _response_request_status(status_code: int) -> str:
    # A gateway timeout or server error can still mean that Anthropic accepted
    # the request.  Persist it as unresolved so a queue retry hits the request
    # key guard instead of sending a possible duplicate.
    if status_code in {408, 500, 502, 503, 504}:
        return "ambiguous"
    return "failed"


def _response_excerpt(text: str, max_chars: int = 180) -> str:
    excerpt = re.sub(r"\s+", " ", text).strip()
    if len(excerpt) <= max_chars:
        return excerpt
    return f"{excerpt[: max_chars - 1]}…"
