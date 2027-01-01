"""File d'analyse des pièces de l'agent d'information : prise, lectures liées et écritures sous le bail.

Sorti de ``information_agent_evidence`` (limite de taille des sources) : ce qui suit le contrat de la table
``information_agent_evidence_extractions`` et de sa RPC de prise (essais, bail, délai entre deux essais), et les
lectures de la pièce, de la vente et du dossier dont le worker a besoin.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote

import httpx

from src.config import ANTHROPIC_PROVIDER
from src.information_agent_semantic import SemanticLotContext, semantic_lot_context
from src.storage.postgrest_helpers import rest_headers

# Essais pris par ``claim_information_agent_evidence_extractions`` (elle ne reprend que ``attempts < 3``).
MAX_ATTEMPTS = 3
# Blancs retirés autour du prestataire enregistré dans le pied (espace et codes 9 à 13) : mêmes caractères que le
# btrim de app_private.information_agent_footer_ai_provider (migration 20261212100600), pour une seule lecture.
FOOTER_BLANKS = " \t\n\x0b\f\r"


def claim_jobs(client: httpx.Client, base_url: str, key: str, limit: int) -> list[dict[str, Any]]:
    response = client.post(
        f"{base_url}/rest/v1/rpc/claim_information_agent_evidence_extractions",
        headers=rest_headers(key),
        json={"p_limit": limit},
    )
    response.raise_for_status()
    payload = response.json()
    return payload if isinstance(payload, list) else []


def fetch_asset(client: httpx.Client, base_url: str, key: str, asset_id: str) -> dict[str, Any]:
    response = client.get(
        f"{base_url}/rest/v1/information_agent_evidence_assets",
        headers=rest_headers(key),
        params={
            "select": "id,case_id,message_id,sale_id,storage_bucket,storage_path,original_filename,mime_type,size_bytes,sha256,metadata",
            "id": f"eq.{asset_id}",
            "limit": "1",
        },
    )
    response.raise_for_status()
    rows = response.json()
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("Evidence asset not found")
    return rows[0]


def _retained_ids(
    client: httpx.Client, base_url: str, key: str, function: str, argument: str, asked: list[str]
) -> list[str]:
    """Lecture (GET) d'une fonction qui rend, parmi les identifiants demandés, ceux que la règle retient. Toute réponse
    d'une autre forme lève : l'appelant n'agit jamais sans avoir lu la règle."""
    response = client.get(
        f"{base_url}/rest/v1/rpc/{function}",
        headers=rest_headers(key),
        params={argument: "{" + ",".join(asked) + "}"},
    )
    response.raise_for_status()
    ids = response.json()
    if not isinstance(ids, list) or any(value not in asked for value in ids):
        raise RuntimeError(f"Unexpected PostgREST response for {function}")
    return ids


def _sales_excluded_from_reading(client: httpx.Client, base_url: str, key: str, sale_ids: list[str]) -> list[str]:
    return _retained_ids(client, base_url, key, "sales_excluded_from_document_reading", "p_sale_ids", sale_ids)


def attachment_reading_excluded(client: httpx.Client, base_url: str, key: str, sale_id: str) -> bool:
    """La vente est exclue de la lecture automatique des pièces (``public.document_reading_exclusions``, tout motif)."""
    return bool(_sales_excluded_from_reading(client, base_url, key, [sale_id]))


def require_readable_exclusions(client: httpx.Client, base_url: str, key: str) -> None:
    """Lève si la liste des ventes exclues ne se lit pas (fonction absente, base indisponible) : à appeler avant de
    prendre une pièce, pour qu'aucune n'y perde un essai."""
    _sales_excluded_from_reading(client, base_url, key, [])


def case_recipient_opposed(client: httpx.Client, base_url: str, key: str, case_id: str) -> bool:
    """Le destinataire du dossier est opposé, par son adresse, son identité ou sa structure."""
    return bool(_retained_ids(client, base_url, key, "information_agent_opposed_cases", "p_case_ids", [case_id]))


def case_recipient(client: httpx.Client, base_url: str, key: str, case_id: str) -> dict[str, Any]:
    """Type établi du destinataire (``recipient_type``, nul s'il ne l'est pas) et annonce des dates de visite reprises sans
    relecture (``announced``) ; vide pour un dossier inconnu."""
    response = client.get(
        f"{base_url}/rest/v1/rpc/information_agent_case_recipients",
        headers=rest_headers(key),
        params={"p_case_ids": "{" + case_id + "}"},
    )
    response.raise_for_status()
    rows = response.json()
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError("Unexpected PostgREST response for information_agent_case_recipients")
    return next((row for row in rows if row.get("case_id") == case_id), {})


def download_asset(client: httpx.Client, base_url: str, key: str, asset: dict[str, Any]) -> bytes:
    bucket = quote(str(asset.get("storage_bucket") or ""), safe="")
    path = quote(str(asset.get("storage_path") or ""), safe="/")
    response = client.get(f"{base_url}/storage/v1/object/{bucket}/{path}", headers=rest_headers(key))
    response.raise_for_status()
    content = response.content
    if len(content) != int(asset.get("size_bytes") or 0):
        raise RuntimeError("Evidence download size mismatch")
    expected_sha256 = str(asset.get("sha256") or "")
    if not expected_sha256 or hashlib.sha256(content).hexdigest() != expected_sha256:
        raise RuntimeError("Evidence download checksum mismatch")
    return content


def fetch_sale(client: httpx.Client, base_url: str, key: str, sale_id: str) -> dict[str, Any]:
    response = client.get(
        f"{base_url}/rest/v1/auction_sales",
        headers=rest_headers(key),
        params={
            "select": "surface_m2,app_surface_m2,land_surface_m2,rooms_count,occupancy_status,sale_date,"
            "starting_price_eur,property_type,address,quality_flags",
            "id": f"eq.{sale_id}",
            "limit": "1",
        },
    )
    response.raise_for_status()
    rows = response.json()
    return rows[0] if isinstance(rows, list) and rows else {}


def fetch_sale_lot_context(
    client: httpx.Client,
    base_url: str,
    key: str,
    sale_id: str,
) -> SemanticLotContext:
    """Lots de la vente, pour que la lecture sémantique contrôle le lot dont parle chaque phrase."""
    response = client.get(
        f"{base_url}/rest/v1/auction_sales",
        headers=rest_headers(key),
        params={
            "select": "quality_flags,source_lot_selection:raw_payload->source_lot_selection",
            "id": f"eq.{sale_id}",
            "limit": "1",
        },
    )
    response.raise_for_status()
    rows = response.json()
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        raise RuntimeError("Information-agent sale not found")
    return semantic_lot_context(rows[0].get("quality_flags"), rows[0].get("source_lot_selection"))


def fetch_case_status(client: httpx.Client, base_url: str, key: str, case_id: str) -> str:
    if not case_id:
        return ""
    response = client.get(
        f"{base_url}/rest/v1/information_agent_cases",
        headers=rest_headers(key),
        params={"select": "status", "id": f"eq.{case_id}", "limit": "1"},
    )
    response.raise_for_status()
    rows = response.json()
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("Information-agent case not found")
    return str(rows[0].get("status") or "")


def fetch_footer_ai_provider(client: httpx.Client, base_url: str, key: str, case_id: str) -> str | None:
    """Prestataire d'IA nommé dans le pied du dernier message sortant du dossier (``metadata.ai_provider_id``,
    écrit à l'envoi par src/lib/information-agent/send.ts) ; ``None`` quand le message n'en enregistre aucun.
    Même lecture en base : ``app_private.information_agent_footer_ai_provider`` (migration 20261212100600)."""
    response = client.get(
        f"{base_url}/rest/v1/information_agent_messages",
        headers=rest_headers(key),
        params={
            "select": "metadata",
            "case_id": f"eq.{case_id}",
            "direction": "eq.outbound",
            "order": "created_at.desc",
            "limit": "1",
        },
    )
    response.raise_for_status()
    rows = response.json()
    metadata = rows[0].get("metadata") if isinstance(rows, list) and rows and isinstance(rows[0], dict) else None
    provider = metadata.get("ai_provider_id") if isinstance(metadata, dict) else None
    return (provider.strip(FOOTER_BLANKS).lower() or None) if isinstance(provider, str) else None


def footer_allows_provider(footer_provider: str | None) -> bool:
    """La réponse d'un dossier n'est lue par l'IA (Anthropic) que si c'est le prestataire nommé dans le pied du message envoyé.

    Pied sans prestataire enregistré (messages partis avant le 22/11/2026, quand ``metadata.ai_provider_id``
    n'existait pas encore) : lu par le prestataire actuel (décision du propriétaire du 01/12/2026). Un prestataire
    enregistré et différent reste refusé (``AI_PROVIDER_MISMATCH``). Même règle pour le worker des pièces et l'arbitre.
    """
    return footer_provider is None or footer_provider == ANTHROPIC_PROVIDER


def retry_schedule(attempts: int, now: datetime, not_before: datetime | None = None) -> dict[str, object]:
    """Échéance du prochain essai d'un passage en échec ; terminé (``completed_at``) au dernier essai.

    ``not_before`` : fin du lot en cours, avant laquelle la pièce n'est pas reprise (un passage par pièce et par lot).
    """
    available_at = now + timedelta(minutes=min(30, 2**attempts))
    if not_before is not None:
        available_at = max(available_at, not_before)
    return {
        "available_at": available_at.isoformat(),
        "completed_at": now.isoformat() if attempts >= MAX_ATTEMPTS else None,
    }


def fail_job(
    client: httpx.Client,
    base_url: str,
    key: str,
    extraction_id: str,
    attempts: int,
    message: str,
    *,
    locked_at: str | None = None,
    not_before: datetime | None = None,
) -> None:
    now = datetime.now(UTC)
    payload: dict[str, object] = {
        "status": "failed",
        "error_code": "WORKER_ERROR",
        "error_message": message[:2000],
        "locked_at": None,
        **retry_schedule(attempts, now, not_before),
    }
    if attempts >= MAX_ATTEMPTS:
        # Échec définitif : le résumé d'une lecture en cours (« … seront proposées ») ne doit pas rester.
        payload["summary"] = (
            f"Analyse interrompue : {MAX_ATTEMPTS} erreurs de traitement pendant la lecture. "
            "Aucune information proposée : vérification manuelle nécessaire."
        )
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_evidence_extractions",
        headers=rest_headers(key, prefer="return=minimal"),
        params=processing_lease_params(extraction_id, attempts=attempts, locked_at=locked_at),
        json=payload,
    )
    response.raise_for_status()


def release_job(
    client: httpx.Client,
    base_url: str,
    key: str,
    extraction_id: str,
    attempts: int,
    *,
    locked_at: str | None,
    not_before: datetime | None,
) -> None:
    """Remet la pièce en file sans compter l'essai pris par la RPC : rien n'a été tenté sur elle."""
    now = datetime.now(UTC)
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_evidence_extractions",
        headers=rest_headers(key, prefer="return=minimal"),
        params=processing_lease_params(extraction_id, attempts=attempts, locked_at=locked_at),
        json={
            "status": "queued",
            "attempts": attempts - 1,
            "locked_at": None,
            "available_at": max(now, not_before or now).isoformat(),
            "completed_at": None,
        },
    )
    response.raise_for_status()


def processing_lease_params(
    extraction_id: str,
    *,
    attempts: int | None,
    locked_at: str | None,
) -> dict[str, str]:
    params = {
        "id": f"eq.{extraction_id}",
        "status": "eq.processing",
    }
    if attempts is not None:
        params["attempts"] = f"eq.{attempts}"
    if locked_at:
        params["locked_at"] = f"eq.{locked_at}"
    return params


def mark_case_for_review(client: httpx.Client, base_url: str, key: str, case_id: str) -> None:
    if not case_id:
        return
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_cases",
        headers=rest_headers(key, prefer="return=minimal"),
        params={"id": f"eq.{case_id}", "status": "in.(replied,review)"},
        json={"status": "review"},
    )
    response.raise_for_status()
